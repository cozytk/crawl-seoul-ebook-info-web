import { authorKey, normalizeBookSelection, titleKey } from './book-identity.js';

export const HISTORY_LIMIT = 50;
export const SYNC_CODE_PATTERN = /^sls1-[A-Za-z0-9_-]{32}$/;
export const emptyHistory = () => ({ clearedAt: 0, entries: [] });

function normalizeItem(book) {
  if (typeof book !== 'string') return normalizeBookSelection(book);
  const title = book.trim();
  return title.length <= 80 && /[\p{L}\p{N}]/u.test(title) && !/[\u0000-\u001f\u007f]/.test(title) ? title : null;
}

function itemKey(book) {
  return typeof book === 'string' ? titleKey(book) : titleKey(book.title) + ':' + authorKey(book.author);
}

export function mergeHistory(...sources) {
  const validTime = value => Number.isSafeInteger(value) && value >= 0;
  const clearedAt = Math.max(0, ...sources.map(state => validTime(state?.clearedAt) ? state.clearedAt : 0));
  const entries = new Map();
  for (const state of sources) {
    if (!Array.isArray(state?.entries)) continue;
    for (const entry of state.entries.slice(0, HISTORY_LIMIT)) {
      if (!validTime(entry?.at) || entry.at <= clearedAt) continue;
      const book = normalizeItem(entry.book);
      if (!book) continue;
      const key = itemKey(book);
      const previous = entries.get(key);
      if (!previous || entry.at > previous.at || (entry.at === previous.at && JSON.stringify(book) > JSON.stringify(previous.book))) {
        entries.set(key, { book, at: entry.at });
      }
    }
  }
  return {
    clearedAt,
    entries: [...entries].sort(([aKey, a], [bKey, b]) =>
      b.at - a.at || (aKey < bKey ? -1 : Number(aKey > bKey))
    ).slice(0, HISTORY_LIMIT).map(([, entry]) => entry)
  };
}
