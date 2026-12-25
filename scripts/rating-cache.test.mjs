import {test} from 'node:test';
import assert from 'node:assert/strict';
import {due,mergeRecord,ratingKey,sites} from '../public/rating-cache.js';
import {editionRatings} from '../public/ratings.js';

const book = {title:'낙관하지 않는 희망', author:'테리 이글턴', isbn:'9791186430187'};
const observed = {platform:'kyobo',rating:8,rating_scale:10,rating_count:3,isbn:book.isbn,
  comparison_scope:'edition',crawled_at:'2026-01-02T00:00:00'};
const statuses = Object.fromEntries(Object.keys(sites).map(id => [id,id==='kyobo' ? 'done' : 'not_found']));
const first = mergeRecord(null,{ratings:[observed],statuses},100,book.title,book);
const again = (data,start = 101) => mergeRecord(first,data,start,book.title,book);

test('cache freshness bounds refresh, retries and superseded lookup revisions', () => {
  assert.ok(!due(first,first.time+86399999));
  assert.ok(due(first,first.time+86400000));
  assert.ok(due({...first,lookupRevision:4}));
  assert.ok(due({...first,time:Date.now()+86400000}));
  assert.ok(due({...first,data:{...first.data,pending:true}}));
  const limited = again({ratings:[observed],statuses:{...statuses,amazon:'blocked'}});
  assert.ok(!due(limited,limited.time+599999));
  assert.ok(due(limited,limited.time+600000));
});
test('late HTTP results and stale upstream caches cannot roll a score back', () => {
  const ratings = [{...observed,rating:2,crawled_at:'2026-01-01T22:00:00Z'}];
  assert.equal(again({ratings,statuses},99),first);
  assert.deepEqual(again({ratings,statuses}).data.ratings,[observed]);
  const refreshed = {...observed,rating:7,crawled_at:'2026-01-02T10:00:00+09:00'};
  assert.deepEqual(again({ratings:[refreshed],statuses}).data.ratings,[refreshed]);
});
test('partial streams, errors and ambiguous misses preserve evidence but a verified newer zero counts', () => {
  const partial = again({pending:true,ratings:[],statuses:{watcha:'blocked'}});
  assert.deepEqual(partial.data.ratings,[observed]);
  for (const status of ['blocked','network_error','not_found','parse_error','identity_mismatch','not_provided']) {
    assert.deepEqual(again({ratings:[],statuses:{kyobo:status}}).data.ratings,[{...observed,previous:true}]);
  }
  const wrong = again({ratings:[{...observed,isbn:'9788937460449'}],statuses});
  assert.equal(wrong.data.statuses.kyobo,'identity_mismatch');
  assert.deepEqual(wrong.data.ratings,[{...observed,previous:true}]);
  const zero = {...observed,rating:null,rating_count:0,crawled_at:'2026-01-03T00:00:00'};
  assert.deepEqual(again({ratings:[zero],statuses:{kyobo:'unrated'}}).data.ratings,[zero]);
});
test('author-specific keys never inherit another selection or an ISBN-only edition score', () => {
  const {title,author} = book;
  const key = ratingKey(title,{author});
  const work = {...observed,platform:'goodreads',comparison_scope:'work'};
  const records = {[key]:{...first,data:{ratings:[observed,work]}}};
  assert.deepEqual(editionRatings(records,{title,author}),[work]);
  assert.deepEqual(editionRatings(records,{title,author:'다른 작가'}),[]);
  assert.deepEqual(editionRatings(records,book),[]);
  assert.deepEqual(editionRatings(records,{title}),[]);
});
