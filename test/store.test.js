import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createOfferStore } from '../src/store.js';

async function temporaryStore(t, relativeFile = 'offers.json') {
  const temporaryParent = path.resolve(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporaryParent, 'pc-build-store-test-'));
  t.after(async () => {
    const target = path.resolve(root);
    const relative = path.relative(temporaryParent, target);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'cleanup must stay inside os.tmpdir()');
    assert.ok(path.basename(target).startsWith('pc-build-store-test-'), 'cleanup must target the created test directory');
    await fs.rm(target, { recursive: true, force: true });
  });
  const filePath = path.join(root, relativeFile);
  return { root, filePath, store: createOfferStore(filePath) };
}

test('reading a missing offer file returns an empty list without creating it', async (t) => {
  const { filePath, store } = await temporaryStore(t);

  assert.deepEqual(await store.read(), []);
  await assert.rejects(fs.stat(filePath), { code: 'ENOENT' });
});

test('updating creates parent directories and persists offers for a new store instance', async (t) => {
  const { filePath, store } = await temporaryStore(t, path.join('nested', 'quotes', 'offers.json'));
  const offers = [{ id: 'quote-one', title: '测试报价', price: 699, shipping: 0 }];

  assert.deepEqual(await store.update(() => offers), offers);
  assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), offers);
  assert.deepEqual(await createOfferStore(filePath).read(), offers);
  assert.deepEqual(await fs.readdir(path.dirname(filePath)), ['offers.json']);
});

test('concurrent asynchronous updates serialize complete transactions without losing offers', async (t) => {
  const { root, filePath, store } = await temporaryStore(t);
  const count = 40;
  let activeTransforms = 0;
  let maximumActiveTransforms = 0;
  const observedLengths = [];

  const results = await Promise.all(Array.from({ length: count }, (_, index) => store.update(async (offers) => {
    activeTransforms += 1;
    maximumActiveTransforms = Math.max(maximumActiveTransforms, activeTransforms);
    observedLengths.push(offers.length);
    await setImmediate();
    activeTransforms -= 1;
    return [...offers, { id: `quote-${index}` }];
  })));

  const expected = Array.from({ length: count }, (_, index) => ({ id: `quote-${index}` }));
  assert.equal(maximumActiveTransforms, 1);
  assert.deepEqual(observedLengths, Array.from({ length: count }, (_, index) => index));
  assert.deepEqual(results.map((offers) => offers.length), Array.from({ length: count }, (_, index) => index + 1));
  assert.deepEqual(await store.read(), expected);
  assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), expected);
  assert.deepEqual(await fs.readdir(root), ['offers.json']);
});

test('a rejected transform preserves persisted offers and does not block later updates', async (t) => {
  const { root, filePath, store } = await temporaryStore(t);
  const original = [{ id: 'original' }];
  await store.update(() => original);
  const failure = new Error('deliberate transform failure');

  await assert.rejects(store.update(async (offers) => {
    offers.push({ id: 'must-not-persist' });
    await setImmediate();
    throw failure;
  }), (error) => error === failure);

  assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), original);
  const expected = [...original, { id: 'recovered' }];
  assert.deepEqual(await store.update((offers) => [...offers, { id: 'recovered' }]), expected);
  assert.deepEqual(await store.read(), expected);
  assert.deepEqual(await fs.readdir(root), ['offers.json']);
});

test('serialization failure leaves the original file intact and cleans up temporary files', async (t) => {
  const { root, store } = await temporaryStore(t);
  const original = [{ id: 'original' }];
  await store.update(() => original);
  const circular = [];
  circular.push(circular);

  await assert.rejects(store.update(() => circular), TypeError);

  assert.deepEqual(await store.read(), original);
  assert.deepEqual(await fs.readdir(root), ['offers.json']);
  await store.update((offers) => [...offers, { id: 'after-serialization-error' }]);
  assert.deepEqual(await store.read(), [...original, { id: 'after-serialization-error' }]);
});

test('reading a non-array JSON document rejects invalid persisted data', async (t) => {
  const { filePath, store } = await temporaryStore(t);
  for (const payload of ['{}', 'null', '"offers"']) {
    await fs.writeFile(filePath, payload, 'utf8');
    await assert.rejects(store.read(), /数组/);
  }
});

test('reading malformed JSON rejects instead of silently discarding persisted data', async (t) => {
  const { filePath, store } = await temporaryStore(t);
  await fs.writeFile(filePath, '[{"id":"incomplete"}', 'utf8');

  await assert.rejects(store.read(), SyntaxError);
});
