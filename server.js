import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { authEnabled, clearSessionCookie, createSessionCookie, hasValidSession, verifyPassword } from './src/auth.js';
import { pddStatus, searchPddGoods } from './src/pdd.js';
import { recommendBuild } from './src/recommend.js';
import { createOfferStore } from './src/store.js';
import { createAiSettingsStore } from './src/ai-settings.js';
import { testAiConnection } from './src/ai-client.js';
import { recommendWithAi } from './src/ai-recommend.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');
const OFFERS_FILE = path.resolve(process.env.OFFERS_FILE || path.join(DATA_DIR, 'offers.json'));
const offerStore = createOfferStore(OFFERS_FILE);
const AI_SETTINGS_FILE = path.resolve(process.env.AI_SETTINGS_FILE || path.join(path.dirname(OFFERS_FILE), 'ai-settings.json'));
const aiSettings = createAiSettingsStore(AI_SETTINGS_FILE);
const DEMO_OFFERS_FILE = path.join(DATA_DIR, 'demo-offers.json');
const MAX_BODY_BYTES = 256 * 1024;
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);

if (HOST !== '127.0.0.1' && (!process.env.APP_PASSWORD || !process.env.SESSION_SECRET)) {
  throw new Error('公网监听前必须配置 APP_PASSWORD 和 SESSION_SECRET。');
}
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('生产环境必须设置独立的 SESSION_SECRET。');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip'
};

const loginAttempts = new Map();
let aiCallActive = false;

async function runAiCall(action) {
  if (aiCallActive) {
    const error = new Error('已有 AI 请求正在处理，请等待完成后再试。');
    error.statusCode = 429;
    error.code = 'AI_BUSY';
    throw error;
  }
  aiCallActive = true;
  try {
    return await action();
  } finally {
    aiCallActive = false;
  }
}

function sendJson(response, statusCode, payload, headers = {}) {
  response.writeHead(statusCode, {
    ...securityHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  });
  response.end(JSON.stringify(payload));
}

function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  };
}

function checkSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('提交内容过大。');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    const error = new Error('提交的数据格式不正确。');
    error.statusCode = 400;
    throw error;
  }
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function requireSession(request, response) {
  if (hasValidSession(request)) return true;
  sendJson(response, 401, { error: '请先登录。', code: 'LOGIN_REQUIRED' });
  return false;
}

function validHttpUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function validateOffer(body, catalog) {
  const part = catalog.find((item) => item.id === body.partId);
  if (!part) return '请选择目录中的具体硬件型号。';
  if (!['pdd', 'xianyu', 'manual'].includes(body.marketplace)) return '报价来源不正确。';
  const title = String(body.title || '').trim();
  if (title.length < 2 || title.length > 180) return '商品标题需填写 2 到 180 个字符。';
  const price = Number(body.price);
  const shipping = body.shipping === '' || body.shipping === undefined || body.shipping === null ? NaN : Number(body.shipping);
  if (!Number.isFinite(price) || price <= 0 || price > 1000000) return '商品价格需填写有效金额。';
  if (!Number.isFinite(shipping) || shipping < 0 || shipping > 100000) return '请填写有效运费；包邮请填 0。';
  if (!['全新', '二手', '未知'].includes(body.condition)) return '请选择商品成色。';
  const url = String(body.url || '').trim();
  if (body.marketplace !== 'manual' && !validHttpUrl(url)) return '请填写有效的商品链接。';
  if (url && !validHttpUrl(url)) return '商品链接只支持 http 或 https 地址。';
  if (url.length > 4000) return '商品链接过长，请复制直接的商品地址。';
  if (body.confirmed !== true) return '请先核对并确认型号、成色、优惠条件及运费。';
  return null;
}

async function publicStatus() {
  return {
    authRequired: authEnabled(),
    pdd: pddStatus(),
    ai: await aiSettings.publicSettings(),
    xianyu: {
      mode: 'user-selected',
      automaticSearchEnabled: false,
      note: '闲鱼报价由用户主动选择商品并确认信息；自动搜索需取得平台授权后再启用。'
    },
    demoPricesAreReal: false
  };
}

