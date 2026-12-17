import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { createSearchRouter } from '../lib/search-runtime.js';
import { groups, projectedStates, displayState, observation, due, failed, immediate,
  SHORT_INTERVAL, LONG_INTERVAL, MAX_REQUESTS } from '../public/shelf-availability.js';
import { shelfBookKey } from '../public/shelf-model.js';

const book = { title:'가상 제목',author:'가상 저자',isbn:'9781234567897' };
const other = { ...book,isbn:'9781234567880' };
const journal = { ...book,edition:book.isbn,id:'journal-1',source:'local',status:'reading' };
const now = Date.parse('2025-03-17T08:30:00Z');
const stamp = ms=>new Date(now-ms).toISOString();
const provider = { providerId:'test',ok:true,searchable:true,books:[],checkedAt:stamp(5000) };
const result = (...libraryResults)=>({libraryResults,searchedAt:stamp(0)});
const prior = observation(book,result(provider),undefined,now);

test('status projection respects explicit shelf states, exact editions, review conflicts and old titles',()=>{
  const states = projectedStates([book,other,book.title],[journal]);
  const status = (b,set=new Set())=>displayState(b,states,set);
  assert.equal(status(book),'reading');
  assert.equal(status(book.title),'planned');
  assert.equal(status(other),'planned');
  assert.equal(status(book,new Set([shelfBookKey(book)])),'planned');
  for (const readingStatus of ['borrowed','reserved','paused','stopped','read','reading'])
    assert.equal(status({ ...book,readingStatus }),readingStatus);
  assert.equal(projectedStates([book],[journal,{ ...journal,id:'journal-2',status:'read' }]).size,0);
  assert.equal(projectedStates([book],[{ ...journal,status:'unknown' }]).size,0);
  assert.equal(projectedStates([book],[{ ...journal,author:'가상 동명이인' }]).size,0);
  assert.equal(projectedStates([],[journal]).size,0);
  assert.deepEqual(groups.current,['borrowed','reading']);
  assert.deepEqual(groups.wanted,['planned','reserved']);
  assert.equal(new Set([...groups.current,...groups.wanted]).size,4);
  assert.equal(groups.all.length,7);
});

test('30 min for waiting, mutual and paid, 6 hours only for immediate loans, including boundary',()=>{
  assert.equal(MAX_REQUESTS,2);
  assert.equal(SHORT_INTERVAL,1800000);
  assert.equal(LONG_INTERVAL,21600000);
  for (const category of ['reserve','mutual','unavailable','check','sam','now']) {
    const age = category==='now' ? LONG_INTERVAL : SHORT_INTERVAL;
    assert.equal(due({category,searchedAt:stamp(age-1)},now),false);
    assert.equal(due({category,searchedAt:stamp(age)},now),true);
  }
  assert.equal(immediate({category:'now',entry:{provider:{isExternalProvider:true}}}),false);
  assert.equal(due(undefined,now),true);
  assert.equal(due({category:'now',searchedAt:stamp(-5000)},now),true);
});

test('successful empty result, cache hit, mixed response and stale timestamp',()=>{
  assert.equal(prior.category,'unavailable');
  assert.equal(prior.origin,'live');
  assert.equal(prior.searchedAt,stamp(5000));
  const hit = { ...provider,cacheHit:true,checkedAt:stamp(6000) };
  const cached = observation(book,result(hit),undefined,now);
  assert.equal(cached.origin,'cache');
  assert.equal(cached.searchedAt,hit.checkedAt);
  assert.equal(observation(book,result(hit),prior,now).searchedAt,prior.searchedAt);
  const mixed = observation(book,result(hit,{ ...provider,providerId:'b' }),undefined,now);
  assert.equal(mixed.origin,'mixed');
  assert.equal(mixed.searchedAt,provider.checkedAt);
  assert.equal(observation(book,result({ ...hit,checkedAt:null }),undefined,now).searchedAt,undefined);
  assert.equal(observation(book,result(),undefined,now).searchedAt,undefined);
});

test('failure, interruption or partial sources never replace the previous route or successful time',()=>{
  const recent = { ...provider,checkedAt:stamp(10),books:[{ ...book,decision:{state:'borrow_now'} }] };
  const offline = { ...recent,providerId:'b',ok:false,searchable:false,books:[] };
  for (const data of [result(),result(offline),result(recent,offline),result({...recent,partialResults:true}),
    result({...recent,refreshFailed:true}),{...result(recent),totalProviders:2}]) {
    const stale = observation(book,data,prior,now);
    assert.equal(stale.searchedAt,prior.searchedAt);
    assert.equal(stale.category,prior.category);
    assert.ok(stale.refreshFailed);
    assert.equal(observation(book,data,undefined,now).searchedAt,undefined);
  }
  let interrupted = failed(prior,'interrupted',now);
  assert.equal(interrupted.searchedAt,prior.searchedAt);
  assert.equal(due(interrupted,now+59999),false);
  assert.equal(due(interrupted,now+60000),true);
  for (let i=0;i<10;i++) interrupted=failed(interrupted,'failed',now);
  assert.equal(interrupted.retryAt,now+SHORT_INTERVAL);
  assert.equal(failed(prior,'limited',now,90000).retryAt,now+90000);
});

test('fresh loan scope calls only library providers and bypasses existing server results', async t=>{
  const calls=[];
  const app=express();
  app.use('/api/search',createSearchRouter({
    providers:[{id:'digital'},{id:'paper',physicalProvider:true},{id:'subscription',externalProvider:true}],
    search:async p=>{ calls.push(p.id); return { ...provider,providerId:p.id }; },
    validateQuery:()=>null,consumeRateLimit:()=>true,buildFlow:()=>({})
  }));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{ server.closeAllConnections(); server.close(); });
  const url='http://127.0.0.1:'+server.address().port+'/api/search?q=synthetic';
  await fetch(url);
  const hit=await (await fetch(url+'&scope=loans')).json();
  assert.ok(hit.cacheHit);
  const manual=await (await fetch(url+'&scope=loans&fresh=1')).json();
  assert.equal(manual.totalProviders,2);
  assert.ok(!manual.cacheHit);
  assert.deepEqual(calls,['digital','paper','subscription','digital','paper']);
  for (const arg of ['loans&providers=subscription','bad']) assert.equal((await fetch(url+'&scope='+arg)).status,400);
});
