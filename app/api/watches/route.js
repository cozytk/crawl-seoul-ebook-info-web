import { start, getRun } from 'workflow/api';
import { HookConflictError } from 'workflow/errors';
import { trackBook } from '../../../workflows/shelf.js';
import { registerTitles } from '../../../public/shelf-model.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const clientKey = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const starts = new Map();
function canStart(request) {
  const now = Date.now();
  const client = request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-forwarded-for') || 'local';
  for (const [key, bucket] of starts) if (bucket.until <= now) starts.delete(key);
  const bucket = starts.get(client) || { count: 0, until: now + 60000 };
  starts.set(client, bucket);
  return ++bucket.count <= 60;
}
const runKey = /^wrun_[a-z0-9_-]{10,100}$/i;
function ownedRun(request) {
  const id = request.headers.get('authorization')?.replace(/^Bearer /, '');
  return runKey.test(id || '') ? getRun(id) : null;
}
export async function POST(request) {
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host && new URL(origin).host !== request.headers.get('host')) return json({}, 403);
  if (!request.headers.get('content-type')?.includes('application/json')) return json({}, 415);
  if (!canStart(request)) return json({}, 429);
  const body = await request.json().catch(() => null);
  if (!body || !clientKey.test(body.key) || !body.book || !['object','string'].includes(typeof body.book)) return json({}, 400);
  const [book] = registerTitles([], [body.book]).titles;
  if (!book) return json({}, 400);
  try {
    const run = await start(trackBook, [book, body.alreadyChecked === true], { experimental_hook: { token: 'shelf:' + body.key } });
    return json({ id: run.runId }, 201);
  } catch (error) {
    if (HookConflictError.is(error)) return json({ id: error.conflictingRunId });
    console.error('Could not start shelf watch', error.name, error.message);
    return json({}, 503);
  }
}

export async function GET(request) {
  const run = ownedRun(request);
  if (!run) return json({}, 400);
  if (!(await run.exists)) return json({}, 404);
  const status = await run.status;
  if (status === 'completed') return json({ status, snapshot: await run.returnValue });
  if (status !== 'running' && status !== 'pending') return json({ status });
  const stream = run.getReadable({ namespace: 'availability', startIndex: -1 });
  const reader = stream.getReader();
  try {
    const snapshot = (await stream.getTailIndex()) >= 0 ? (await reader.read()).value : null;
    return json({ status, snapshot });
  } finally { await reader.cancel().catch(() => {}); }
}

export async function DELETE(request) {
  const run = ownedRun(request);
  if (!run) return json({}, 400);
  if (await run.exists && ['running', 'pending'].includes(await run.status)) await run.cancel();
  return json({ removed: true });
}
