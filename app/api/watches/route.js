import { start, getRun } from 'workflow/api';
import { HookConflictError, RunExpiredError, StreamError, WorkflowRunNotFoundError } from 'workflow/errors';
import { trackBook } from '../../../workflows/shelf.js';
import { isReadingActive, registerTitles, SHELF_CHECK_INTERVAL } from '../../../public/shelf-model.js';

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
function isMissing(error) {
  return RunExpiredError.is(error) || WorkflowRunNotFoundError.is(error) || error?.status === 410;
}

export async function POST(request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  const sameSite = !origin || origin === new URL(request.url).origin || origin === 'https://' + host ||
    (!process.env.VERCEL && origin === 'http://' + host);
  if (!sameSite) return json({}, 403);
  if (!request.headers.get('content-type')?.includes('application/json')) return json({}, 415);
  if (!canStart(request)) return json({}, 429);
  const body = await request.json().catch(() => null);
  if (!body || !clientKey.test(body.key) || !body.book || !['object','string'].includes(typeof body.book)) return json({}, 400);
  const [book] = registerTitles([], [body.book]).titles;
  if (!book || !isReadingActive(book)) return json({}, 400);
  const now = Date.now();
  const lastChecked = typeof body.lastCheckedAt === 'string' ? Date.parse(body.lastCheckedAt) : NaN;
  const nextCheckAt = Number.isFinite(lastChecked) ? Math.max(now, Math.min(now, lastChecked) + SHELF_CHECK_INTERVAL)
    : body.alreadyChecked === true ? now + SHELF_CHECK_INTERVAL : now;
  const schedule = nextCheckAt > now ? nextCheckAt : false;
  try {
    const run = await start(trackBook, [book, schedule], { experimental_hook: { token: 'shelf:' + body.key } });
    return json({ id: run.runId, nextCheckAt: new Date(nextCheckAt).toISOString() }, 201);
  } catch (error) {
    if (HookConflictError.is(error)) return json({ id: error.conflictingRunId });
    console.error('Could not start shelf watch', error.name, error.message);
    return json({}, 503);
  }
}

export async function GET(request) {
  const run = ownedRun(request);
  if (!run) return json({}, 400);
  try {
    const status = await run.status;
    if (status === 'completed') return json({ status, snapshot: await run.returnValue });
    if (status !== 'running' && status !== 'pending') return json({ status });
    const stream = run.getReadable({ namespace: 'availability', startIndex: -1 });
    const tail = await stream.getTailIndex().catch(error => {
      if (StreamError.is(error) && error.status === 404) return -1;
      throw error;
    });
    if (tail < 0) return json({ status, snapshot: null });
    const reader = stream.getReader();
    try {
      return json({ status, snapshot: (await reader.read()).value ?? null });
    } finally { await reader.cancel().catch(() => {}); }
  } catch (error) {
    if (isMissing(error)) return json({}, 404);
    console.warn('Could not read shelf watch', error.name, error.code, error.status);
    return json({}, 503);
  }
}

export async function DELETE(request) {
  const run = ownedRun(request);
  if (!run) return json({}, 400);
  try {
    if (['running', 'pending'].includes(await run.status)) await run.cancel();
    return json({ removed: true });
  } catch (error) {
    if (isMissing(error)) return json({ removed: true });
    console.warn('Could not cancel shelf watch', error.name, error.code, error.status);
    return json({}, 503);
  }
}
