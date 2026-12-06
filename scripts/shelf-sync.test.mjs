import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { editFilter, editShelf, emptyShelf, mergeShelves, seedShelf, shelfTitles, validShelf } from '../public/shelf-replica.js';
import { GET, POST } from '../app/api/history-sync/route.js';
import { updateReadingStatus } from '../public/shelf-books.js';

test('first link unions books, retains non-default legacy statuses, and converges in either order', () => {
  const a = seedShelf(['맥', '공통']);
  const b = seedShelf([updateReadingStatus('공통','read'),'폰']);
  const merged = mergeShelves(a,b);
  assert.deepEqual(merged,mergeShelves(b,a,merged));
  assert.deepEqual(new Set(shelfTitles(merged).map(book=>JSON.stringify(book))),
    new Set(['맥','폰',updateReadingStatus('공통','read')].map(book=>JSON.stringify(book))));
});
test('stale replicas and late status edits cannot revive deleted membership; explicit re-add can', () => {
  const base = seedShelf(['책']);
  const removed = editShelf(base,['책'],[]);
  let stale = base;
  for (const value of ['sam','waiting','available']) stale = editFilter(stale,'view',value);
  stale = editShelf(stale,['책'],[updateReadingStatus('책','reading')]);
  const merged = mergeShelves(stale, removed, base);
  assert.deepEqual(shelfTitles(merged),[]);
  const restored = editShelf(merged,[],['책']);
  assert.deepEqual(shelfTitles(mergeShelves(stale,removed,restored)),['책']);
});
test('late migration of a title-only row cannot resurrect a deleted selected book', () => {
  const book = {title:'작품',author:'저자'};
  const base = seedShelf([book]);
  const deleted = editShelf(base,[book],[]);
  assert.deepEqual(shelfTitles(mergeShelves(deleted,seedShelf(['작품']))),[]);
});
test('legacy history-only writes keep the shelf, and distinct groups cannot merge', async () => {
  const token = ()=>'sls1-'+randomBytes(24).toString('base64url');
  const a = token(), b = token();
  const req = (code,data) => new Request('https://example.org/api/history-sync',{
    method:data?'POST':'GET',headers:{authorization:'Bearer '+code,'x-history-device':'browser1','content-type':'application/json'},
    ...(data && {body:JSON.stringify(data)})});
  const post = (code,shelf)=>POST(req(code,{entries:[],...(shelf && {shelf})}));
  await post(a);
  await Promise.all([post(a,seedShelf(['하나'])),post(a,seedShelf(['둘']))]);
  await post(a);
  assert.deepEqual(new Set(shelfTitles((await (await GET(req(a))).json()).shelf)),new Set(['하나','둘']));
  assert.equal((await GET(req(b))).status,404);
  await post(b,seedShelf(['다른 그룹']));
  assert.deepEqual(shelfTitles((await (await GET(req(b))).json()).shelf),['다른 그룹']);
  assert.equal((await post(a,{books:[{}],filters:{}})).status,400);
  assert.equal(validShelf(emptyShelf()),true);
});

test('a legacy title and its only identified edition keep one row and the recorded status', () => {
  const edition = {title:'작품',author:'저자'};
  const legacy = seedShelf([updateReadingStatus('작품','read')]);
  const selected = seedShelf([edition]);
  assert.deepEqual(shelfTitles(mergeShelves(selected,legacy)),[updateReadingStatus(edition,'read')]);
});

test('local write failure preserves the last shelf and switching codes does not seed another group', async () => {
  const { outgoingShelf, acceptShelf, saveShelf, loadShelf, scopeKey } = await import('../public/shelf-local.js');
  const memory = new Map([['seoul-library:shelf', JSON.stringify(['기존'])]]);
  let failKey;
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>memory.get(k) ?? null, setItem(k,v) { if(k === failKey) throw Error('quota'); memory.set(k,v); }
  }});
  Object.defineProperty(globalThis,'window',{configurable:true,value:new EventTarget()});
  try {
    const first = outgoingShelf('group-a', false);
    acceptShelf('group-a',first,first);
    failKey = scopeKey('group-a');
    assert.equal(saveShelf([]),false);
    assert.deepEqual(loadShelf(),['기존']);
    failKey = null;
    const other = outgoingShelf('group-b', true);
    assert.deepEqual(shelfTitles(other),[]);
    acceptShelf('group-b',seedShelf(['별도']),other);
    assert.deepEqual(loadShelf(),['별도']);
    assert.deepEqual(shelfTitles(outgoingShelf('group-a',true)),['기존']);
  } finally {
    if(oldStorage) Object.defineProperty(globalThis,'localStorage',oldStorage); else delete globalThis.localStorage;
    if(oldWindow) Object.defineProperty(globalThis,'window',oldWindow); else delete globalThis.window;
  }
});

test('different editions survive first link separately, and deleting one preserves its sibling', () => {
  const work = {title:'같은 제목',author:'같은 저자'};
  const first = {...work,isbn:'9780000000002'};
  const second = {...work,isbn:'9780000000019'};
  const selected = seedShelf([first,second]);
  const old = seedShelf([updateReadingStatus(work,'read')]);
  assert.deepEqual(shelfTitles(mergeShelves(seedShelf([first]),old)),[updateReadingStatus(first,'read')]);
  const both = mergeShelves(old,seedShelf([first]),seedShelf([second]));
  assert.deepEqual(shelfTitles(both),[first,second]);
  assert.deepEqual(shelfTitles(selected),[first,second]);
  const removed = editShelf(both,[first,second],[second]);
  assert.deepEqual(shelfTitles(mergeShelves(both,old,removed)),[second]);
});
