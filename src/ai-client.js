import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX_RESPONSE_BYTES = 256 * 1024;
const AI_ERROR = Symbol('ai-client-error');

function failure(message, code, statusCode = 502) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  error[AI_ERROR] = true;
  return error;
}

function ipv4Bytes(address) {
  return address.split('.').map(Number);
}

function publicIpv4(address) {
  const [a, b, c] = ipv4Bytes(address);
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99)))
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    || (a === 203 && b === 0 && c === 113));
}

function ipv6Words(address) {
  let text = address.toLowerCase();
  if (text.includes('.')) {
    const boundary = text.lastIndexOf(':');
    const bytes = ipv4Bytes(text.slice(boundary + 1));
    text = `${text.slice(0, boundary)}:${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
  }
  const [left, right] = text.split('::');
  const leading = left ? left.split(':').map((value) => parseInt(value, 16)) : [];
  if (right === undefined) return leading;
  const trailing = right ? right.split(':').map((value) => parseInt(value, 16)) : [];
  return [...leading, ...Array(8 - leading.length - trailing.length).fill(0), ...trailing];
}

function publicIp(address) {
  const family = net.isIP(address);
  if (family === 4) return publicIpv4(address);
  if (family !== 6) return false;
  const words = ipv6Words(address);
  // Only ordinary global unicast is accepted; mapped, local and multicast
  // addresses, transition mechanisms and documentation ranges stay excluded.
  if ((words[0] & 0xe000) !== 0x2000) return false;
  if (words[0] === 0x2002 || (words[0] === 0x2001 && words[1] <= 0x01ff)
    || (words[0] === 0x2001 && words[1] === 0x0db8)
    || (words[0] === 0x3fff && words[1] < 0x1000)) return false;
  return true;
}

function endpointFor(settings) {
  if (!settings || settings.enabled !== true || !String(settings.model || '').trim() || !String(settings.baseUrl || '').trim()) {
    throw failure('请先保存并启用 AI 服务地址和模型。', 'AI_NOT_CONFIGURED', 503);
  }
  let endpoint;
  try {
    endpoint = new URL(settings.baseUrl);
  } catch {
    throw failure('AI 服务地址格式不正确。', 'AI_INVALID_ENDPOINT', 400);
  }
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(hostname);
  const trustedAiGateway = endpoint.protocol === 'http:' && hostname === '10.144.144.5' && endpoint.port === '3425';
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !(endpoint.protocol === 'https:' || (loopback && endpoint.protocol === 'http:') || trustedAiGateway)) {
    throw failure('AI 服务地址须使用 HTTPS，本机服务或指定可信网关可使用 HTTP；地址中不能含账号、查询参数或片段。', 'AI_INVALID_ENDPOINT', 400);
  }
  if (net.isIP(hostname) && !loopback && !trustedAiGateway && !publicIp(hostname)) {
    throw failure('AI 服务地址不能指向内网、保留地址或云元数据服务。', 'AI_INVALID_ENDPOINT', 400);
  }
  if (!String(settings.apiKey || '').trim() && !loopback) {
    throw failure('公网 AI 服务必须配置 API Key；本机服务可留空。', 'AI_NOT_CONFIGURED', 503);
  }
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '');
  if (!endpoint.pathname.endsWith('/chat/completions')) endpoint.pathname += '/chat/completions';
  return { endpoint, hostname, loopback, trustedAiGateway };
}

function withDeadline(promise, signal) {
  if (signal.aborted) return Promise.reject(failure('AI 请求超时，请稍后手动重试。', 'AI_TIMEOUT', 504));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(failure('AI 请求超时，请稍后手动重试。', 'AI_TIMEOUT', 504));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function allowedAddresses(target, lookupImpl, signal) {
  if (target.trustedAiGateway) return [{ address: target.hostname, family: 4 }];
  if (net.isIP(target.hostname)) return [{ address: target.hostname, family: net.isIP(target.hostname) }];
  let addresses;
  try {
    addresses = await withDeadline(lookupImpl(target.hostname, { all: true, verbatim: true }), signal);
  } catch (error) {
    if (error[AI_ERROR]) throw error;
    throw failure('无法解析 AI 服务地址，请检查配置。', 'AI_DNS_ERROR');
  }
  if (!Array.isArray(addresses) || !addresses.length || addresses.some((entry) => {
    if (target.loopback) return !['127.0.0.1', '::1'].includes(entry.address);
    return !publicIp(entry.address);
  })) {
    throw failure('AI 服务地址解析到了不允许访问的内网或保留地址。', 'AI_INVALID_ENDPOINT', 400);
  }
  return addresses;
}

// A pinned lookup prevents a hostname from changing to an internal address
// between validation and connection. Built-in HTTP clients do not follow redirects.
function pinnedRequest(url, options, addresses) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(url, {
      method: options.method,
      headers: options.headers,
      signal: options.signal,
      agent: false,
      lookup(_hostname, lookupOptions, callback) {
        const requestedFamily = typeof lookupOptions === 'number' ? lookupOptions : lookupOptions?.family;
        const matching = requestedFamily ? addresses.filter((entry) => entry.family === requestedFamily) : addresses;
        const selected = matching.length ? matching : addresses;
        if (lookupOptions?.all) callback(null, selected);
        else callback(null, selected[0].address, selected[0].family);
      }
    }, (response) => resolve({
      ok: response.statusCode >= 200 && response.statusCode < 300,
      status: response.statusCode,
      headers: response.headers,
      body: response,
      cancel: () => response.destroy()
    }));
    request.once('error', reject);
    request.end(options.body);
  });
}

async function readLimited(response, signal) {
  const declaredLength = Number(response.headers?.get?.('content-length') ?? response.headers?.['content-length']);
  if (declaredLength > MAX_RESPONSE_BYTES) {
    response.cancel?.();
    await response.body?.cancel?.().catch(() => {});
    throw failure('AI 返回内容过大，请缩短需求后重试。', 'AI_RESPONSE_TOO_LARGE');
  }
  if (response.body?.[Symbol.asyncIterator]) {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      if (signal.aborted) throw failure('AI 请求超时，请稍后手动重试。', 'AI_TIMEOUT', 504);
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_RESPONSE_BYTES) {
        response.cancel?.();
        throw failure('AI 返回内容过大，请缩短需求后重试。', 'AI_RESPONSE_TOO_LARGE');
      }
      chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw failure('AI 返回内容过大，请缩短需求后重试。', 'AI_RESPONSE_TOO_LARGE');
  return text;
}

function responseObject(text) {
  let envelope;
  try { envelope = JSON.parse(text); } catch {
    throw failure('AI 服务返回了无法解析的数据，请检查服务与模型配置。', 'AI_INVALID_RESPONSE');
  }
  const content = envelope?.choices?.[0]?.message?.content;
  const message = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('') : '';
  if (!message.trim()) throw failure('AI 没有返回可用的方案内容。', 'AI_EMPTY_RESPONSE');
  const trimmed = message.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  let result;
  try { result = JSON.parse(fenced ? fenced[1] : trimmed); } catch {
    throw failure('AI 没有返回有效的 JSON 方案，请手动重试。', 'AI_INVALID_JSON');
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw failure('AI 方案格式不正确，需要一个 JSON 对象。', 'AI_INVALID_JSON');
  return result;
}

/** The optional dependencies are for isolated tests; production uses pinned DNS. */
export async function callAiJson(settings, { system, user, maxTokens = 3000 }, dependencies = {}) {
  const target = endpointFor(settings);
  const timeoutSeconds = Number(settings.timeoutSeconds ?? 45);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 120) {
    throw failure('AI 超时设置须为 10 到 120 秒的整数。', 'AI_INVALID_SETTINGS', 400);
  }
  const signal = AbortSignal.timeout(timeoutSeconds * 1000);
  try {
    const addresses = await allowedAddresses(target, dependencies.lookupImpl || dns.lookup, signal);
    const options = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(String(settings.apiKey || '').trim() ? { authorization: `Bearer ${settings.apiKey}` } : {})
      },
      redirect: 'error',
      signal,
      body: JSON.stringify({
        model: String(settings.model).trim(),
        messages: [{ role: 'system', content: String(system || '') }, { role: 'user', content: String(user || '') }],
        temperature: 0.4,
        max_tokens: Math.min(Math.max(Math.floor(Number(maxTokens) || 3000), 32), 8000)
      })
    };
    const response = await withDeadline(dependencies.fetchImpl
      ? dependencies.fetchImpl(target.endpoint.href, options)
      : pinnedRequest(target.endpoint, options, addresses), signal);
    if (!response.ok) {
      response.cancel?.();
      await response.body?.cancel?.().catch(() => {});
      if (response.status === 401 || response.status === 403) throw failure('AI 服务拒绝访问，请检查 API Key 和模型权限。', 'AI_AUTH_ERROR');
      if (response.status === 429) throw failure('AI 服务额度不足或请求过多，请检查账户后手动重试。', 'AI_RATE_LIMIT', 429);
      throw failure(`AI 服务暂时无法完成请求（HTTP ${Number(response.status) || 502}）。`, 'AI_HTTP_ERROR');
    }
    return responseObject(await withDeadline(readLimited(response, signal), signal));
  } catch (error) {
    if (error[AI_ERROR]) throw error;
    if (signal.aborted || ['TimeoutError', 'AbortError'].includes(error.name)) throw failure('AI 请求超时，请稍后手动重试。', 'AI_TIMEOUT', 504);
    throw failure('无法连接 AI 服务，请检查服务地址、网络与模型配置。', 'AI_CONNECTION_ERROR');
  }
}

export async function testAiConnection(settings, dependencies = {}) {
  await callAiJson(settings, {
    system: 'Return exactly one JSON object and no other text.',
    user: 'Reply with {"ok":true}.',
    maxTokens: 32
  }, dependencies);
  return { ok: true, model: String(settings.model).trim(), message: 'AI 服务连接成功，可以生成配置方案。' };
}
