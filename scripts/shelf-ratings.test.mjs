import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editionRatings, shelfRatingCount } from '../public/ratings.js';
import { displayEdition } from '../public/book-display.js';

test('only matching edition snapshots and source-verified scopes reach a shelf card', () => {
  const selected={title:'데미안',author:'헤르만 헤세',isbn:'9788937460449'};
  const other={...selected,isbn:'9780000000019'};
  const ratings=[
    {platform:'aladin',rating:8.8,rating_scale:10,comparison_scope:'edition',isbn:selected.isbn},
    {platform:'kyobo',rating:10,rating_scale:10,comparison_scope:'edition',isbn:other.isbn},
    {platform:'amazon',rating:4.6,rating_scale:5,comparison_scope:'original_product'},
    {platform:'goodreads',rating:4.1,rating_scale:5,comparison_scope:'edition',isbn:selected.isbn}
  ];
  const snapshot={version:2,data:{ratings}};
  const records={[selected.isbn]:snapshot,[selected.title]:snapshot};
  assert.deepEqual(editionRatings(records,selected),[ratings[0],ratings[2]]);
  assert.deepEqual(editionRatings(records,other),[]);
  assert.deepEqual(editionRatings(records,{title:selected.title,author:selected.author}),[]);
  assert.deepEqual(editionRatings({[selected.isbn]:{...snapshot,version:1}},selected),[]);
  assert.equal(displayEdition('테오').isbn,'9791175772892');
  assert.equal(displayEdition('테오',{author:'다른 사람',isbn:other.isbn}).isbn,undefined);
  assert.equal(displayEdition('데미안',other).isbn,undefined);
});

test('missing counts, real zeroes, reviews, short comments and votes remain distinct', () => {
  assert.equal(shelfRatingCount({rating_count:0}),'평가 0개');
  assert.equal(shelfRatingCount({review_count:555}),'평가 수 미제공');
  assert.equal(shelfRatingCount({text_review_count:0}),'리뷰 0개');
  assert.equal(shelfRatingCount({text_review_count:3,short_review_count:2}),'리뷰 3개 · 짧은평 2개');
  assert.equal(shelfRatingCount({rating_count:12000,text_review_count:1}),'평가 12,000개');
});
