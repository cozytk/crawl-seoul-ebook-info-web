import assert from 'node:assert/strict';
import test from 'node:test';
import { libraryProviders, parseBooksFromHtml, searchProvider } from '../server.js';
import { bookIdentity, catalogueTitle } from '../public/book-identity.js';
import { entriesFrom, filterEntries, formatOf } from '../public/search-model.js';
import { classifyTitle, shelfLookupTitle } from '../public/shelf-model.js';
import { due, storedResult, storeResult } from '../public/shelf-availability.js';

const choice = { title: '인체 수리 매뉴얼', author: '메리 로치', isbn: '9791167743374' };
const junggu = libraryProviders.find(p => p.id === 'junggu');
const address = junggu.baseURL.replace('{searchTerm}', encodeURIComponent(choice.title));
// Reduced to the structural parts of the public Jung-gu search result.
const row = ({ title = choice.title, byline = '메리 로치<span>어크로스</span>2026-11-04',
  barcode = '4801167743375', audio = false } = {}) => `
  <li><p><span class="small ${audio ? 'audio' : 'ebook'}">${audio ? '오디오북' : '전자책'}</span>
  <span class="store">교보문고</span></p><ul>
    <li class="tit"><a href="/elibrary-front/content/contentView.ink"
      onclick="searchList.fnContentClick(this,'${audio ? '002' : '001'}','${barcode}','1903','2001423901','N','5')">${title}</a></li>
    <li class="writer">${byline}</li>
  </ul><p class="use"><span>[ 대출 : <strong>2/2</strong></span> 예약 : <strong>6</strong> ]</p>
  <input name="reveBtn" value="예약" type="button"></li>`;
const page = (...rows) => `<script>var data={totalCount:"${rows.length}"}</script>
  <ul class="book_resultList">${rows.join('')}</ul>`;
const parse = options => parseBooksFromHtml(page(row(options)), choice.title, address)[0];

test('a selected edition survives library parsing, ebook and reservation filters, and shelf checks', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(page(row())));
  for (const provider of [junggu, libraryProviders.find(p => p.id === 'dongdaemun')]) {
    const source = await searchProvider(provider, choice.title);
    assert.equal(source.ok, true);
    assert.equal(source.partialResults, false);
    const [book] = source.books;
    assert.equal(book.author, choice.author);
    assert.equal(book.publisher, '어크로스');
    assert.equal(book.publicationDate, '2026-11-04');
    assert.equal(new URL(book.detailURL).searchParams.get('brcd'), '4801167743375');
    assert.equal(book.isbn, undefined);
    assert.deepEqual([book.availableCount, book.holdingsCount, book.reservationCount], [0, 2, 6]);
    const filters = { provider: provider.id, format: 'ebook', status: 'reserve' };
    assert.equal(filterEntries(entriesFrom([source], choice), filters).length, 1);
    assert.equal(classifyTitle(choice, [source]).category, 'reserve');
    assert.equal(classifyTitle(choice.title, [source]).category, 'reserve');
  }
});

test('catalogue bylines retain markup around authors and do not substitute a publisher for a missing name', () => {
  const marked = parse({ byline: '  <em>메리</em> 로치  <span>어크로스</span> 2026-11-04 ' });
  assert.equal(marked.author, choice.author);
  assert.equal(parse({ byline: '메리 로치<span>어크로스</span>' }).author, choice.author);
  assert.equal(parse({ byline: '메리 로치' }).author, choice.author);
  assert.equal(bookIdentity(choice, parse({ byline: '<span>메리 로치</span>2026-11-04' })), 'unknown');
  assert.equal(bookIdentity(choice, parse({ byline: '메리 로치아<span>어크로스</span>2026-11-04' })), 'different');
  assert.equal(bookIdentity(choice, parse({ title: '인체 수리 매뉴얼 2' })), 'different');
  assert.equal(bookIdentity(choice, parse({ title: '인체 수리 매뉴얼 해설' })), 'different');
});

test('an audiobook recovered with the ebook does not create an extra shelf loan', () => {
  const books = parseBooksFromHtml(page(row(), row({ audio: true, barcode: '450D000230452' })), choice.title, address);
  const provider = { providerId: 'dobong-owned', ok: true, searchable: true, books };
  const entries = entriesFrom([provider], choice);
  assert.deepEqual(entries.map(formatOf).sort(), ['audio', 'ebook']);
  const audio = entries.find(e => formatOf(e) === 'audio').book;
  assert.equal(classifyTitle(choice, [{ ...provider, books: [audio] }]).matched, false);
});

