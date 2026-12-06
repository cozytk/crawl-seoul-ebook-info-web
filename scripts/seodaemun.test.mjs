import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSeodaemunPage, libraryProviders } from '../server.js';

const url = libraryProviders.find(p => p.id === 'seodaemun').baseURL.replace('{searchTerm}', '공포');
const page = (total, body) => `<script>var params = { totalCount : "${total}", recordCount:20 };</script>${body}`;
const record = (counts, action = '') => `<ul class="book_resultList"><li>
 <p><span class="small ebook">전자책</span></p><ul><li class="tit"><a href="/elibrary-front/content/contentView.ink"
 onclick="searchList.fnContentClick(this,'001','4801171174172','1503','','N','5')">0.6의 공포, 사라지는 한국</a></li>
 <li class="writer">정재훈<span>21세기북스</span>2024-02-19</li></ul>
 <p class="use">[ 대출 : <strong>${counts}</strong> 예약 : <strong>0</strong> ]</p>${action}</li></ul>`;

test('Seodaemun public owned records retain the edition, counts, destination and loan state', () => {
  const [book] = parseSeodaemunPage(page(1, record('0/2')), url).books;
  assert.equal(book.author, '정재훈');
  assert.equal(book.availableCount, 2);
  assert.equal(book.storeName, '소장형');
  assert.equal(book.decision.state, 'borrow_now');
  assert.equal(new URL(book.detailURL).searchParams.get('brcd'), '4801171174172');
  assert.equal(parseSeodaemunPage(page(1, record('2/2', '<input value="예약">')), url).books[0].decision.state, 'reserve');
  assert.equal(parseSeodaemunPage(page(1, record('2/2')), url).books[0].decision.state, 'unavailable');
});

test('only the official explicit empty response is zero', () => {
  assert.deepEqual(parseSeodaemunPage(page(0, '<div class="book_resultTxt"><p>"제목" 에 대한 검색 결과가 없습니다.</p></div>'), url).books, []);
  for (const html of ['로그인 후 이용', '서비스 점검 중', page(0, ''), page(1, '<li/>')])
    assert.throws(() => parseSeodaemunPage(html, url));
});
