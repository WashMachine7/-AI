import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';

const FIELDS = ['enabled', 'baseUrl', 'model', 'apiKey', 'timeoutSeconds'];

function invalid(message) {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = 'AI_SETTINGS_INVALID';
  return error;
}

function environmentDefaults() {
  const enabled = process.env.AI_ENABLED;
  if (enabled && !['true', 'false', '1', '0'].includes(enabled.toLowerCase())) {
    throw invalid('AI_ENABLED 需为 true 或 false。');
  }
  return {
    enabled: enabled ? ['true', '1'].includes(enabled.toLowerCase()) : true,
    baseUrl: process.env.AI_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.AI_MODEL || '',
    apiKey: process.env.AI_API_KEY || '',
    timeoutSeconds: process.env.AI_TIMEOUT_SECONDS ? Number(process.env.AI_TIMEOUT_SECONDS) : 45
  };
}

function privateIpv4(host) {
  const [a, b, c] = host.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}

function privateIp(host) {
  const version = net.isIP(host);
  if (version === 4) return privateIpv4(host);
  if (version !== 6) return false;
  const lower = host.toLowerCase();
  // URL normalizes IPv4-mapped IPv6 literals to hexadecimal groups.
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice(7);
    if (net.isIP(tail) === 4) return privateIpv4(tail);
    const groups = tail.split(':');
    if (groups.length === 2) {
      const high = Number.parseInt(groups[0], 16);
      const low = Number.parseInt(groups[1], 16);
      return privateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
  }
  return lower === '::' || lower === '::1' ||
    /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith('ff') ||
    // Block translation/tunnel ranges which can embed a private IPv4 target.
    lower.startsWith('64:ff9b:') || lower.startsWith('2002:') ||
    lower.startsWith('2001:db8:');
}

function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) {
    throw invalid('请填写有效的 AI 服务地址。');
  }
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalid('AI 服务地址格式不正确。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw invalid('AI 服务地址不能包含账号、密码、查询参数或片段。');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(host);
  // Permit only the exact private AI gateway configured for this deployment.
  const trustedAiGateway = url.protocol === 'http:' && host === '10.144.144.5' && url.port === '3425';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback) && !trustedAiGateway) {
    throw invalid('AI 服务需使用 HTTPS；loopback 本机服务或指定的可信网关可使用 HTTP。');
  }
  if (!loopback && !trustedAiGateway && (privateIp(host) || host === 'metadata.google.internal' ||
    host.endsWith('.internal') || host.endsWith('.local') || host.endsWith('.localhost') ||
    host === 'instance-data' || host === 'metadata')) {
    throw invalid('AI 服务地址不能指向内网、保留地址或云元数据服务。');
  }
  return url.href.replace(/\/+$/, '');
}

function validate(settings) {
  if (typeof settings.enabled !== 'boolean') throw invalid('AI 启用状态需为布尔值。');
  if (typeof settings.model !== 'string' || settings.model.trim().length > 160 || /[\r\n\x00-\x1f]/.test(settings.model)) {
    throw invalid('AI 模型名称需为不超过 160 个字符的单行文本。');
  }
  if (typeof settings.apiKey !== 'string' || settings.apiKey.length > 8192 || /[\r\n\x00-\x1f]/.test(settings.apiKey)) {
    throw invalid('API Key 格式不正确。');
  }
  if (!Number.isInteger(settings.timeoutSeconds) || settings.timeoutSeconds < 10 || settings.timeoutSeconds > 120) {
    throw invalid('AI 超时时间需为 10 到 120 秒之间的整数。');
  }
  return {
    enabled: settings.enabled,
    baseUrl: normalizeBaseUrl(settings.baseUrl),
    model: settings.model.trim(),
    apiKey: settings.apiKey.trim(),
    timeoutSeconds: settings.timeoutSeconds
  };
}

function pick(source) {
  return Object.fromEntries(FIELDS.filter((field) => Object.hasOwn(source, field)).map((field) => [field, source[field]]));
}

function publicView(settings) {
  return {
    enabled: settings.enabled,
    baseUrl: settings.baseUrl,
    model: settings.model,
    hasApiKey: Boolean(settings.apiKey),
    timeoutSeconds: settings.timeoutSeconds
  };
}

/** Secrets stay in a server-side file; only publicView is returned after saving. */
export function createAiSettingsStore(filePath, defaults = {}) {
  const initial = validate({ ...environmentDefaults(), ...pick(defaults) });
  let pending = Promise.resolve();

  async function readCurrent() {
    let saved;
    try {
      saved = JSON.parse(await fs.readFile(filePath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { ...initial };
      if (error instanceof SyntaxError) throw invalid('已保存的 AI 配置格式错误，请检查服务器配置文件。');
      throw error;
    }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      throw invalid('已保存的 AI 配置格式错误，请检查服务器配置文件。');
    }
    return validate({ ...initial, ...pick(saved) });
  }

  async function read() {
    await pending;
    return readCurrent();
  }

  async function publicSettings() {
    return publicView(await read());
  }

  function update(body) {
    const task = pending.then(async () => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('AI 配置需为对象。');
      if (Object.hasOwn(body, 'clearApiKey') && typeof body.clearApiKey !== 'boolean') {
        throw invalid('清除 API Key 的选项需为布尔值。');
      }
      const current = await readCurrent();
      const patch = pick(body);
      if (Object.hasOwn(patch, 'apiKey')) {
        if (typeof patch.apiKey !== 'string') throw invalid('API Key 需为文本。');
        if (!patch.apiKey.trim()) delete patch.apiKey;
      }
      if (body.clearApiKey === true && patch.apiKey) {
        throw invalid('请分别执行替换或清除 API Key。');
      }
      if (body.clearApiKey === true) patch.apiKey = '';
      const next = validate({ ...current, ...patch });
      const temporaryFile = `${filePath}.${crypto.randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temporaryFile, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await fs.rename(temporaryFile, filePath);
      } finally {
        await fs.unlink(temporaryFile).catch(() => {});
      }
      return publicView(next);
    });
    pending = task.catch(() => {});
    return task;
  }

  return { read, publicSettings, update };
}