async function handleApi(request, response, url) {
  const route = url.pathname;

  if (request.method === 'POST' && route === '/api/login') {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    if (!authEnabled()) return sendJson(response, 200, { ok: true, authRequired: false });
    const address = request.socket.remoteAddress || 'unknown';
    const previous = loginAttempts.get(address) || { count: 0, blockedUntil: 0 };
    if (previous.blockedUntil > Date.now()) return sendJson(response, 429, { error: '登录尝试过多，请稍后再试。' });
    if (previous.blockedUntil && previous.blockedUntil <= Date.now()) previous.count = 0;
    const body = await readJson(request);
    if (!verifyPassword(body.password)) {
      const nextCount = previous.count + 1;
      loginAttempts.set(address, {
        count: nextCount,
        blockedUntil: nextCount >= 7 ? Date.now() + 10 * 60 * 1000 : 0
      });
      return sendJson(response, 401, { error: '密码不正确。' });
    }
    loginAttempts.delete(address);
    return sendJson(response, 200, { ok: true }, { 'set-cookie': createSessionCookie() });
  }

  if (request.method === 'POST' && route === '/api/logout') {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    return sendJson(response, 200, { ok: true }, { 'set-cookie': clearSessionCookie() });
  }

  if (!requireSession(request, response)) return;

  if (request.method === 'GET' && route === '/api/status') {
    const offers = await offerStore.read();
    return sendJson(response, 200, { ...(await publicStatus()), offerCount: offers.length });
  }

  if (request.method === 'GET' && route === '/api/ai/settings') {
    return sendJson(response, 200, { settings: await aiSettings.publicSettings() });
  }

  if (request.method === 'PUT' && route === '/api/ai/settings') {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    const settings = await aiSettings.update(await readJson(request));
    return sendJson(response, 200, { settings });
  }

  if (request.method === 'POST' && route === '/api/ai/test') {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    const settings = await aiSettings.read();
    const result = await runAiCall(() => testAiConnection(settings));
    return sendJson(response, 200, result);
  }

  if (request.method === 'GET' && route === '/api/catalog') {
    return sendJson(response, 200, { catalog: await readJsonFile(CATALOG_FILE, []) });
  }

  if (request.method === 'GET' && route === '/api/offers') {
    const offers = await offerStore.read();
    const demoOffers = url.searchParams.get('includeDemo') === '1'
      ? await readJsonFile(DEMO_OFFERS_FILE, [])
      : [];
    return sendJson(response, 200, { offers, demoOffers });
  }

  if (request.method === 'POST' && route === '/api/offers') {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    const body = await readJson(request);
    const catalog = await readJsonFile(CATALOG_FILE, []);
    const validationError = validateOffer(body, catalog);
    if (validationError) return sendJson(response, 400, { error: validationError });
    const offer = {
      id: crypto.randomUUID(),
      partId: body.partId,
      marketplace: body.marketplace,
      title: String(body.title).trim(),
      price: Number(body.price),
      shipping: Number(body.shipping),
      condition: body.condition,
      url: String(body.url || '').trim(),
      notes: String(body.notes || '').trim().slice(0, 500),
      priceType: String(body.priceType || '用户确认报价').trim().slice(0, 80),
      checkedAt: new Date().toISOString(),
      sourceMethod: 'user-confirmed',
      isLive: false
    };
    await offerStore.update((offers) => {
      if (offers.length >= 5000) {
        const error = new Error('报价池已达 5,000 条，请先清理过期报价。');
        error.statusCode = 422;
        throw error;
      }
      return [offer, ...offers];
    });
    return sendJson(response, 201, { offer });
  }

  const deleteMatch = route.match(/^\/api\/offers\/([\w-]+)$/);
  if (request.method === 'PUT' && deleteMatch) {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    const body = await readJson(request);
    const catalog = await readJsonFile(CATALOG_FILE, []);
    const validationError = validateOffer(body, catalog);
    if (validationError) return sendJson(response, 400, { error: validationError });
    let updated;
    await offerStore.update((offers) => offers.map((offer) => {
      if (offer.id !== deleteMatch[1]) return offer;
      updated = {
        id: offer.id,
        partId: body.partId,
        marketplace: body.marketplace,
        title: String(body.title).trim(),
        price: Number(body.price),
        shipping: Number(body.shipping),
        condition: body.condition,
        url: String(body.url || '').trim(),
        notes: String(body.notes || '').trim().slice(0, 500),
        priceType: '用户重新核对的报价',
        checkedAt: new Date().toISOString(),
        sourceMethod: 'user-confirmed',
        isLive: false
      };
      return updated;
    }));
    return updated ? sendJson(response, 200, { offer: updated }) : sendJson(response, 404, { error: '没有找到这条报价。' });
  }
  if (request.method === 'DELETE' && deleteMatch) {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    let found = false;
    await offerStore.update((offers) => {
      const filtered = offers.filter((offer) => offer.id !== deleteMatch[1]);
      found = filtered.length !== offers.length;
      return filtered;
    });
    if (!found) return sendJson(response, 404, { error: '没有找到这条报价。' });
    return sendJson(response, 200, { ok: true });
  }

  if (request.method === 'POST' && route === '/api/recommend') {
    if (!checkSameOrigin(request)) return sendJson(response, 403, { error: '请求来源未通过校验。' });
    const body = await readJson(request);
    if (body.mode !== undefined && !['ai', 'rules'].includes(body.mode)) return sendJson(response, 400, { error: '请选择 AI 或规则生成方式。' });
    const [catalog, offers, demoOffers] = await Promise.all([
      readJsonFile(CATALOG_FILE, []),
      offerStore.read(),
      body.includeDemo === true ? readJsonFile(DEMO_OFFERS_FILE, []) : Promise.resolve([])
    ]);
    const input = {
      catalog,
      offers: [...offers, ...demoOffers],
      budget: body.budget,
      use: body.use,
      preference: body.preference,
      includeDemo: body.includeDemo === true,
      details: String(body.details || '').slice(0, 1000)
    };
    const result = body.mode === 'ai'
      ? await runAiCall(async () => recommendWithAi(input, await aiSettings.read()))
      : recommendBuild(input);
    return sendJson(response, result.error ? 422 : 200, result);
  }

  if (request.method === 'GET' && route === '/api/pdd/search') {
    const keyword = url.searchParams.get('keyword') || '';
    const pageSize = url.searchParams.get('pageSize') || 10;
    const results = await searchPddGoods(keyword, pageSize);
    return sendJson(response, 200, { results, queriedAt: new Date().toISOString() });
  }

  return sendJson(response, 404, { error: '接口不存在。' });
}

