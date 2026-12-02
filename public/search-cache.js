const RESULT_LIMIT = 100;
const EUNPYEONG_RETRY_INTERVAL_MS = 120000;
const EUNPYEONG_SOURCES = new Set(['eunpyeong-ebook', 'eunpyeong-public']);
const TRANSIENT_STATUS_CODES = new Set([0, 408, 425, 429, 500, 502, 503, 504]);
const normalizeQuery = query => query.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
const checkedAtFormat = new Intl.DateTimeFormat('ko-KR', {
  year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
});
let database;

function openCache() {
  database ??= new Promise(resolve => {
    const request = indexedDB.open('seoul-library:search-results', 1);
    request.onupgradeneeded = () => {
      const results = request.result.createObjectStore('results', { keyPath: 'key' });
      results.createIndex('searchedAt', 'searchedAt');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  }).catch(() => null);
  return database;
}

export function hasSearchResults(libraryResults) {
  return libraryResults.some(provider => provider.ok && provider.searchable);
}

export function eunpyeongRetryIds(cached, now = Date.now()) {
  return cached.libraryResults.filter(provider => {
    if (!EUNPYEONG_SOURCES.has(provider.providerId) || provider.ok) return false;
    // Older browser entries lack retryability and may already contain this incident.
    if (provider.retryable === undefined) return TRANSIENT_STATUS_CODES.has(provider.statusCode ?? 0);
    const lastAttempt = Date.parse(provider.checkedAt || cached.searchedAt);
    return provider.retryable && !(now - lastAttempt < EUNPYEONG_RETRY_INTERVAL_MS);
  }).map(provider => provider.providerId);
}

export async function readSearchCache(query, requireBookMetadata = false) {
  try {
    const db = await openCache();
    if (!db) return null;
    const request = db.transaction('results').objectStore('results').get(normalizeQuery(query));
    return await new Promise(resolve => {
      request.onsuccess = () => resolve((!requireBookMetadata || request.result?.hasBookMetadata) ? request.result || null : null);
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function writeSearchCache(query, { libraryResults, searchedAt }) {
  if (!searchedAt || !hasSearchResults(libraryResults)) return;
  try {
    const db = await openCache();
    if (!db) return;
    const key = normalizeQuery(query);
    const transaction = db.transaction('results', 'readwrite');
    const results = transaction.objectStore('results');
    const previous = results.get(key);
    previous.onsuccess = () => {
      if (previous.result?.searchedAt > searchedAt) return;
      results.put({ key, libraryResults, searchedAt, hasBookMetadata: true });
      let retained = 0;
      const request = results.index('searchedAt').openCursor(null, 'prev');
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (++retained > RESULT_LIMIT) cursor.delete();
        cursor.continue();
      };
    };
    await new Promise(resolve => {
      transaction.oncomplete = resolve;
      transaction.onabort = resolve;
    });
  } catch { /* Search and registration still work with storage disabled. */ }
}

export function formatCheckedAt(value) {
  return checkedAtFormat.format(new Date(value));
}
