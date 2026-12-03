import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const testPassword = 'local-integration-test-password';

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function waitForStartup(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => finish(new Error(`本地测试服务启动超时。\n${output}`)), 10000);
    const onData = (chunk) => {
      output = (output + chunk).slice(-20000);
      if (output.includes('主机配置助手已启动：')) finish();
    };
    const onExit = (code, signal) => finish(new Error(`本地测试服务启动失败（${code ?? signal}）。\n${output}`));
    const onError = (error) => finish(error);
    function finish(error) {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.stderr.off('data', onData);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) reject(error);
      else resolve();
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    const forceTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
    const failTimer = setTimeout(() => finish(new Error('本地测试服务未能结束。')), 6000);
    function finish(error) {
      clearTimeout(forceTimer);
      clearTimeout(failTimer);
      child.off('exit', onExit);
      if (error) reject(error);
      else resolve();
    }
    const onExit = () => finish();
    child.once('exit', onExit);
    child.kill();
  });
}

async function removeTemporaryDirectory(directory) {
  const temporaryRoot = path.resolve(os.tmpdir());
  const target = path.resolve(directory);
  const relative = path.relative(temporaryRoot, target);
  assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  assert.match(path.basename(target), /^pc-build-server-test-/);
  await fs.rm(target, { recursive: true, force: true });
}

function request(port, route, { method = 'GET', body, rawBody, cookie, headers = {} } = {}) {
  const payload = rawBody === undefined ? (body === undefined ? undefined : JSON.stringify(body)) : rawBody;
  const requestHeaders = { ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  if (payload !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    requestHeaders['content-length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const outgoing = http.request({
      hostname: '127.0.0.1', port, path: route, method, headers: requestHeaders, agent: false
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.once('error', reject);
      response.on('end', () => {
        let json;
        if (response.headers['content-type']?.includes('application/json')) {
          try {
            json = JSON.parse(text);
          } catch (error) {
            reject(error);
            return;
          }
        }
        resolve({ status: response.statusCode, headers: response.headers, text, json });
      });
    });
    outgoing.setTimeout(5000, () => outgoing.destroy(new Error('本地测试请求超时。')));
    outgoing.once('error', reject);
    outgoing.end(payload);
  });
}

function validOffer(overrides = {}) {
  return {
    partId: 'cpu-r5-5600', marketplace: 'xianyu', title: '测试报价 Ryzen 5 5600',
    price: '699.50', shipping: 0, condition: '二手',
    url: 'https://example.invalid/item/test-offer', confirmed: true, ...overrides
  };
}

