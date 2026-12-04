import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { getCache } from '@vercel/functions';
import { mergeHistory } from '../public/history-model.js';

const runtime = getCache({ namespace: 'seoul-reading-history-v1', keyHashFunction: key => key });
const CACHE_SECONDS = 30 * 86400;
const queues = new Map();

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

export async function syncHistory(code, incoming) {
  const { id, key } = storageKeys(code);
  const durable = Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
  const name = 'seoul-history:v1:' + id;

  async function exchange() {
    for (let attempt = 0; attempt < 5; attempt++) {
      const record = durable ? await redis(['GET', name]) : await runtime.get(id);
      const saved = record ? unseal(record, key) : null;
      const previous = saved?.history || null;
      if (!incoming) return previous;
      const combined = mergeHistory(previous, incoming);
      const storedAt = Date.now();
      const keepSaved = previous && JSON.stringify(combined) === JSON.stringify(previous) &&
        (durable || storedAt - saved.storedAt < 86400_000);
      if (keepSaved) return previous;
      const sealed = seal({ history: combined, storedAt }, key);
      if (durable) {
        if (!(await redis(['EVAL', compareAndSet, 1, name, record || '', sealed]))) continue;
      } else {
        await runtime.set(id, sealed, { ttl: CACHE_SECONDS, name: 'Search history sync' });
      }
      return combined;
    }
    throw new Error('History updated concurrently');
  }

  if (durable || !incoming) return exchange();
  // Runtime Cache has no atomic transaction. Serialize local writes, and clients
  // reconcile their saved copies with the server when they resume or reconnect.
  const work = (queues.get(id) || Promise.resolve()).catch(() => {}).then(exchange);
  queues.set(id, work);
  try { return await work; } finally { if (queues.get(id) === work) queues.delete(id); }
}
