import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { getCache } from '@vercel/functions';
import { mergeHistory } from '../public/history-model.js';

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
  const states = [older ? unseal(older, key).history : null, ...slots.map(slot => slot?.history)].filter(Boolean);
  if (!incoming) return states.length ? mergeHistory(...states) : null;
  const history = mergeHistory(incoming, ...states);

  // Different browsers publish their own copies. A stale regional read cannot
  // overwrite the copy published by another device under a different key.
  let index = slots.findIndex(slot => slot?.device === device);
  const previous = slots[index];
  if (previous && Date.now() - previous.storedAt < 86400_000 &&
      JSON.stringify(history) === JSON.stringify(previous.history)) return history;
  if (index < 0) {
    const start = createHash('sha256').update(device).digest()[0] % DEVICE_SLOTS;
    for (let offset = 0; offset < DEVICE_SLOTS; offset++) {
      const candidate = (start + offset) % DEVICE_SLOTS;
      if (!slots[candidate]) { index = candidate; break; }
    }
    if (index < 0) {
      index = slots.reduce((oldest, slot, i) => slot.storedAt < slots[oldest].storedAt ? i : oldest, 0);
    }
  }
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
      const combined = mergeHistory(previous, incoming);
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
