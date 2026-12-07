import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { changeList, defaultList, listEntry, listId, mergeArchive, validArchive, visibleLists } from '../public/list-archive-model.js';
import { acceptArchive, loadArchive, outgoingArchive, saveList } from '../public/list-archive-local.js';
import { OWNER_KEY } from '../public/shelf-local.js';
import { GET, POST } from '../app/api/history-sync/route.js';

const sample = listEntry('시험 목록','https://example.org/list');

test('addresses remain links, with strict schemes, canonical URLs and no embedded credentials', async () => {
  assert.equal(await listId(defaultList.item.url),defaultList.id);
  assert.deepEqual(visibleLists([]),[defaultList]);
  assert.deepEqual(listEntry('  목록  ','HTTPS://EXAMPLE.ORG'),{title:'목록',url:'https://example.org/'});
  for (const address of ['javascript:alert(1)','data:text/plain,book','//example.org','https://a:b@example.org','https://a\n.example.org']) {
    assert.throws(() => listEntry('목록',address));
  }
  assert.throws(() => listEntry('  ',sample.url));
  assert.equal(validArchive([{...defaultList,item:{title:'목록',url:'javascript:x'}}]),false);
  assert.equal(validArchive([defaultList,defaultList]),false);
});

test('stale edits to an address or title never revive a deletion and explicit re-add survives', async () => {
  const id = await listId(sample.url);
  const added = changeList([],id,sample);
  assert.deepEqual(mergeArchive(added,changeList([],id,sample)),added);
  let offline = added;
  for (const title of ['목록 A','목록 B','목록 C']) {
    offline = changeList(offline,id,{title,url:'https://example.org/changed'},offline[0]);
  }
  const removed = changeList(added,id,null,added[0]);
  for (const merged of [mergeArchive(offline,removed),mergeArchive(removed,offline,added)]) {
    assert.equal(merged[0].item,null);
    assert.throws(() => changeList(merged,id,sample,offline[0]));
    assert.deepEqual(mergeArchive(changeList(merged,id,sample),offline,removed)[0].item,sample);
  }
  assert.deepEqual(visibleLists(mergeArchive([],changeList([],defaultList.id,null,defaultList))),[]);
});

test('old shelf-only requests preserve encrypted archives and tombstones, isolated by connection', async () => {
  const token = () => 'sls1-' + randomBytes(24).toString('base64url');
  const code = token(), other = token();
  const req = (key,data) => new Request('https://example.org/api/history-sync',{
    method:data ? 'POST' : 'GET', headers:{authorization:'Bearer '+key,'content-type':'application/json'},
    ...(data && {body:JSON.stringify(data)})});
  const shelf = {books:[],filters:{}};
  const add = changeList([],await listId(sample.url),sample);
  const tombstone = changeList([],defaultList.id,null,defaultList);
  await Promise.all([POST(req(code,{entries:[],archive:add})),POST(req(code,{entries:[],archive:tombstone}))]);
  const legacy = await POST(req(code,{entries:[{book:'시험 책',at:1}],shelf}));
  assert.equal(legacy.status,200);
  assert.equal(legacy.headers.get('cache-control'),'private, no-store');
  const state = await legacy.json();
  assert.deepEqual(state.shelf,shelf);
  assert.deepEqual(visibleLists(state.archive),add);
  assert.equal(state.entries[0].book,'시험 책');
  assert.equal((await GET(req(other))).status,404);
  assert.equal((await POST(req(code,{entries:[],archive:[{...defaultList,extra:'invalid'}]}))).status,400);
});

test('first link merges separate lists, a failed write keeps the durable copy, and codes stay isolated', async () => {
  const memory = new Map();
  let full = false;
  const keep = name => Object.getOwnPropertyDescriptor(globalThis,name);
  const originalStorage = keep('localStorage'), originalWindow = keep('window');
  const restore = (key,descr) => descr ? Object.defineProperty(globalThis,key,descr) : delete globalThis[key];
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key => memory.get(key) ?? null,
    setItem(key,value) { if (full) throw Error('quota'); memory.set(key,value); }
  }});
  Object.defineProperty(globalThis,'window',{configurable:true,value:new EventTarget()});
  try {
    await saveList(null,null,sample);
    const remote = changeList([],defaultList.id,null,defaultList);
    acceptArchive('group-a',remote);
    memory.set(OWNER_KEY,'group-a');
    assert.deepEqual(visibleLists(loadArchive()).map(row=>row.item),[sample]);
    const first = loadArchive().find(row => row.item);
    full = true;
    await assert.rejects(saveList('group-a',first,null));
    assert.deepEqual(visibleLists(loadArchive()).map(row=>row.item),[sample]);
    full = false;
    assert.deepEqual(outgoingArchive('group-b'),[]);
    memory.set(OWNER_KEY,'group-b');
    await assert.rejects(saveList('group-a',first,null));
    assert.deepEqual(visibleLists(loadArchive()),[defaultList]);
    assert.deepEqual(visibleLists(outgoingArchive('group-a')).map(row=>row.item),[sample]);
  } finally { restore('localStorage',originalStorage); restore('window',originalWindow); }
});
