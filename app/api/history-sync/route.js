import { syncHistory } from '../../../lib/history-storage.js';
import { HISTORY_LIMIT, SYNC_CODE_PATTERN, mergeHistory } from '../../../public/history-model.js';

import { validArchive } from '../../../public/list-archive-model.js';
import { validShelf } from '../../../public/shelf-replica.js';

export const dynamic = 'force-dynamic';

const json = (data, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' }
});

async function handle(request, write) {
  const code = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!SYNC_CODE_PATTERN.test(code || '')) return json({ error: 'invalid_code' }, 401);

  const device = request.headers.get('x-history-device') || 'legacy';
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(device)) return json({}, 400);
  let incoming;
  if (write) {
    const origin = request.headers.get('origin');
    const host = request.headers.get('host');
    const sameSite = !origin || origin === new URL(request.url).origin || origin === 'https://' + host ||
      (!process.env.VERCEL && origin === 'http://' + host);
    if (!sameSite) return json({}, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({}, 415);
    let data;
    try {
      const body = await request.text();
      if (body.length > 1_000_000) return json({}, 413);
      data = JSON.parse(body);
    } catch { return json({}, 400); }
    if (!Array.isArray(data?.entries) || data.entries.length > HISTORY_LIMIT) return json({}, 400);
    const latest = Date.now() + 60_000;
    if (data.clearedAt > latest || data.entries.some(entry => entry?.at > latest)) return json({ error: 'clock' }, 400);
    if (data.shelf !== undefined && !validShelf(data.shelf)) return json({error:'invalid_shelf'},400);
    if (data.archive !== undefined && !validArchive(data.archive)) return json({error:'invalid_archive'},400);
    incoming = { ...mergeHistory(data), ...(data.shelf && {shelf:data.shelf}), ...(data.archive && {archive:data.archive}) };
  }

  try {
    const history = await syncHistory(code, incoming, device);
    return history ? json(history) : json({ error: 'unknown_code' }, 404);
  } catch (error) {
    if (error instanceof RangeError) return json({error:'capacity'},413);
    console.warn('History sync storage unavailable', error.name);
    return json({ error: 'unavailable' }, 503);
  }
}

export const GET = request => handle(request, false);
export const POST = request => handle(request, true);
