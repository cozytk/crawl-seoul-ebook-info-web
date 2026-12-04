import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { GET, POST } from '../app/api/history-sync/route.js';
import { mergeHistory } from '../public/history-model.js';

const group = () => 'sls1-' + randomBytes(24).toString('base64url');
const request = (code, state, device = 'desktop') => new Request('https://example.org/api/history-sync', {
  method: state ? 'POST' : 'GET',
  headers: { Authorization: 'Bearer ' + code, 'X-History-Device': device, ...(state && { 'Content-Type': 'application/json' }) },
  ...(state && { body: JSON.stringify(state) })
});
const record = (book, at) => ({ entries: [{ book, at }] });

test('search history merges legacy titles and selected editions in newest-first order', () => {
  const edition = { title: '바이브', author: '애덤 그랜트', isbn: '9791173329104' };
  const old = record(edition, 1);
  const recent = { entries: [...record('명상의 쓸모', 3).entries, ...record(edition, 2).entries] };
  const combined = mergeHistory(old, recent);
  assert.deepEqual(combined.entries.map(entry => entry.book), ['명상의 쓸모', edition]);
  assert.deepEqual(mergeHistory(recent, old), combined);
  assert.deepEqual(mergeHistory({ clearedAt: 2 }, combined).entries, record('명상의 쓸모', 3).entries);
});

test('history API isolates codes and preserves concurrent searches and a shared clear', async () => {
  const code = group();
  const other = group();
  const earlier = Date.now() - 30;
  const first = record('기존 검색', earlier);
  assert.equal((await GET(request('invalid'))).status, 401);
  assert.equal((await GET(request(code))).status, 404);
  assert.equal((await POST(request(code, first))).status, 200);
  await Promise.all([
    POST(request(code, record('맥 검색', earlier + 1))),
    POST(request(code, record('아이폰 검색', earlier + 2), 'iphone'))
  ]);
  const shared = await GET(request(code));
  assert.equal(shared.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual((await shared.json()).entries.map(entry => entry.book), ['아이폰 검색', '맥 검색', '기존 검색']);
  assert.equal((await GET(request(other))).status, 404);
  await POST(request(code, { clearedAt: earlier + 3, entries: [] }));
  const reconnect = await POST(request(code, first));
  assert.deepEqual(await reconnect.json(), { clearedAt: earlier + 3, entries: [] });
});
