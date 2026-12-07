import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyTitle, initialTitles, isReadingActive, needsDailyCheck, readingStatus, registerTitles, shelfBookKey, updateReadingStatus } from '../public/shelf-model.js';

const provider = (books = [], options = {}) => ({
  providerId: 'source', providerName: '도서관', ok: true, searchable: true, books, ...options
});
const book = (state, changes = {}) => ({ title: '테오', decision: { state }, ...changes });

test('the ten starting titles can be supplemented without duplicates or invalid entries', () => {
  assert.equal(initialTitles.length, 10);
  const result = registerTitles(initialTitles, [' 테오 ', '늙음 의 레슨', '다른 책', '다른 책', '!!', '가'.repeat(81)]);
  assert.equal(result.added, 1);
  assert.equal(result.duplicates, 3);
  assert.equal(result.invalid.length, 2);
  assert.equal(result.titles.at(-1), '다른 책');
  assert.equal(initialTitles.length, 10);
});

test('immediate reading takes priority, followed by mutual loan, on-site loan and reservation', () => {
  const mutual = provider([book('borrow_now', { isMutualLoanAvailable: true })], { isPhysicalProvider: true });
  const visit = provider([book('borrow_now')], { isPhysicalProvider: true });
  const reserve = provider([book('reserve', { decision: { state: 'reserve', reason: 'reservation_action_available' } })]);
  const read = provider([book('borrow_now')], { isExternalProvider: true });
  assert.equal(classifyTitle('테오', [reserve]).category, 'reserve');
  assert.equal(classifyTitle('테오', [reserve, visit]).entry.route, 'visit');
  assert.equal(classifyTitle('테오', [reserve, mutual, visit]).category, 'mutual');
  assert.equal(classifyTitle('테오', [reserve, mutual, visit, read]).entry.route, 'read');
});

test('Millie is the first reading option and SAM is a separate paid alternative', () => {
  const subscription = provider([book('borrow_now')], { isExternalProvider: true });
  const millie = { ...subscription, providerId: 'millie', providerName: '밀리의서재' };
  const sam = { ...subscription, providerId: 'kyobo-sam', providerName: '교보문고 SAM' };
  const crema = { ...subscription, providerId: 'yes24-cremaclub', providerName: 'YES24 크레마클럽' };
  const reserve = provider([book('reserve', { decision: { state: 'reserve', reason: 'reservation_action_available' } })]);
  const result = classifyTitle('테오', [sam, crema, millie]);
  assert.equal(result.entry.provider.providerId, 'millie');
  assert.equal(result.paid.provider.providerId, 'kyobo-sam');
  assert.equal(classifyTitle('테오', [sam, reserve]).category, 'reserve');
  assert.equal(classifyTitle('테오', [sam]).category, 'sam');
});

test('a catalogue subtitle matches, but a sequel, commentary, or audiobook does not match the requested book', () => {
  const exact = book('borrow_now', { title: '테오 : 앨런 레비 장편소설' });
  const other = [
    book('borrow_now', { title: '테오 2' }),
    book('borrow_now', { title: '테오: 2권' }),
    book('borrow_now', { title: '테오 읽기' }),
    book('borrow_now', { contentKind: 'audiobook' })
  ];
  assert.equal(classifyTitle('테오', [provider(other)]).category, 'unavailable');
  assert.equal(classifyTitle('테오', [provider([...other, exact])]).category, 'now');
});

test('unknown state, partial search, or an inferred reservation queue cannot imply availability or absence', () => {
  assert.equal(classifyTitle('테오', [provider([])]).category, 'unavailable');
  assert.equal(classifyTitle('테오', [provider([book('unavailable')])]).matched, true);
  assert.equal(classifyTitle('테오', [provider([], { ok: false })]).category, 'check');
  assert.equal(classifyTitle('테오', [provider([], { partialResults: true })]).category, 'check');
  assert.equal(classifyTitle('테오', [provider([book('unknown')])]).category, 'check');
  assert.equal(classifyTitle('테오', [provider([book('reserve', { rawStatusText: '예약중 / 무인예약 가능' })])]).category, 'check');
  assert.equal(classifyTitle('테오', [provider([book('borrow_now')]), provider([], { ok: false })]).incomplete, true);
});


test('reading and reservation states survive loading and selecting an edition for an existing title', () => {
  const title = '테오';
  const reserved = updateReadingStatus(title, 'reserved');
  assert.equal(readingStatus(reserved), 'reserved');
  assert.equal(shelfBookKey(reserved), shelfBookKey(title));
  assert.deepEqual(registerTitles([], [reserved]).titles, [reserved]);
  assert.equal(registerTitles([reserved], [title]).duplicates, 1);
  const edition = { title, author: '앨런 레비', isbn: '9791175772892' };
  const { titles, updated } = registerTitles([reserved], [edition]);
  assert.equal(updated, 1);
  assert.deepEqual(titles, [{ ...edition, readingStatus: 'reserved' }]);
  assert.deepEqual(updateReadingStatus(titles[0], 'planned'), edition);
});

test('completed books can be archived while previously unavailable books remain eligible for daily checks', () => {
  assert.equal(isReadingActive(updateReadingStatus('테오', 'read')), false);
  assert.equal(isReadingActive(updateReadingStatus('테오', 'stopped')), false);
  const paused = updateReadingStatus('테오', 'paused');
  assert.equal(isReadingActive(paused), false);
  assert.deepEqual(registerTitles([], [paused]).titles, [paused]);
  assert.equal(isReadingActive(updateReadingStatus(paused, 'planned')), true);
  const borrowed = updateReadingStatus('테오', 'borrowed');
  assert.equal(isReadingActive(borrowed), false);
  assert.deepEqual(registerTitles([], [borrowed]).titles, [borrowed]);
  assert.equal(isReadingActive(updateReadingStatus('테오', 'reserved')), true);
  assert.equal(isReadingActive(updateReadingStatus('테오', 'reading')), true);
  for (const category of ['reserve', 'check', 'sam', 'unavailable']) assert.equal(needsDailyCheck({ category }), true);
  for (const category of ['now', 'mutual']) assert.equal(needsDailyCheck({ category }), false);
});