test('本地 HTTP 服务的登录、报价和错误处理', { timeout: 45000 }, async (t) => {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-build-server-test-'));
  const offersFile = path.join(temporaryDirectory, 'offers.json');
  let child;
  t.after(async () => {
    try {
      await stopChild(child);
    } finally {
      await removeTemporaryDirectory(temporaryDirectory);
    }
  });
  const port = await availablePort();
  child = spawn(process.execPath, ['server.js'], {
    cwd: projectRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'test',
      OFFERS_FILE: offersFile, APP_PASSWORD: testPassword,
      SESSION_SECRET: crypto.randomBytes(32).toString('hex'), APP_BASE_PATH: '/',
      PDD_CLIENT_ID: '', PDD_CLIENT_SECRET: '', PDD_PID: '',
      PDD_API_ENDPOINT: 'http://127.0.0.1:1/disabled-for-tests'
    }
  });
  await waitForStartup(child);
  let sessionCookie;

  await t.test('主页可以打开，API 在登录前拒绝访问', async () => {
    const page = await request(port, '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /text\/html/);
    assert.match(page.text, /id="builderForm"/);
    const response = await request(port, '/api/status');
    assert.equal(response.status, 401);
    assert.equal(response.json.code, 'LOGIN_REQUIRED');
  });

  await t.test('错误密码失败，正确密码返回可用的受保护会话 Cookie', async () => {
    const wrong = await request(port, '/api/login', { method: 'POST', body: { password: 'incorrect-test-password' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers['set-cookie'], undefined);
    const login = await request(port, '/api/login', { method: 'POST', body: { password: testPassword } });
    assert.equal(login.status, 200);
    assert.equal(login.json.ok, true);
    const cookieHeader = login.headers['set-cookie']?.[0];
    assert.ok(cookieHeader);
    assert.match(cookieHeader, /HttpOnly/);
    assert.match(cookieHeader, /SameSite=Strict/);
    assert.match(cookieHeader, /Path=\//);
    assert.match(cookieHeader, /Max-Age=\d+/);
    sessionCookie = cookieHeader.split(';')[0];
    const status = await request(port, '/api/status', { cookie: sessionCookie });
    assert.equal(status.status, 200);
    assert.equal(status.json.authRequired, true);
  });

  await t.test('伪造和篡改的 Cookie 均被拒绝', async () => {
    assert.ok(sessionCookie);
    const tampered = sessionCookie.slice(0, -1) + (sessionCookie.endsWith('a') ? 'b' : 'a');
    for (const cookie of ['pcbuild_session=4102444800.forged-signature', tampered]) {
      const response = await request(port, '/api/offers', { cookie });
      assert.equal(response.status, 401);
      assert.equal(response.json.code, 'LOGIN_REQUIRED');
    }
  });

  await t.test('JSON null 在登录、保存及推荐接口上返回 400', async () => {
    for (const route of ['/api/login', '/api/offers', '/api/recommend']) {
      const response = await request(port, route, { method: 'POST', rawBody: 'null', cookie: sessionCookie });
      assert.equal(response.status, 400, route);
      assert.match(response.json.error, /格式/);
    }
  });

  await t.test('无效 Host 不会使服务崩溃', async () => {
    const malformed = await request(port, '/api/status', { cookie: sessionCookie, headers: { host: '[' } });
    assert.ok([200, 400].includes(malformed.status), `意外响应状态：${malformed.status}`);
    const status = await request(port, '/api/status', { cookie: sessionCookie });
    assert.equal(status.status, 200);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
  });

  await t.test('保存要求 confirmed 严格为 true，且运费不能缺失或为空', async () => {
    for (const confirmed of [undefined, false, 'true', 1]) {
      const response = await request(port, '/api/offers', {
        method: 'POST', cookie: sessionCookie, body: validOffer({ confirmed })
      });
      assert.equal(response.status, 400, `confirmed=${confirmed}`);
      assert.match(response.json.error, /确认/);
    }
    for (const shipping of [undefined, null, '']) {
      const response = await request(port, '/api/offers', {
        method: 'POST', cookie: sessionCookie, body: validOffer({ shipping })
      });
      assert.equal(response.status, 400, `shipping=${shipping}`);
      assert.match(response.json.error, /运费/);
    }
    const response = await request(port, '/api/offers', { cookie: sessionCookie });
    assert.deepEqual(response.json.offers, []);
  });

  await t.test('已确认且包邮的有效报价保存到隔离的临时文件', async () => {
    const response = await request(port, '/api/offers', {
      method: 'POST', cookie: sessionCookie, body: validOffer()
    });
    assert.equal(response.status, 201);
    assert.ok(response.json.offer.id);
    assert.equal(response.json.offer.price, 699.5);
    assert.equal(response.json.offer.shipping, 0);
    assert.equal(response.json.offer.partId, 'cpu-r5-5600');
    assert.ok(Number.isFinite(Date.parse(response.json.offer.checkedAt)));
    const persisted = JSON.parse(await fs.readFile(offersFile, 'utf8'));
    assert.deepEqual(persisted, [response.json.offer]);
  });

  await t.test('并发保存保留全部报价且每条 ID 唯一', async () => {
    const before = await request(port, '/api/offers', { cookie: sessionCookie });
    const responses = await Promise.all(Array.from({ length: 16 }, (_, index) => request(port, '/api/offers', {
      method: 'POST', cookie: sessionCookie,
      body: validOffer({ title: `并发测试报价 ${index}`, price: 700 + index })
    })));
    for (const response of responses) assert.equal(response.status, 201, response.text);
    const expectedIds = [...before.json.offers, ...responses.map((response) => response.json.offer)].map((offer) => offer.id).sort();
    assert.equal(new Set(expectedIds).size, expectedIds.length);
    const after = await request(port, '/api/offers', { cookie: sessionCookie });
    assert.equal(after.status, 200);
    assert.deepEqual(after.json.offers.map((offer) => offer.id).sort(), expectedIds);
    const persisted = JSON.parse(await fs.readFile(offersFile, 'utf8'));
    assert.deepEqual(persisted.map((offer) => offer.id).sort(), expectedIds);
  });

  await t.test('复核报价更新原记录且仍要求明确确认', async () => {
    const created = await request(port, '/api/offers', { method: 'POST', cookie: sessionCookie, body: validOffer() });
    const route = `/api/offers/${created.json.offer.id}`;
    const denied = await request(port, route, { method: 'PUT', cookie: sessionCookie, body: validOffer({ price: 650, confirmed: false }) });
    assert.equal(denied.status, 400);
    const crossOrigin = await request(port, route, { method: 'PUT', cookie: sessionCookie, body: validOffer({ price: 650 }), headers: { origin: 'https://invalid.example' } });
    assert.equal(crossOrigin.status, 403);
    const updated = await request(port, route, { method: 'PUT', cookie: sessionCookie, body: validOffer({ price: 650, shipping: 10 }) });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.offer.id, created.json.offer.id);
    assert.equal(updated.json.offer.price, 650);
    assert.equal(updated.json.offer.shipping, 10);
    assert.equal(updated.json.offer.isLive, false);
    const persisted = JSON.parse(await fs.readFile(offersFile, 'utf8'));
    assert.equal(persisted.filter((offer) => offer.id === created.json.offer.id).length, 1);
    assert.equal(persisted.find((offer) => offer.id === created.json.offer.id).price, 650);
  });

  await t.test('删除报价持久化，再次删除返回 404', async () => {
    const created = await request(port, '/api/offers', {
      method: 'POST', cookie: sessionCookie, body: validOffer({ title: '等待删除的测试报价' })
    });
    assert.equal(created.status, 201);
    const route = `/api/offers/${created.json.offer.id}`;
    const deleted = await request(port, route, { method: 'DELETE', cookie: sessionCookie });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.ok, true);
    const offers = await request(port, '/api/offers', { cookie: sessionCookie });
    assert.equal(offers.json.offers.some((offer) => offer.id === created.json.offer.id), false);
    const persisted = JSON.parse(await fs.readFile(offersFile, 'utf8'));
    assert.equal(persisted.some((offer) => offer.id === created.json.offer.id), false);
    assert.equal((await request(port, route, { method: 'DELETE', cookie: sessionCookie })).status, 404);
  });

  await t.test('跨源 POST 被拒绝且不会写入报价', async () => {
    const before = await request(port, '/api/offers', { cookie: sessionCookie });
    const cases = [
      ['/api/login', { password: testPassword }],
      ['/api/offers', validOffer()],
      ['/api/recommend', { budget: 5000, use: 'gaming' }],
      ['/api/logout', {}]
    ];
    for (const [route, body] of cases) {
      const response = await request(port, route, {
        method: 'POST', cookie: sessionCookie, body, headers: { origin: 'https://cross-origin.invalid' }
      });
      assert.equal(response.status, 403, route);
      assert.match(response.json.error, /来源/);
    }
    const after = await request(port, '/api/offers', { cookie: sessionCookie });
    assert.deepEqual(after.json.offers, before.json.offers);
  });

  await t.test('PDD 未配置时给出明确的 503 和错误码', async () => {
    const status = await request(port, '/api/status', { cookie: sessionCookie });
    assert.equal(status.json.pdd.configured, false);
    assert.deepEqual(status.json.pdd.missing, ['PDD_CLIENT_ID', 'PDD_CLIENT_SECRET', 'PDD_PID']);
    const response = await request(port, '/api/pdd/search?keyword=Ryzen%205600', { cookie: sessionCookie });
    assert.equal(response.status, 503);
    assert.equal(response.json.code, 'PDD_NOT_CONFIGURED');
    assert.match(response.json.error, /未配置/);
  });

  await t.test('退出登录返回清除 Cookie 的响应', async () => {
    const response = await request(port, '/api/logout', { method: 'POST', cookie: sessionCookie, body: {} });
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie']?.[0] || '', /Max-Age=0/);
    assert.equal((await request(port, '/api/status')).status, 401);
  });
});
