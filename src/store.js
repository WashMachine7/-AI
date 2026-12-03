import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/** Single-process JSON store: serialize the entire read/modify/write transaction. */
export function createOfferStore(filePath) {
  let pending = Promise.resolve();
  async function read() {
    try {
      const data = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (!Array.isArray(data)) throw new Error('报价数据格式错误，预期为数组。');
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  function update(transform) {
    const task = pending.then(async () => {
      const current = await read();
      const next = await transform(current);
      const temporaryFile = `${filePath}.${crypto.randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      try {
        await fs.writeFile(temporaryFile, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
        await fs.rename(temporaryFile, filePath);
      } finally {
        await fs.unlink(temporaryFile).catch(() => {});
      }
      return next;
    });
    pending = task.catch(() => {});
    return task;
  }
  return { read, update };
}
