import { classifyTitle, shelfBookKey, shelfBook, readingStatus, READING_STATES } from './shelf-model.js';
import { resolveJournalBook } from './journal-model.js';
import { CATALOG_VERSION } from './search-cache.js';

export const MAX_REQUESTS = 2;
export const SHORT_INTERVAL = 30 * 60_000;
export const LONG_INTERVAL = 6 * 60 * 60_000;
export const groups = {
  current:['borrowed','reading'], wanted:['planned','reserved'], all:Object.keys(READING_STATES)
};

// Project only a unique shelf match onto the local display. Never add journal
// books to the shelf, its replica, availability requests, or watch registrations.
export function projectedStates(titles, books) {
  const states = new Map();
  for (const value of titles) {
    const { title, author='', isbn='' } = shelfBook(value);
    const match = resolveJournalBook(books,{ title,author,edition:isbn,source:'shelf' });
    if (match.id && Object.hasOwn(READING_STATES,match.status)) states.set(shelfBookKey(value),match.status);
  }
  return states;
}
export function displayState(book,states,planned) {
  const status = readingStatus(book);
  if (status !== 'planned' || planned.has(shelfBookKey(book))) return status;
  return states.get(shelfBookKey(book)) || status;
}
export function immediate(result) {
  return result?.category === 'now' && !result.entry?.provider?.isExternalProvider;
}
export function due(result, now = Date.now()) {
  if (result?.retryAt > now) return false;
  if (result?.refreshFailed || result?.incomplete) return true;
  const age = now-Date.parse(result?.searchedAt);
  return !(age >= 0 && age < (immediate(result) ? LONG_INTERVAL : SHORT_INTERVAL));
}
export function failed(previous, reason, now = Date.now(), retryAfter = 0) {
  const failures = Math.min(6,(previous?.failures || 0)+1);
  const delay = Math.max(retryAfter,Math.min(SHORT_INTERVAL,60_000 * 2**(failures-1)));
  return { ...(previous || {category:'check',incomplete:true}),refreshFailed:reason,origin:'saved',
    failures,retryAt:now+delay };
}

const validTime = value=>Number.isFinite(Date.parse(value));
export function observation(book,data,previous,now = Date.now()) {
  const list = data.libraryResults;
  if (!Array.isArray(list) || !list.some(p=>p.ok && p.searchable)) return failed(previous,'failed',now);
  const next = classifyTitle(book,list);
  const unique = new Set(list.map(p=>p.providerId));
  // A response timestamp is not an observation time on a provider cache hit.
  const fresh = list.filter(p=>!data.cacheHit && !p.cacheHit);
  const checked = (fresh.length ? fresh : list).map(p=>p.checkedAt).filter(validTime).sort().at(-1);
  const searchedAt = checked || (fresh.length && validTime(data.searchedAt) ? data.searchedAt : null);
  if (next.incomplete || (data.totalProviders && data.totalProviders !== unique.size) || unique.size !== list.length) {
    if (previous?.searchedAt) return failed(previous,'partial',now);
    // Useful partial routes are provisional, never counted as a full check.
    return failed({ ...next,incomplete:true,attemptedAt:searchedAt,failures:previous?.failures },'partial',now);
  }
  if (!searchedAt) return failed(previous,'failed',now);
  if (previous?.searchedAt && Date.parse(previous.searchedAt) >= Date.parse(searchedAt)) {
    return { ...previous,origin:'cache',retryAt:now+60_000 };
  }
  const origin = !fresh.length ? 'cache' : fresh.length<list.length ? 'mixed' : 'live';
  return { ...next,searchedAt,origin,...(origin==='cache' && {retryAt:now+60_000}) };
}

// Store only the winning route(s), not the full provider catalogue. This cache
// is local, partitioned by shelf, and independent of the search history limit.
function compact(entry) {
  if (!entry) return;
  const { providerName,providerId,searchURL,isExternalProvider } = entry.provider;
  const { title,author,isbn,localLibraryName,subscriptionPlanLabels,coverImageURL,detailURL } = entry.book;
  return { provider:{providerName,providerId,searchURL,isExternalProvider},
    book:{title,author,isbn,localLibraryName,subscriptionPlanLabels,coverImageURL,detailURL},route:entry.route };
}
const storageKey = (scope,book) => 'bookway:availability:v1:'+JSON.stringify([scope,shelfBookKey(book)]);
export function storeResult(scope,book,result) {
  try {
    const key = storageKey(scope,book);
    const existing = JSON.parse(localStorage.getItem(key));
    if (existing?.searchedAt && (!result.searchedAt || existing.searchedAt > result.searchedAt)) return;
    localStorage.setItem(key,JSON.stringify({ ...result,catalogVersion:CATALOG_VERSION,
      entry:compact(result.entry),paid:compact(result.paid),origin:'saved' }));
  } catch { /* Storage disabled or full. Retain this tab's result. */ }
}
export function storedResult(scope,book) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(scope,book)));
    if (saved && ['now','mutual','reserve','unavailable','check','sam'].includes(saved.category) &&
        (!saved.searchedAt || validTime(saved.searchedAt))) {
      // Keep the previous route offline, but recheck matches made with old metadata.
      if (saved.catalogVersion !== CATALOG_VERSION && (shelfBook(book).author || saved.entry?.book?.author)) {
        return { ...saved, incomplete:true };
      }
      return saved;
    }
  } catch { /* Try the existing search cache. */ }
}
