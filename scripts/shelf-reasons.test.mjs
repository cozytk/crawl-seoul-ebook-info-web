import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { POST } from '../app/api/history-sync/route.js';
import { editReason, editShelf, mergeShelves, seedShelf, shelfReasons, shelfTitles, validShelf } from '../public/shelf-replica.js';
import { registerTitles, shelfBookKey, updateReadingStatus } from '../public/shelf-books.js';

const work = { title:'데미안', author:'헤르만 헤세' };
const edition = { ...work, isbn:'9788937460449' };
const other = { ...work, isbn:'9780000000019' };
const snapshot = (s,b=edition) => shelfReasons(s).get(shelfBookKey(b));
const write = (s,text,b=edition) => editReason(s,snapshot(s,b),text);

test('plain reasons stay out of books, retain newlines, validate length and bind only to the chosen edition', () => {
  const old = seedShelf([edition,other]);
  assert.equal(old.reasons, undefined);
  const text = '<b>메모</b>\n다시 읽기';
  const saved = write(old,'  '+text+'  ');
  assert.equal(snapshot(saved).text,text);
  assert.deepEqual(shelfTitles(saved),shelfTitles(old));
  assert.equal(snapshot(saved,other).text,'');
  assert.throws(()=>write(saved,'책'.repeat(201)));
  assert.equal(snapshot(write(saved,'책'.repeat(200))).text.length,200);
  assert.equal(snapshot(write(saved,'  \n ')).text,'');
  assert.equal(validShelf({...saved,reasons:[...saved.reasons,...saved.reasons]}),false);
  for(const field of [{text:42},{text:'no\0'},{text:' '},{member:3},{rev:-1},{text:'a'.repeat(201)},{extra:'bad'}])
    assert.equal(validShelf({...saved,reasons:[{...saved.reasons[0],...field}]}),false);
});

test('status and note converge independently across offline edits, older clients, and stale writes', () => {
  const base = seedShelf([edition]);
  const noted = write(base,'수업 준비');
  const status = editShelf(base,[edition],[updateReadingStatus(edition,'paused')]);
  const combined = mergeShelves(noted,status,base);
  assert.deepEqual(combined,mergeShelves(status,noted,combined));
  assert.equal(snapshot(combined).text,'수업 준비');
  assert.equal(shelfTitles(combined)[0].readingStatus,'paused');
  assert.throws(()=>editReason(combined,snapshot(base),'오래된 탭'));
  const legacy = {...combined}; delete legacy.reasons;
  assert.deepEqual(mergeShelves(legacy,combined),combined);
  const deleted = write(combined,'');
  const offline = write(write(combined,'오프라인 수정'),'늦은 수정');
  assert.equal(snapshot(mergeShelves(offline,deleted)).text,'');
  const rewritten = write(deleted,'독서 모임');
  assert.equal(snapshot(mergeShelves(deleted,offline,rewritten)).text,'독서 모임');
});

test('title upgrade preserves its note, removal and re-adding start a new membership', () => {
  const old = write(seedShelf(['데미안']),'읽어 보기','데미안');
  const upgraded = editShelf(old,['데미안'],registerTitles(['데미안'],[edition]).titles);
  assert.equal(snapshot(upgraded).text,'읽어 보기');
  const removed = editShelf(upgraded,[edition],[]);
  assert.equal(removed.reasons,undefined);
  const again = editShelf(removed,[],[edition]);
  assert.equal(snapshot(mergeShelves(again,upgraded,old)).text,'');
  assert.throws(()=>editReason(again,snapshot(upgraded),'지난 책'));
  const linked = mergeShelves(old,seedShelf([edition]));
  assert.equal(snapshot(linked).text,'읽어 보기');
  const erased = mergeShelves(write(linked,''),old);
  assert.ok(erased.reasons.every(r=>r.text===''));
  const changed = mergeShelves(write(linked,'수정'),old);
  assert.equal(snapshot(changed).text,'수정');
  assert.deepEqual(changed.reasons.filter(r=>r.text).map(r=>r.text),['수정']);
  const legacy = mergeShelves(old,seedShelf([edition,other]));
  assert.equal(snapshot(legacy).text,'');
  assert.equal(snapshot(legacy,other).text,'');
});

test('sync endpoint accepts validated notes, preserves them across old writes and rejects malformed text',async()=>{
  const code = 'sls1-'+randomBytes(24).toString('base64url');
  const submit = shelf => POST(new Request('https://example.org/api/history-sync',{method:'POST',
    headers:{authorization:'Bearer '+code,'content-type':'application/json'},
    body:JSON.stringify({entries:[],shelf})}));
  const base = seedShelf([edition]);
  const noted = write(base,'이유');
  assert.equal((await submit(noted)).status,200);
  assert.equal(snapshot((await (await submit(base)).json()).shelf).text,'이유');
  assert.equal((await submit({...noted,reasons:[{...noted.reasons[0],text:'a'.repeat(201)}]})).status,400);
  const gone = write(noted,'');
  assert.equal((await submit(gone)).status,200);
  assert.equal(snapshot((await (await submit(noted)).json()).shelf).text,'');
});

test('first link binds local notes to a later group membership without restoring deleted notes', async t => {
  const { outgoingShelf, acceptShelf, saveReason, scopeKey, loadReasons } = await import('../public/shelf-local.js');
  const standalone = write(seedShelf([edition]),'독서 모임');
  const memory = new Map([[scopeKey(null),JSON.stringify(standalone)]]);
  const group = editShelf(seedShelf([]),[],[updateReadingStatus(edition,'paused')]);
  for (const [name, value] of Object.entries({window:new EventTarget(),localStorage:{
    getItem:k=>memory.get(k) ?? null, setItem:(k,v)=>memory.set(k,v), removeItem:k=>memory.delete(k)
  }})) {
    const old = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>{if(old) Object.defineProperty(globalThis,name,old); else delete globalThis[name];});
  }
  const previous = write(group,'다른 메모');
  const tombstone = write(previous,'');
  for (const state of [previous,tombstone]) {
    assert.equal(snapshot(mergeShelves(state,outgoingShelf('g',true,state))).text,snapshot(state).text);
  }
  const sent = outgoingShelf('g',true,group);
  const server = mergeShelves(group,sent);
  assert.equal(snapshot(server).text,'독서 모임');
  assert.equal(shelfTitles(server)[0].readingStatus,'paused');
  saveReason(null,snapshot(standalone),'모임에서 다시 읽기');
  acceptShelf('g',server,sent);
  assert.equal(loadReasons().get(shelfBookKey(edition)).text,'모임에서 다시 읽기');
  assert.throws(()=>saveReason(null,snapshot(standalone),'다른 책장'));
  assert.deepEqual(outgoingShelf('different',true).books,[]);
});
