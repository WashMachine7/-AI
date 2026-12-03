import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { callAiJson, testAiConnection } from '../src/ai-client.js';

const settings = { enabled: true, baseUrl: 'https://ai.example.com/v1/', apiKey: 'fake-unit-test-private-key', model: 'test-model', timeoutSeconds: 10 };
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const answer = (content, options) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), options);
const dependencies = (fetchImpl) => ({ fetchImpl, lookupImpl: publicLookup });

test('AI request sends the configured model, bearer credential and messages without response_format or retries', async () => {
  let calls = 0;
  const result = await callAiJson(settings, { system: 'Only JSON', user: '5000 budget' }, dependencies(async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://ai.example.com/v1/chat/completions');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, `Bearer ${settings.apiKey}`);
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), {
      model: 'test-model', messages: [{ role: 'system', content: 'Only JSON' }, { role: 'user', content: '5000 budget' }], temperature: 0.4, max_tokens: 3000
    });
    return answer('{"parts":["cpu-test"]}');
  }));
  assert.deepEqual(result, { parts: ['cpu-test'] });
  assert.equal(calls, 1);
});

test('an explicit completions endpoint is preserved and JSON fences and text arrays are accepted', async () => {
  const result = await callAiJson({ ...settings, baseUrl: 'https://ai.example.com/v1/chat/completions/' }, {}, dependencies(async (url) => {
    assert.equal(url, 'https://ai.example.com/v1/chat/completions');
    return answer([{ type: 'text', text: '```json\n{"ok":' }, { type: 'text', text: 'true}\n```' }]);
  }));
  assert.deepEqual(result, { ok: true });
});

test('missing and disabled settings never contact a provider', async () => {
  const noRequest = dependencies(async () => assert.fail('unexpected request'));
  for (const override of [{ enabled: false }, { apiKey: '' }, { model: '' }, { baseUrl: '' }]) {
    await assert.rejects(callAiJson({ ...settings, ...override }, {}, noRequest), { code: 'AI_NOT_CONFIGURED', statusCode: 503 });
  }
});

test('endpoint validation rejects insecure URLs, credentials, fragments and private or reserved IP addresses', async () => {
  for (const baseUrl of ['http://ai.example.com/v1', 'https://name:secret@ai.example.com/v1', 'https://ai.example.com/v1?api_key=secret', 'https://ai.example.com/v1#x', 'https://10.0.0.1/v1', 'https://169.254.169.254/', 'https://100.64.0.1/', 'https://198.18.0.1/', 'https://192.0.2.1/', 'https://[::ffff:127.0.0.1]/', 'https://[fe80::1]/', 'https://[2001:db8::1]/', 'https://[2002:7f00:1::1]/']) {
    await assert.rejects(callAiJson({ ...settings, baseUrl }, {}, dependencies(async () => assert.fail(baseUrl))), { code: 'AI_INVALID_ENDPOINT', statusCode: 400 });
  }
});

test('a public hostname resolving to any private address is rejected, while explicit local services work', async () => {
  await assert.rejects(callAiJson(settings, {}, {
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
    fetchImpl: async () => assert.fail('private DNS result must not be fetched')
  }), { code: 'AI_INVALID_ENDPOINT' });
  const local = await callAiJson({ ...settings, baseUrl: 'http://127.0.0.1:8123/v1' }, {}, {
    lookupImpl: async () => assert.fail('literal IP requires no DNS'),
    fetchImpl: async (url) => {
      assert.equal(url, 'http://127.0.0.1:8123/v1/chat/completions');
      return answer('{"ok":true}');
    }
  });
  assert.deepEqual(local, { ok: true });
});

test('an explicit local service may omit an API key and sends no bearer header', async () => {
  const local = await callAiJson({ ...settings, apiKey: '', baseUrl: 'http://127.0.0.1:8123/v1' }, {}, {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:8123/v1/chat/completions');
      assert.equal(options.headers.authorization, undefined);
      return answer('{"ok":true}');
    }
  });
  assert.deepEqual(local, { ok: true });
});