test('separate YES24 and Gangnam bylines keep the author and exclude title category badges', () => {
  const yes = '<div class="ebook-list"><div class="bx"><p class="tit"><strong>[소설]</strong>' +
    '<a href="/ebook/detail?goods_id=1">불편한 편의점</a></p><p class="writer">김호연 저</p>대출 가능 1권</div></div>';
  const gangnam = '<div class="book_list_body"><div class="book"><div class="book_title"><a href="book_detail.asp?book_num=1">눈</a></div>' +
    '<div class="writer">오르한 파묵/번역가 역</div>소장 2권 대출 가능 1권</div></div>';
  const [a] = parseBooksFromHtml(yes, '불편한 편의점', address);
  const [b] = parseBooksFromHtml(gangnam, '눈', address);
  assert.deepEqual([a.title, a.author], ['불편한 편의점', '김호연 저']);
  assert.deepEqual([b.title, b.author], ['눈', '오르한 파묵/번역가 역']);
});

test('author comparisons handle catalogue punctuation, coauthors and translator roles without a name prefix match', () => {
  const check = (author, credit) => bookIdentity({ title: '도서', author }, { title: '도서', author: credit });
  assert.equal(check('김호연', '<김호연> 저'), 'match');
  assert.equal(check('김호연', '<김호연수> 저'), 'different');
  assert.equal(check('룰루 밀러', '룰루 밀러 저정지인 역'), 'match');
  assert.equal(check('정지인', '룰루 밀러 저정지인 역'), 'different');
  assert.equal(check('모건 하우절', '모건 하우절 저이지연 역 저'), 'match');
  for (const credit of ['<리처드 도킨스> 저/<홍영남>,<이상임> 공역',
    '리처드 도킨스 (지은이) , 홍영남 , 이상임 (옮긴이)', '리처드 도킨스 지음, 홍영남, 이상임 [공]옮김']) {
    assert.equal(check('리처드 도킨스', credit), 'match');
    assert.equal(check('홍영남', credit), 'different');
    assert.equal(check('이상임', credit), 'different');
  }
  const both = '기시미 이치로, 고가 후미타케';
  const credit = '<고가 후미타케>,<기시미 이치로> 공저/<전경아> 역/<김정운> 감수';
  assert.equal(check(both, credit), 'match');
  assert.equal(check('김정운', credit), 'different');
  assert.equal(check(both, '기시미 이치로외 1명'), 'unknown');
  assert.equal(check(both, '기시미 이치로'), 'unknown');
});

test('only a selected work drops recognized edition labels in catalogue requests and comparisons', () => {
  const author = '제임스 클리어';
  const title = '아주 작은 습관의 힘';
  const edition = { title: title + '(50만 부 기념 스페셜 에디션)', author };
  assert.equal(shelfLookupTitle(edition), title);
  assert.equal(shelfLookupTitle(edition.title), edition.title);
  assert.equal(bookIdentity(edition, { title, author: '<제임스 클리어> 저/<이한이> 역' }), 'match');
  assert.equal(bookIdentity(edition, { title, author: '라이프랩' }), 'different');
  assert.equal(bookIdentity({ title, author }, { title: title + ' (40주년 기념판)', author }), 'match');
  assert.equal(catalogueTitle('돈의 심리학(50만 부 기념 뉴 에디션)'), '돈의 심리학');
  assert.equal(catalogueTitle('미움받을 용기 2(200만 부 기념 스페셜 에디션)'), '미움받을 용기 2');
  for (const suffix of [' 2', ' 2(개정판)', '(특별 합본판)', '(공식 워크북)', ' 평생 일력', ' 해설']) {
    assert.equal(bookIdentity(edition, { title: title + suffix, author }), 'different');
  }
});

test('the shelf rechecks a recent miss made with old author metadata and retains fresh results', t => {
  let saved = JSON.stringify({ category: 'unavailable', searchedAt: new Date().toISOString() });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => saved, setItem: (_, value) => { saved = value; }
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });
  assert.ok(due(storedResult('test', choice)));
  const source = { providerId: 'junggu', ok: true, searchable: true, books: [parse()] };
  const fresh = { ...classifyTitle(choice, [source]), searchedAt: new Date().toISOString() };
  storeResult('test', choice, fresh);
  const restored = storedResult('test', choice);
  assert.equal(restored.category, 'reserve');
  assert.equal(due(restored), false);
});
