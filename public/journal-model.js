import { normalizeIsbn } from './book-identity.js';

// The journal has its own file format. No entries or private books enter the shelf replica.
export const FORMAT = 'bookway.journal.v1';
export const MAX_BYTES = 12 * 1024 * 1024;
export const statuses = { unknown:'미지정', reading:'읽는 중', read:'완독', paused:'보류', stopped:'중단' };
export const sources = {
  local:'직접 입력', shelf:'내 책장', notion:'노션', millie:'밀리',
  legacy:'이전 앱 · 구버전', camera:'이전 앱 · 카메라'
};
export const emptyJournal = () => ({ format:FORMAT, books:[] });
const exactKeys = (item, fields) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).length === fields.length && fields.every(k => Object.hasOwn(item,k));
const text = (value, limit) => typeof value === 'string' && value.length <= limit && !value.includes('\0');
const isId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(id);
const validDate = date => typeof date === 'string' && (!date ||
  (/^[1-9]\d{3}-\d\d-\d\d$/.test(date) && !isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date));

export function checkDates({ status, start, end }) {
  if (!validDate(start) || !validDate(end)) throw Error('날짜를 확인해 주세요.');
  if (end && status !== 'read') throw Error('완독일을 쓰려면 완독을 선택해 주세요.');
  if (end && start && end < start) throw Error('완독일이 시작일보다 빨라요.');
}

const bookFields = ['id','title','author','edition','source','review','status','start','end','entries'];
const entryFields = ['id','source','quote','memo','kind','location','date'];
const invalid = () => { throw Error('책닿음 독서 기록 JSON 형식과 버전을 확인해 주세요.'); };
export function validate(file) {
  if (!exactKeys(file,['format','books']) || file.format !== FORMAT || !Array.isArray(file.books)) invalid();
  const seen = new Set();
  function unique(id) {
    if (!isId(id)) invalid();
    if (seen.has(id)) throw Error('파일 안에 중복된 식별자가 있어요.');
    seen.add(id);
  }
  for (const book of file.books) {
    if (!exactKeys(book,bookFields) || !text(book.title,300) || !book.title.trim() ||
        !text(book.author,300) || !text(book.edition,300) || typeof book.review !== 'boolean' ||
        !Object.hasOwn(statuses,book.status) || typeof book.status !== 'string' ||
        !Object.hasOwn(sources,book.source) || typeof book.source !== 'string' || !Array.isArray(book.entries)) invalid();
    unique(book.id);
    checkDates(book);
    for (const entry of book.entries) {
      if (!exactKeys(entry,entryFields) || !text(entry.quote,50000) || !text(entry.memo,50000) ||
          !(entry.quote.trim() || entry.memo.trim()) || !text(entry.location,500) ||
          !['page','position'].includes(entry.kind) || !validDate(entry.date) ||
          typeof entry.source !== 'string' || !Object.hasOwn(sources,entry.source)) invalid();
      unique(entry.id);
    }
  }
  if (new TextEncoder().encode(JSON.stringify(file)).length > MAX_BYTES) throw Error('기록 파일은 12MB까지 저장할 수 있어요.');
  return file;
}

const equalBook = (a,b) => a.entries.length === b.entries.length &&
  bookFields.every(key => key === 'entries' || a[key] === b[key]) &&
  a.entries.every((e,i) => entryFields.every(key => e[key] === b.entries[i][key]));
const norm = s => s.trim().normalize('NFC').toLowerCase();
export const entryCount = books => books.reduce((sum,b) => sum+b.entries.length,0);

// A backup is additive, never a replacement. Do not silently restore a locally
// deleted note from a repeated import, or guess identity from title/author.
export function previewImport(current, file) {
  validate(file);
  const known = new Map(current.books.map(b => [b.id,b]));
  const occupied = new Set(current.books.flatMap(b => [b.id,...b.entries.map(e => e.id)]));
  const titles = new Set(current.books.map(b => norm(b.title)));
  const added = [], skipped = [], conflicts = [];
  for (const book of file.books) {
    const previous = known.get(book.id);
    if (previous) {
      (equalBook(previous,book) ? skipped : conflicts).push(book);
    } else if (occupied.has(book.id) || book.entries.some(e => occupied.has(e.id))) {
      conflicts.push(book);
    } else {
      added.push(titles.has(norm(book.title)) ? { ...book, review:true } : book);
      titles.add(norm(book.title));
    }
  }
  const next = validate({ format:FORMAT, books:[...current.books,...added] });
  return { added, skipped, conflicts, next };
}

export function saveEntry(book, entry) {
  if (!entry.quote.trim() && !entry.memo.trim()) throw Error('구절이나 내 메모를 입력해 주세요.');
  if (book.entries.some(e => e.id !== entry.id && e.kind === entry.kind &&
      ['quote','memo','location'].every(key => norm(e[key]) === norm(entry[key])))) {
    throw Error('같은 위치에 같은 기록이 이미 있어요.');
  }
  const entries = book.entries.filter(e => e.id !== entry.id);
  return { ...book, entries:[entry,...entries] };
}

export const label = b => [b.title,b.author,b.edition].filter(Boolean).join(' · ');
// Only the location field of a Millie position may contain a machine locator.
// The persisted value still participates in backup, restore and deduplication.
export function isMillieLocator(entry) {
  return entry?.source === 'millie' && entry.kind === 'position' &&
    /^M\d+\[[^\]\r\n]+\.(?:x?html?|xml)[^\]\r\n]*\]!(?:\/\d+(?::\d+)?)+(?:,(?:\/\d+(?::\d+)?)+)*!?$/i.test(entry.location.trim());
}
export function visibleLocation(entry) {
  if (!entry.location || isMillieLocator(entry)) return '';
  return entry.kind === 'page' && /^\d+$/.test(entry.location) ? entry.location+'쪽' : entry.location;
}
export const matchesEntry = (e,query) => [e.quote,e.memo,visibleLocation(e)].some(s => norm(s).includes(norm(query)));

// Journal detail already has a stable ID and bypasses this resolver entirely.
// Catalogue and shelf links may reuse a unique exact edition. A title alone
// cannot identify an imported book or a different author's edition.
export function resolveJournalBook(books, candidate) {
  const isbn = normalizeIsbn(candidate.edition);
  const related = books.filter(b => norm(b.title) === norm(candidate.title));
  const matches = related.filter(b => {
    if (norm(b.author) !== norm(candidate.author)) return false;
    if (isbn) return normalizeIsbn(b.edition) === isbn;
    if (b.edition || candidate.edition) return false;
    return candidate.source === 'shelf' ? b.source === 'shelf' :
      b.source === 'local' && b.id.startsWith('catalog_') && Boolean(b.author);
  });
  if (matches.length === 1) return matches[0];
  // No reliable match. Keep a separate record, without modifying prior books.
  return { ...candidate, review:candidate.review || related.length > 0 };
}
export function matchingBooks(books,query,filter) {
  return books.filter(b => (!filter || (filter === 'review' ? b.review : b.status === filter)) &&
    (norm(label(b)).includes(norm(query)) || b.entries.some(e => matchesEntry(e,query))));
}