test('the explicitly configured private AI gateway is allowed over HTTP only on its exact origin', async () => {
  const gatewaySettings = { ...settings, baseUrl: 'http://10.144.144.5:3425/v1' };
  const result = await callAiJson(gatewaySettings, {}, {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://10.144.144.5:3425/v1/chat/completions');
      assert.equal(options.headers.authorization, `Bearer ${settings.apiKey}`);
      return answer('{"ok":true}');
    }
  });
  assert.deepEqual(result, { ok: true });
  for (const baseUrl of ['http://10.144.144.5:3426/v1', 'http://10.144.144.6:3425/v1']) {
    await assert.rejects(callAiJson({ ...gatewaySettings, baseUrl }, {}, dependencies(async () => assert.fail('disallowed endpoint'))), { code: 'AI_INVALID_ENDPOINT' });
  }
});

test('provider errors are sanitized and do not retry or expose response bodies or keys', async () => {
  for (const [status, code] of [[401, 'AI_AUTH_ERROR'], [403, 'AI_AUTH_ERROR'], [429, 'AI_RATE_LIMIT'], [503, 'AI_HTTP_ERROR'], [302, 'AI_HTTP_ERROR']]) {
    let calls = 0;
    await assert.rejects(callAiJson(settings, {}, dependencies(async () => {
      calls += 1;
      return new Response(`secret provider body ${settings.apiKey}`, { status });
    })), (error) => {
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /secret provider body|fake-unit-test-private-key/);
      return true;
    });
    assert.equal(calls, 1);
  }
  await assert.rejects(callAiJson(settings, {}, dependencies(async () => { throw new Error(settings.apiKey); })), (error) => {
    assert.equal(error.code, 'AI_CONNECTION_ERROR');
    assert.doesNotMatch(error.message, /fake-unit-test-private-key/);
    return true;
  });
});

test('timeouts, DNS failures and invalid timeout settings have explicit safe errors', async () => {
  await assert.rejects(callAiJson(settings, {}, dependencies(async () => { throw new DOMException('secret', 'TimeoutError'); })), { code: 'AI_TIMEOUT', statusCode: 504 });
  await assert.rejects(callAiJson(settings, {}, { lookupImpl: async () => { throw new Error(settings.apiKey); }, fetchImpl: async () => assert.fail('DNS failed') }), { code: 'AI_DNS_ERROR' });
  for (const timeoutSeconds of [0, 9, 121, 15.5, 'bad']) {
    await assert.rejects(callAiJson({ ...settings, timeoutSeconds }, {}, dependencies(async () => assert.fail('invalid timeout'))), { code: 'AI_INVALID_SETTINGS', statusCode: 400 });
  }
});

test('missing, malformed, non-object and excessive responses are rejected', async () => {
  for (const [response, code] of [
    [() => new Response('not-json'), 'AI_INVALID_RESPONSE'],
    [() => new Response('{"choices":[]}'), 'AI_EMPTY_RESPONSE'],
    [() => answer('an essay instead of JSON'), 'AI_INVALID_JSON'],
    [() => answer('[]'), 'AI_INVALID_JSON'],
    [() => answer('null'), 'AI_INVALID_JSON'],
    [() => new Response('x'.repeat(256 * 1024 + 1)), 'AI_RESPONSE_TOO_LARGE'],
    [() => new Response('', { headers: { 'content-length': String(256 * 1024 + 1) } }), 'AI_RESPONSE_TOO_LARGE']
  ]) {
    await assert.rejects(callAiJson(settings, {}, dependencies(async () => response())), { code });
  }
});

test('explicit connection testing uses a small JSON call and returns no provider text', async () => {
  let calls = 0;
  const result = await testAiConnection(settings, dependencies(async (_url, options) => {
    calls += 1;
    assert.equal(JSON.parse(options.body).max_tokens, 32);
    return answer('{"ok":true,"private":"provider-internal-text"}');
  }));
  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: true, model: 'test-model', message: 'AI 服务连接成功，可以生成配置方案。' });
  assert.doesNotMatch(JSON.stringify(result), /provider-internal|fake-unit-test-private-key/);
});

test('the production transport calls an explicit local endpoint and never follows redirects', async (t) => {
  let redirects = false;
  let calls = 0;
  const server = http.createServer(async (request, response) => {
    calls += 1;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, `Bearer ${settings.apiKey}`);
    assert.equal(JSON.parse(Buffer.concat(chunks)).model, 'test-model');
    if (redirects) {
      response.writeHead(302, { location: '/must-not-follow' });
      response.end();
    } else {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const localSettings = { ...settings, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  assert.deepEqual(await callAiJson(localSettings, {}), { ok: true });
  redirects = true;
  await assert.rejects(callAiJson(localSettings, {}), { code: 'AI_HTTP_ERROR' });
  assert.equal(calls, 2);
});