async function serveStatic(response, pathname) {
  let requestPath;
  try {
    requestPath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400, securityHeaders());
    response.end('Bad request');
    return;
  }
  const relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    response.writeHead(403, securityHeaders());
    response.end('Forbidden');
    return;
  }
  try {
    const content = await fs.readFile(filePath);
    response.writeHead(200, {
      ...securityHeaders(),
      'content-type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
      // The app bundle contains event handlers and API behavior. Do not let a
      // long-lived browser cache keep an older bundle that submits forms
      // natively instead of using the current fetch handlers.
      'cache-control': ['.html', '.js'].includes(path.extname(filePath)) ? 'no-store' : 'public, max-age=3600'
    });
    response.end(content);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500, securityHeaders());
    response.end(error.code === 'ENOENT' ? 'Not found' : 'Server error');
  }
}

const server = http.createServer(async (request, response) => {
  let url;
  try {
    // The routing base is constant; untrusted Host values never enter URL parsing.
    url = new URL(request.url, 'http://localhost');
  } catch {
    return sendJson(response, 400, { error: '请求地址格式错误。' });
  }
  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(request, response, url);
    } catch (error) {
      const statusCode = Number(error.statusCode) || 500;
      sendJson(response, statusCode, {
        error: statusCode >= 500 ? (error.code?.startsWith('PDD_') || error.code?.startsWith('AI_') ? error.message : '服务暂时无法处理请求。') : error.message,
        code: error.code || 'INTERNAL_ERROR'
      });
    }
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { ...securityHeaders(), allow: 'GET, HEAD' });
    response.end('Method not allowed');
    return;
  }
  await serveStatic(response, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`主机配置助手已启动：http://${HOST}:${PORT}`);
  if (!authEnabled()) console.log('本地开发模式：公网部署前请设置 APP_PASSWORD 和 SESSION_SECRET。');
});
