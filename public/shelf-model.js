import { compareEntries, entriesFrom, formatOf, isSam, matchesBookTitle, sourceIssues, titleKey } from './search-model.js';
import { authorKey, bookIdentity, normalizeBookSelection } from './book-identity.js';

export const SHELF_KEY = 'seoul-library:shelf';
export const READING_STATES = Object.freeze({
  planned: '읽을 예정',
  reserved: '예약 중',
  borrowed: '대출 중',
  reading: '읽는 중',
  read: '읽음',
  stopped: '중단'
});
export const SHELF_CHECK_INTERVAL = 24 * 60 * 60 * 1000;
export const initialTitles = [
  '사회를 사고하는 법', '테오', '인체 수리 매뉴얼', '늙음의 레슨', '아마추어의 반란',
  '오직 행동만이 삶을 바꾼다', '경계로 지은 집', '시추에이티드', '과학적으로 옳다는 착각', '사랑에 빠진 철학자들'
];

export const shelfBook = value => typeof value === 'string' ? { title: value } : value;
export function readingStatus(book) {
  const status = shelfBook(book)?.readingStatus;
  return Object.hasOwn(READING_STATES, status) ? status : 'planned';
}

export function updateReadingStatus(book, status) {
  const { readingStatus: _, ...edition } = shelfBook(book);
  if (Object.hasOwn(READING_STATES, status) && status !== 'planned') return { ...edition, readingStatus: status };
  return edition.author ? edition : edition.title;
}

export function isReadingActive(book) {
  return !['borrowed', 'read', 'stopped'].includes(readingStatus(book));
}

export function needsDailyCheck(result) {
  return !['now', 'mutual'].includes(result?.category);
}

export const shelfBookKey = value => {
  const { title, author } = shelfBook(value);
  return author ? `${titleKey(title)}:${authorKey(author)}` : titleKey(title);
};

function plainShelfTitle(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value.trim())) return '';
  const title = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  return title.length <= 80 && /[\p{L}\p{N}]/u.test(title) ? title : '';
}

export function registerTitles(current, lines) {
  const titles = [...current];
  const seen = new Set(titles.map(shelfBookKey));
  let added = 0;
  let updated = 0;
  let duplicates = 0;
  const invalid = [];
  for (const line of lines) {
    if (typeof line !== 'string' && line?.author) {
      const book = normalizeBookSelection(line);
      if (!book) continue;
      const key = shelfBookKey(book);
      if (seen.has(key)) { duplicates += 1; continue; }
      const index = titles.findIndex(item => !shelfBook(item).author && titleKey(shelfBook(item).title) === titleKey(book.title));
      if (index >= 0) {
        seen.delete(shelfBookKey(titles[index]));
        const status = readingStatus(line) === 'planned' ? readingStatus(titles[index]) : readingStatus(line);
        titles[index] = updateReadingStatus(book, status);
        updated += 1;
      } else {
        titles.push(updateReadingStatus(book, readingStatus(line)));
        added += 1;
      }
      seen.add(key);
      continue;
    }
    const value = shelfBook(line)?.title;
    if (typeof value !== 'string' || !value.trim()) continue;
    const title = plainShelfTitle(value);
    if (!title) {
      invalid.push(value.normalize('NFC').trim().replace(/\s+/g, ' '));
      continue;
    }
    const key = titleKey(title);
    if (seen.has(key) || titles.some(item => titleKey(shelfBook(item).title) === key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    titles.push(updateReadingStatus(title, readingStatus(line)));
    added += 1;
  }
  return { titles, added, updated, duplicates, invalid };
}

export function loadShelf() {
  try {
    const saved = localStorage.getItem(SHELF_KEY);
    if (saved !== null) {
      const titles = JSON.parse(saved);
      if (Array.isArray(titles)) return registerTitles([], titles).titles;
    }
  } catch { /* The list can still be used in the current tab. */ }
  return [...initialTitles];
}

export function saveShelf(titles) {
  try {
    localStorage.setItem(SHELF_KEY, JSON.stringify(titles));
    return true;
  } catch {
    return false;
  }
}

function routeFor(entry) {
  const { book } = entry;
  const physical = formatOf(entry) === 'physical';
  if (physical && book.isMutualLoanAvailable === true) return 'mutual';
  if (book.decision?.state === 'borrow_now') return physical ? 'visit' : 'read';
  if (book.decision?.state === 'reserve') {
    if (['reservation_action_available', 'eunpyeong_public_reservable'].includes(book.decision.reason) ||
        /(?:^|[\s/])(?:도서)?예약\s*가능/.test(book.rawStatusText || '')) return 'reserve';
    return 'check';
  }
  return book.decision?.state === 'unavailable' ? 'unavailable' : 'check';
}

export function classifyTitle(value, providers) {
  const selected = shelfBook(value);
  const available = entriesFrom(providers.filter(provider => provider.ok && provider.searchable))
    .filter(entry => formatOf(entry) !== 'audio');
  const matching = available.filter(entry => selected.author
    ? bookIdentity(selected, entry.book) === 'match' : matchesBookTitle(selected.title, entry.book.title))
    .map(entry => ({ ...entry, route: routeFor(entry) }));
  const entries = matching.filter(entry => !isSam(entry));
  const sam = matching.filter(entry => isSam(entry) && entry.route === 'read').sort(compareEntries)[0];
  const paid = sam && { ...sam, route: 'sam' };
  const first = (route) => entries.filter(entry => entry.route === route).sort(compareEntries)[0];
  const choices = [['read', 'now'], ['mutual', 'mutual'], ['visit', 'now'], ['reserve', 'reserve']];
  const incomplete = !providers.length || sourceIssues(providers).length > 0;
  const result = { ...(paid && { paid }), ...(incomplete && { incomplete }) };
  for (const [route, category] of choices) {
    const entry = first(route);
    if (entry) return { ...result, category, entry, incomplete };
  }
  const identityUnverified = Boolean(selected.author && available.some(entry => bookIdentity(selected, entry.book) === 'unknown'));
  if (incomplete || first('check') || identityUnverified) return { ...result, category: 'check', incomplete, identityUnverified, matched: entries.length > 0 };
  if (paid) return { ...result, category: 'sam' };
  return { category: 'unavailable', matched: entries.length > 0 };
}
