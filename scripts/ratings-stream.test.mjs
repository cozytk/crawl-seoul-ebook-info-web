import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRatingResponse } from '../public/ratings.js';

test('publish a verified score before the slower platform finishes, including split UTF-8 characters', async () => {
  let writer;
  const body = new ReadableStream({ start(controller) { writer = controller; } });
  const response = new Response(body,{headers:{'content-type':'application/x-ndjson'}});
  const row = {platform:'aladin',book_title:'희망',rating:9,text_review_count:3};
  const final = {ratings:[row],statuses:{aladin:'done',amazon:'blocked'}};
  const encoder = new TextEncoder();
  const frame = value => encoder.encode(JSON.stringify(value)+'\n');
  let publish;
  const seen = new Promise(resolve => { publish = resolve; });
  const result = readRatingResponse(response,publish);
  const first = frame({platform:'aladin',row,status:'done'});
  const cut = first.indexOf(0xed)+1;
  writer.enqueue(first.slice(0,cut));
  writer.enqueue(first.slice(cut));
  const progress = await seen;
  assert.deepEqual(progress.ratings,[row]);
  assert.equal(progress.statuses.amazon,undefined);
  writer.enqueue(frame({done:final}));
  writer.close();
  assert.deepEqual(await result,final);
});

test('an interrupted stream remains incomplete and legacy JSON is accepted', async () => {
  const headers = {'content-type':'application/x-ndjson'};
  await assert.rejects(readRatingResponse(new Response('',{headers}),()=>{}));
  const data = {ratings:[],statuses:{kyobo:'not_found'}};
  assert.deepEqual(await readRatingResponse(Response.json(data),()=>{}),data);
});
