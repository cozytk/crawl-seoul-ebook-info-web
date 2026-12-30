import { compareEntries, entriesFrom, formatOf, isSam, matchesBookTitle, sourceIssues, titleKey } from './search-model.js';
import { bookIdentity, catalogueTitle } from './book-identity.js';

export * from './shelf-books.js';
export { loadShelf, saveShelf } from './shelf-local.js';
import { shelfBook } from './shelf-books.js';

export function shelfLookupTitle(value) {
  const { title, author } = shelfBook(value);
  return author ? catalogueTitle(title) : title;
}

export function routeFor(entry) {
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
