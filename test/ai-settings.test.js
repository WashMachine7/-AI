import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAiSettingsStore } from '../src/ai-settings.js';

const defaults = {
  enabled: true, baseUrl: 'https://api.example.com/v1', model: '', apiKey: '', timeoutSeconds: 45
};

async function temporaryStore(t, customDefaults = defaults) {
  const temporaryParent = path.resolve(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporaryParent, 'pc-build-ai-settings-test-'));
  t.after(async () => {
    const target = path.resolve(root);
    const relative = path.relative(temporaryParent, target);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    assert.match(path.basename(target), /^pc-build-ai-settings-test-/);
    await fs.rm(target, { recursive: true, force: true });
  });
  const filePath = path.join(root, 'nested', 'ai-settings.json');
  return { root, filePath, store: createAiSettingsStore(filePath, customDefaults) };
}

test('missing AI settings use defaults without creating a secret file', async (t) => {
  const { filePath, store } = await temporaryStore(t);
  assert.deepEqual(await store.read(), defaults);
  assert.deepEqual(await store.publicSettings(), {
    enabled: true, baseUrl: defaults.baseUrl, model: '', hasApiKey: false, timeoutSeconds: 45
  });
  await assert.rejects(fs.stat(filePath), { code: 'ENOENT' });
});

test('saved AI settings persist across instances and never return a key publicly', async (t) => {
  const { filePath, store } = await temporaryStore(t);
  const result = await store.update({ baseUrl: 'https://ai.example.com/v1/', model: 'test-model', apiKey: 'test-only-secret', ignored: 'must-not-persist' });
  assert.deepEqual(result, { enabled: true, baseUrl: 'https://ai.example.com/v1', model: 'test-model', hasApiKey: true, timeoutSeconds: 45 });
  assert.equal(JSON.stringify(result).includes('test-only-secret'), false);
  const stored = JSON.parse(await fs.readFile(filePath, 'utf8'));
  assert.equal(stored.apiKey, 'test-only-secret');
  assert.equal(Object.hasOwn(stored, 'ignored'), false);
  assert.equal(Object.hasOwn(stored, 'clearApiKey'), false);
  assert.deepEqual(await createAiSettingsStore(filePath, defaults).read(), stored);
  assert.deepEqual(await createAiSettingsStore(filePath, defaults).publicSettings(), result);
  assert.deepEqual(await fs.readdir(path.dirname(filePath)), ['ai-settings.json']);
  if (process.platform !== 'win32') assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
});

test('empty key preserves an existing secret while explicit clear removes it', async (t) => {
  const { filePath, store } = await temporaryStore(t, { ...defaults, apiKey: 'environment-test-secret' });
  await store.update({ model: 'first', apiKey: '' });
  assert.equal((await store.read()).apiKey, 'environment-test-secret');
  await store.update({ apiKey: 'replacement-test-secret' });
  await store.update({ model: 'second', apiKey: '  ' });
  assert.equal((await store.read()).apiKey, 'replacement-test-secret');
  const cleared = await store.update({ clearApiKey: true });
  assert.equal(cleared.hasApiKey, false);
  assert.equal((await store.read()).apiKey, '');
  assert.equal((await createAiSettingsStore(filePath, { ...defaults, apiKey: 'environment-test-secret' }).read()).apiKey, '');
});

test('concurrent setting patches preserve each other and public reads wait for writes', async (t) => {
  const { store } = await temporaryStore(t);
  const first = store.update({ model: 'concurrent-test-model' });
  const second = store.update({ timeoutSeconds: 80 });
  const third = store.update({ apiKey: 'concurrent-test-secret' });
  const lastRead = store.publicSettings();
  await Promise.all([first, second, third]);
  assert.deepEqual(await lastRead, {
    enabled: true, baseUrl: defaults.baseUrl, model: 'concurrent-test-model', hasApiKey: true, timeoutSeconds: 80
  });
});

test('URL validation allows HTTPS public endpoints, local model servers and the configured AI gateway', async (t) => {
  const { store } = await temporaryStore(t);
  for (const baseUrl of ['https://api.example.com/v1', 'https://api.example.com/v1/chat/completions', 'http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:11434/v1', 'http://10.144.144.5:3425/v1']) {
    assert.equal((await store.update({ baseUrl })).baseUrl, baseUrl);
  }
});

test('invalid AI settings are rejected without altering the previous configuration', async (t) => {
  const { store } = await temporaryStore(t);
  await store.update({ model: 'valid-test-model', apiKey: 'unchanged-test-secret' });
  const original = await store.read();
  const badPatches = [
    null, [], 'bad', { enabled: 'true' }, { model: 12 }, { model: 'x'.repeat(161) }, { model: 'a\nb' },
    { apiKey: 123 }, { apiKey: 'x\ny' }, { apiKey: 'x'.repeat(8193) }, { clearApiKey: 'true' },
    { clearApiKey: true, apiKey: 'new-test-key' }, { timeoutSeconds: 9 }, { timeoutSeconds: 121 },
    { timeoutSeconds: 45.5 }, { timeoutSeconds: '45' }, { baseUrl: '' },
    ...[
      'http://api.example.com/v1', 'file:///etc/passwd', 'https://user:secret@api.example.com/v1',
      'https://api.example.com/v1?key=secret', 'https://api.example.com/v1#secret',
      'https://10.0.0.1/v1', 'https://172.20.0.1/v1', 'https://192.168.1.1/v1',
      'https://169.254.169.254/v1', 'https://100.100.100.200/v1', 'https://0.0.0.0/v1',
      'https://metadata.google.internal/v1', 'https://instance-data/v1', 'https://server.local/v1',
      'https://[fc00::1]/v1', 'https://[fe80::1]/v1', 'https://[::ffff:a00:1]/v1',
      'https://[64:ff9b::a00:1]/v1', 'https://127.0.0.2/v1', 'http://127.0.0.2/v1',
      'http://10.144.144.5:3426/v1', 'http://10.144.144.6:3425/v1'
    ].map((baseUrl) => ({ baseUrl }))
  ];
  for (const patch of badPatches) {
    await assert.rejects(store.update(patch), (error) => error.statusCode === 400 && error.code === 'AI_SETTINGS_INVALID');
    assert.deepEqual(await store.read(), original);
  }
  await store.update({ model: 'recovered' });
  assert.equal((await store.read()).model, 'recovered');
});

test('malformed saved settings fail explicitly instead of discarding secrets', async (t) => {
  const { filePath, store } = await temporaryStore(t);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  for (const content of ['{"broken"', 'null', '[]', '{"enabled":"yes"}']) {
    await fs.writeFile(filePath, content, 'utf8');
    await assert.rejects(store.read(), (error) => error.code === 'AI_SETTINGS_INVALID');
  }
});

test('AI environment defaults can be overridden by an explicitly saved file', async (t) => {
  const values = { AI_ENABLED: 'false', AI_BASE_URL: 'https://env.example.com/v1', AI_MODEL: 'env-model', AI_API_KEY: 'env-test-secret', AI_TIMEOUT_SECONDS: '60' };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    const { filePath, store } = await temporaryStore(t, {});
    assert.deepEqual(await store.read(), { enabled: false, baseUrl: values.AI_BASE_URL, model: values.AI_MODEL, apiKey: values.AI_API_KEY, timeoutSeconds: 60 });
    await store.update({ enabled: true, model: 'saved-model', clearApiKey: true });
    const restarted = createAiSettingsStore(filePath);
    assert.equal((await restarted.read()).model, 'saved-model');
    assert.equal((await restarted.read()).apiKey, '');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
