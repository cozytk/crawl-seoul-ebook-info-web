import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { getCache } from '@vercel/functions';
import { mergeHistory } from '../public/history-model.js';

import { mergeArchive } from '../public/list-archive-model.js';
import { MAX_SHELF_RECORDS, mergeShelves } from '../public/shelf-replica.js';

function mergeState(...sources) {
  const history = mergeHistory(...sources);
  const shelves = sources.map(state => state?.shelf).filter(Boolean);
  const archives = sources.map(state => state?.archive).filter(Array.isArray);
  if (archives.length) history.archive = mergeArchive(...archives);
  if (!shelves.length) return history;
  const shelf = mergeShelves(...shelves);
  if (shelf.books.length > MAX_SHELF_RECORDS) throw new RangeError('Shelf capacity exceeded');
  return { ...history, shelf };
}

const runtime = getCache({ namespace: 'seoul-reading-history-v1', keyHashFunction: key => key });
const CACHE_SECONDS = 30 * 86400;
const queues = new Map();
const DEVICE_SLOTS = 8;

function storageKeys(code) {
  const secret = Buffer.from(code.slice(5), 'base64url');
  const id = createHash('sha256').update('seoul-history:').update(secret).digest('hex');
  const key = hkdfSync('sha256', secret, '', 'seoul-library/history/v1', 32);
  return { id, key };
}

function seal(state, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64url');
}

function unseal(record, key) {
  const bytes = Buffer.from(record, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}

async function redis(command) {
  const response = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.UPSTASH_REDIS_REST_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(command), cache: 'no-store', signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error('History database unavailable');
  const data = await response.json();
  if (data.error) throw new Error('History database command failed');
  return data.result;
}

const compareAndSet = `
local current = redis.call('GET', KEYS[1]) or ''
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1
`;

async function readCachedHistory(id, key, device, incoming) {
  const slotKeys = Array.from({ length: DEVICE_SLOTS }, (_, index) => id + ':' + index);
  const [older, ...rawSlots] = await Promise.all([id, ...slotKeys].map(cacheKey => runtime.get(cacheKey)));
  const slots = rawSlots.map(record => record ? unseal(record, key) : null);
  const states = [older ? unseal(older, key) : null, ...slots].filter(Boolean);
  const saved = states.length ? mergeState(...states.map(slot => slot.history)) : null;
  if (!incoming) return saved;
  const history = mergeState(incoming, saved);
  // A fresh snapshot goes to a different key while other regional reads may
  // still see older copies. Keep enough snapshots to reconcile overlapping
  // writes and refresh an active group's lifetime at most once a day.
  if (saved && JSON.stringify(history) === JSON.stringify(saved) &&
      states.some(slot => Date.now() - slot.storedAt < 86400_000)) return history;
  const start = createHash('sha256').update(device).update(JSON.stringify(incoming)).digest()[0] % DEVICE_SLOTS;
  const ordered = slotKeys.map((_, offset) => (offset + start) % DEVICE_SLOTS);
  const index = ordered.find(candidate => !slots[candidate]) ?? ordered.reduce((oldest, candidate) =>
    slots[candidate].storedAt < slots[oldest].storedAt ? candidate : oldest);
  const sealed = seal({ history, device, storedAt: Date.now() }, key);
  await runtime.set(slotKeys[index], sealed, { ttl: CACHE_SECONDS, name: 'Search history sync' });
  return history;
}

export async function syncHistory(code, incoming, device) {
  const { id, key } = storageKeys(code);
  const durable = Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
  const name = 'seoul-history:v1:' + id;

  if (durable) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const record = await redis(['GET', name]);
      const previous = record ? unseal(record, key).history : null;
      if (!incoming) return previous;
      const combined = mergeState(previous, incoming);
      if (previous && JSON.stringify(combined) === JSON.stringify(previous)) return previous;
      if (await redis(['EVAL', compareAndSet, 1, name, record || '', seal({ history: combined }, key)])) return combined;
    }
    throw new Error('History updated concurrently');
  }

  if (!incoming) return readCachedHistory(id, key);
  const work = (queues.get(id) || Promise.resolve()).catch(() => {}).then(() => readCachedHistory(id, key, device, incoming));
  queues.set(id, work);
  try { return await work; } finally { if (queues.get(id) === work) queues.delete(id); }
}
