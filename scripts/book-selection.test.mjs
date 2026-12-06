import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBookSuggestions } from '../lib/book-suggestions.js';
import { bookIdentity } from '../public/book-identity.js';
import { entriesFrom, groupEntries, readSearchView, searchViewURL } from '../public/search-model.js';
import { classifyTitle, registerTitles } from '../public/shelf-model.js';

const grant = { title: '바이브', author: '애덤 그랜트', isbn: '9788947503396' };
const lee = { title: '바이브', author: '이하영', isbn: '9788935704330' };
const row = (book, index, category = '국내도서') => `
<li class="prod_item">
  <a class="prod_info"><span class="prod_category">[${category}]</span><span id="cmdtName_${index}">${book.title}</span></a>
  <div class="prod_thumb_box"><img data-kbbfn-bid="${book.barcode || book.isbn || ''}"></div>
  <div class="prod_author_info">
    <a class="author">${book.author}</a><span class="type">저자(글)</span>
    <a class="author">홍지수</a><span class="type">번역</span>
  </div>
  <div class="prod_publish"><a class="text">한국경제신문</a></div>
</li>`;

test('catalogue suggestions rank exact titles first and retain both authors', () => {
  const books = [
    { title: '바이브 코딩', author: '개발자', barcode: '480D260887770' }, grant, lee, { ...grant, isbn: '' }, { title: 'AI 개발', author: '개발자' }
  ];
  const html = `<input id="targetHidden" value="total"><input name="totalNumber" value="5">
    <ul id="shopData_list">${books.map((book, index) => row(book, index)).join('')}</ul>`;
  const choices = parseBookSuggestions(html, '바이브');
  assert.deepEqual(choices.map(item => item.author), ['애덤 그랜트', '이하영', '개발자']);
  assert.equal(choices[0].isbn, grant.isbn);
  assert.deepEqual(choices.map(item => item.coverImageURL), [grant.isbn, lee.isbn, '480D260887770'].map(barcode =>
    `https://contents.kyobobook.co.kr/sih/fit-in/200x0/pdt/${barcode}.jpg`));
  assert.throws(() => parseBookSuggestions('<html>Temporary error</html>', '바이브'));
});

test('a book selection checks identity before treating an availability record as a match', () => {
  const translated = { title: '[자기계발] 바이브 (VIBE)', author: '애덤 그랜트 지음 / 홍지수 옮김', decision: { state: 'unavailable' } };
  const unrelated = { ...lee, decision: { state: 'borrow_now' } };
  const prefix = { title: '바이브 코딩 시작하기', author: grant.author, decision: { state: 'borrow_now' } };
  const unknown = { title: '바이브', decision: { state: 'borrow_now' } };
  const sources = [{ ok: true, searchable: true, books: [translated, unrelated, prefix, unknown] }];
  assert.equal(bookIdentity(grant, { title: '바이브', isbn: grant.isbn }), 'match');
  assert.equal(bookIdentity(grant, { title: '바이브', author: '홍지수 지음 / 애덤 그랜트 옮김' }), 'different');
  assert.deepEqual(entriesFrom(sources, grant).map(entry => entry.book), [translated]);
  assert.equal(groupEntries(entriesFrom(sources, grant), 'relevance', '바이브', grant)[0].title, grant.title);
  assert.equal(classifyTitle(grant, sources).category, 'check');
  assert.equal(classifyTitle(grant, [{ ...sources[0], books: [translated, unrelated] }]).category, 'unavailable');
});

test('a selected author survives saved lists, shared links, and duplicate registration', () => {
  const update = registerTitles(['테오', '바이브'], [grant, lee, grant, '바이브']);
  assert.deepEqual(update.titles, ['테오', grant, lee]);
  assert.equal(update.updated, 1);
  assert.equal(update.added, 1);
  assert.equal(update.duplicates, 2);
  const view = { ...readSearchView('https://example.com/search?q=바이브&format=ebook'), selection: grant };
  assert.deepEqual(readSearchView(searchViewURL('https://example.com/search', view)), view);
  const raw = searchViewURL('https://example.com/search?author=애덤+그랜트&isbn=9788947503396', { ...view, selection: null });
  assert.equal(readSearchView(raw).selection, undefined);
});

test('the picker keeps different ISBNs for the same title and author', () => {
  const editions = [{ title: '데미안', author: '헤르만 헤세', isbn: '9788937460449' },
    { title: '데미안', author: '헤르만 헤세', isbn: '9788954633612' }];
  const html = `<input id="targetHidden" value="total"><input name="totalNumber" value="2"><ul id="shopData_list">${editions.map((book,i) => row(book,i)).join('')}</ul>`;
  assert.deepEqual(parseBookSuggestions(html, '데미안').map(book => book.isbn), editions.map(book => book.isbn));
});
