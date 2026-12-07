import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSenSearchPage, senSearchRequest } from '../lib/sen-catalog.js';

const owned = (records = [], count = records.length, pages = count ? 1 : 0) => ({ statusCode: 200, ContentDataList: records, totalCount: String(count), totalPage: String(pages) });
const sub = (records = []) => ({ statusCode: 200, bookSearchResponses: records, bookTotalCount: records.length, pageTotalCount: records.length ? 1 : 0 });
const payload = (searchTY01 = owned(), searchTY02 = sub(), searchTY03 = owned()) => ({ statusCode: 200, searchTY01, searchTY02, searchTY03 });
const decide = item => ({ state: item.availableCount > 0 ? 'borrow_now' : 'unknown' });

test('SEN requests its public combined catalogue with native search headers and pagination', () => {
  const { url, headers } = senSearchRequest('시간 고양이', 2, { 'User-Agent': 'test' });
  assert.equal(url.origin, 'https://e-lib.sen.go.kr');
  assert.equal(url.pathname, '/api/contents/search');
  assert.equal(url.searchParams.get('searchKeyword'), '시간고양이');
  assert.equal(url.searchParams.get('currentCount'), '2');
  assert.equal(url.searchParams.get('pageCount'), '20');
  assert.equal(url.searchParams.get('userId'), '');
  assert.equal(headers['X-Requested-With'], 'XMLHttpRequest');
});

test('owned copies, audio and listed-only subscriptions are distinct', () => {
  const { books, totalResults } = parseSenSearchPage(payload(
    owned([{ title: '소장책', contentsKey: 'book01', copys: 5, loanCount: 2, resvCount: 0 }]),
    sub([{ ucm_title: '구독책', ucm_writer: '저자', ucm_ebook_isbn: '9788957072394' }]),
    owned([{ title: '오디오북', contentsKey: 'audio01', unlimitCopysYn: 'Y', copys: 0, loanCount: 0 }])
  ), 1, decide);
  assert.equal(totalResults, 3);
  assert.deepEqual(books.map(b => b.contentType), ['EB', 'SUBS', 'AB']);
  assert.equal(books[0].availableCount, 3);
  assert.equal(books[0].detailURL, 'https://e-lib.sen.go.kr/contents/detail?no=book01');
  assert.equal(books[1].isbn, '9788957072394');
  assert.equal(books[1].decision.state, 'unknown');
  assert.equal(books[2].availableCount, null);
});

test('empty searches are distinguished from partial or provider errors', () => {
  assert.equal(parseSenSearchPage(payload(), 1, decide).totalResults, 0);
  const bookersEmpty = { ...sub(), bookSearchResponses: null };
  assert.equal(parseSenSearchPage(payload(owned(), bookersEmpty), 1, decide).totalResults, 0);
  const missingRows = { ...bookersEmpty, bookTotalCount: 2, pageTotalCount: 1 };
  assert.deepEqual(parseSenSearchPage(payload(owned(), missingRows), 1, decide).failed, ['searchTY02']);
  assert.equal(parseSenSearchPage(payload(owned(), missingRows), 2, decide).totalResults, 2);
  const partial = parseSenSearchPage(payload(owned([{ title: '책' }], 8, 2), { statusCode: 503 }), 1, decide);
  assert.equal(partial.totalResults, null);
  assert.equal(partial.hasMore, true);
  assert.deepEqual(partial.failed, ['searchTY02']);
  assert.throws(() => parseSenSearchPage({ statusCode: 200 }, 1, decide));
  assert.throws(() => parseSenSearchPage({ statusCode: 503 }, 1, decide));
});
