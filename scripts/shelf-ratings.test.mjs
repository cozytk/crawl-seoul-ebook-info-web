import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactRating, editionRatings, shelfRatingCount } from '../public/ratings.js';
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

test('an ISBN-less Watcha listing stays bound to the exact verified shelf selection', () => {
  const isbn = '9791141617776';
  const row = {platform:'watcha',rating:3.5,rating_scale:5,rating_count:12,book_title:'테스트',author:'샘플',
    selected_isbn:isbn,comparison_scope:'watcha_entry',url:'https://pedia.watcha.com/ko/contents/bTest'};
  const check = patch => editionRatings({[isbn]:{version:2,data:{ratings:[{...row,...patch}]}}},{isbn});
  assert.equal(check({}).length,1);
  for (const changed of [{isbn:'9788937460449'}, {selected_isbn:'9788937460449'}, {author:''},
    {url:'https://example.org/ko/contents/bTest'}, {rating_count:0}])
    assert.deepEqual(check(changed),[]);
});

test('missing counts, real zeroes, reviews, short comments and votes remain distinct', () => {
  assert.equal(shelfRatingCount({rating_count:0}),'평가 0개');
  assert.equal(shelfRatingCount({review_count:555}),'평가 수 미제공');
  assert.equal(shelfRatingCount({text_review_count:0}),'리뷰 0개');
  assert.equal(shelfRatingCount({text_review_count:3,short_review_count:2}),'리뷰 3개 · 짧은평 2개');
  assert.equal(shelfRatingCount({rating_count:12000,text_review_count:1}),'평가 12,000개');
});

test('shelf shows 10-point scores, sums only typed written counts, and keeps real zeroes', () => {
  const format = data => compactRating({rating:9.7,rating_scale:10,...data});
  assert.deepEqual(format({rating_count:41}),{score:'9.7',number:'41',evidence:'평가 41개'});
  assert.deepEqual(format({rating:4,rating_scale:5,rating_count:3951}),{score:'8',number:'3,951',evidence:'평가 3,951개'});
  assert.equal(format({rating:4.14,rating_scale:5}).score,'8.3');
  assert.equal(format({rating:8.25}).score,'8.3');
  assert.equal(format({rating:0}).score,'0');
  assert.equal(format({rating:5,rating_scale:5}).score,'10');
  assert.equal(format({text_review_count:41,short_review_count:5,rating_count:400}).number,'400');
  assert.equal(format({text_review_count:36,short_review_count:1}).number,'37');
  assert.equal(format({text_review_count:0,short_review_count:0}).number,'0');
  assert.equal(format({short_review_count:5}).evidence,'짧은평 5개');
  assert.equal(format({rating_count:0}).number,'0');
  assert.equal(format({text_review_count:7}).evidence,'리뷰 7개');
  for (const unknown of [{},{rating_count:-1},{review_count:100},{rating_count:null},{text_review_count:0.1}])
    assert.equal(format(unknown).number,'');
});
