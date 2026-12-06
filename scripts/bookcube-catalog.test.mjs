import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBookcubeSearchPage } from '../lib/bookcube-catalog.js';

const source = 'https://elib.geumcheonlib.seoul.kr/FxLibrary/product/list/';
const row = (auth = 'N') => `<li class="item">
  <div class="category">eBOOK</div><div class="subject"><a href="javascript:goView('230902728','','','${auth}');">데미안</a></div>
  <div class="info"><ul class="i1"><li><a>헤르만 헤세</a> 저</li><li>살림</li><li>2023-09-12</li></ul>
  <ul class="i2"><li>대출 1/1</li><li>예약 2</li><li>누적대출 44</li></ul></div>
  <div class="right_btn"><button>예약불가</button></div></li>`;
const html = (count, rows) => `<div id="container"><h2><span><em>총 ${count}종 (30권)</em></span></h2>
  <div class="book_list"><ul id="detail_list">${rows}</ul><ul id="grid_list">${rows}</ul></div></div>`;

test('Bookcube counts titles, ignores the grid duplicate, and preserves a disabled reservation', () => {
  const parsed = parseBookcubeSearchPage(html('1,002', row()), source, 2, x => x);
  assert.equal(parsed.totalResults, 1002);
  assert.equal(parsed.recordCount, 1);
  assert.equal(parsed.hasMore, true);
  const [book] = parsed.books;
  assert.equal(book.title, '데미안');
  assert.match(book.detailURL, /^https:\/\/elib\.geumcheonlib\.seoul\.kr\/FxLibrary\/product\/view\/\?num=230902728/);
  assert.deepEqual(book.decision, { text: '', holdingsCount: 1, availableCount: 0, reservationCount: 2, reservable: false });
});

test('Bookcube does not link around a title gate or mistake missing markup for a verified zero', () => {
  const [book] = parseBookcubeSearchPage(html(1, row('Y')), source, 1, () => null).books;
  assert.equal(book.detailURL, null);
  assert.equal(book.decision.state, 'unknown');
  assert.throws(() => parseBookcubeSearchPage(html(0, ''), source, 1, () => null));
  const empty = parseBookcubeSearchPage(html(0, '').replace('</ul>', '</ul><div class="no_data">검색결과가 없습니다</div>'), source, 1, () => null);
  assert.equal(empty.totalResults, 0);
  assert.equal(empty.books.length, 0);
});
