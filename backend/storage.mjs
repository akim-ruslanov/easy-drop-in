import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const DEFAULT_DATA_DIR = fileURLToPath(new URL('./.cache', import.meta.url));
const queues = new Map();
let tmpSeq = 0;

export function dataDir() {
  return process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : DEFAULT_DATA_DIR;
}

export function dataFile(filename) {
  return path.join(dataDir(), filename);
}

// Serialize async read-modify-write operations per file path so concurrent
// requests and background scheduler ticks never clobber each other's updates.
function enqueue(filePath, fn) {
  const prev = queues.get(filePath) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  queues.set(filePath, tail);
  tail.finally(() => {
    if (queues.get(filePath) === tail) queues.delete(filePath);
  });
  return next;
}

async function writeAtomic(filePath, value, { pretty = false } = {}) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const text = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  const tmp = `${filePath}.${process.pid}.${++tmpSeq}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, filePath);
}

async function readOrFallback(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return fallback();
  }
}

export function createJsonStore(filename, fallback, { pretty = true } = {}) {
  const resolve = () => dataFile(filename);

  return {
    read() {
      const filePath = resolve();
      return enqueue(filePath, () => readOrFallback(filePath, fallback));
    },
    write(value) {
      const filePath = resolve();
      return enqueue(filePath, () => writeAtomic(filePath, value, { pretty }));
    },
    // Runs `mutator(current)` inside the per-file lock; skips writing if it
    // returns `undefined` or throws.
    update(mutator) {
      const filePath = resolve();
      return enqueue(filePath, async () => {
        const current = await readOrFallback(filePath, fallback);
        const result = await mutator(current);
        if (result !== undefined) {
          await writeAtomic(filePath, result.next, { pretty });
          return result.value;
        }
        return undefined;
      });
    },
  };
}
