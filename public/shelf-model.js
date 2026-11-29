import { compareEntries, entriesFrom, formatOf, sourceIssues, titleKey } from './search-model.js';

export const SHELF_KEY = 'seoul-library:shelf';
export const initialTitles = [
  '사회를 사고하는 법', '테오', '인체 수리 매뉴얼', '늙음의 레슨', '아마추어의 반란',
  '오직 행동만이 삶을 바꾼다', '경계로 지은 집', '시추에이티드', '과학적으로 옳다는 착각', '사랑에 빠진 철학자들'
];

export function registerTitles(current, lines) {
  const titles = [...current];
  const seen = new Set(titles.map(titleKey));
  let added = 0;
  let duplicates = 0;
  const invalid = [];
  for (const line of lines) {
    const title = line.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!title) continue;
    if (title.length > 80 || !/[\p{L}\p{N}]/u.test(title) || /[\u0000-\u001f\u007f]/.test(line.trim())) {
      invalid.push(title);
      continue;
    }
    const key = titleKey(title);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    titles.push(title);
    added += 1;
  }
  return { titles, added, duplicates, invalid };
}

export function loadShelf() {
  try {
    const saved = localStorage.getItem(SHELF_KEY);
    if (saved !== null) {
      const titles = JSON.parse(saved);
      if (Array.isArray(titles)) return registerTitles([], titles.filter(title => typeof title === 'string')).titles;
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

function matchesTitle(title, candidate) {
  if (!candidate) return false;
  if (titleKey(title) === titleKey(candidate)) return true;
  // A main title can match a catalogue subtitle or ordinary edition label.
  // Volume numbers and other text are preserved by requiring equality.
  const edition = candidate.replace(/^\s*(?:\[전자책\]|\(큰글자도서\))\s*/i, '')
    .replace(/\s*[([](?:개정판|큰글자책|큰글자도서)[)\]]\s*/g, ' ');
  if (titleKey(title) === titleKey(edition)) return true;
  const [main, subtitle] = edition.split(/[:：=]/);
  return Boolean(subtitle && !/^\s*(?:제?\s*\d+(?:\s*[권편부]|\s*$)|[상중하](?:\s|$))/.test(subtitle) &&
    titleKey(title) === titleKey(main));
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

export function classifyTitle(title, providers) {
  const entries = entriesFrom(providers.filter(provider => provider.ok && provider.searchable))
    .filter(entry => formatOf(entry) !== 'audio' && matchesTitle(title, entry.book.title))
    .map(entry => ({ ...entry, route: routeFor(entry) }));
  const first = (route) => entries.filter(entry => entry.route === route).sort(compareEntries)[0];
  const choices = [['read', 'now'], ['mutual', 'mutual'], ['visit', 'now'], ['reserve', 'reserve']];
  const incomplete = !providers.length || sourceIssues(providers).length > 0;
  for (const [route, category] of choices) {
    const entry = first(route);
    if (entry) return { category, entry, incomplete };
  }
  if (incomplete || first('check')) return { category: 'check', incomplete, matched: entries.length > 0 };
  return { category: 'unavailable', matched: entries.length > 0 };
}
