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

// The two Eunpyeong sources share verified observations for ten minutes;
// the other provider caches use two minutes. Keep their original timestamps.
export function searchRefreshIds(cached, catalog, now = Date.now()) {
  const known = new Set(catalog.map(source => source.id));
  const received = new Set();
  const refresh = new Set(eunpyeongRetryIds(cached,now));
  for (const provider of cached.libraryResults) {
    const id = provider.providerId;
    received.add(id);
    const age = now - Date.parse(provider.attemptedAt || provider.checkedAt || cached.searchedAt);
    const ttl = EUNPYEONG_SOURCES.has(id) && provider.ok && !provider.refreshFailed ? 600000 : 120000;
    if (!(age >= 0 && age < ttl)) refresh.add(id);
  }
  for (const id of known) if (!received.has(id)) refresh.add(id);
  return [...refresh].filter(id => !known.size || known.has(id));
}

export function hasSearchResults(libraryResults) {
  return libraryResults.some(provider => provider.ok && provider.searchable);
}

export function eunpyeongRetryIds(cached, now = Date.now()) {
  return cached.libraryResults.filter(provider => {
    if (!EUNPYEONG_SOURCES.has(provider.providerId)) return false;
    if (provider.refreshFailed) return !(now - Date.parse(provider.attemptedAt) < EUNPYEONG_RETRY_INTERVAL_MS);
    if (provider.ok) return false;
    // Older browser entries lack retryability and may already contain this incident.
    if (provider.retryable === undefined) return TRANSIENT_STATUS_CODES.has(provider.statusCode ?? 0);
    if (provider.retryable && !provider.catalogueNotice && provider.error === '은평구 도서관이 일시적으로 검색에 응답하지 않았습니다.') return true;
    const lastAttempt = Date.parse(provider.checkedAt || cached.searchedAt);
    return provider.retryable && !(now - lastAttempt < EUNPYEONG_RETRY_INTERVAL_MS);
  }).map(provider => provider.providerId);
}

export async function recoverEunpyeongSearch(query, data, { signal, onRetry, providers } = {}) {
  // A second search can succeed while all reads in the initial request failed.
  // Only retry this specific catalogue notice, with a bound per user search.
  for (const delay of [800, 2200]) {
    const ids = data.libraryResults.filter(p => EUNPYEONG_SOURCES.has(p.providerId) &&
      (!providers || providers.includes(p.providerId)) && !p.ok && p.catalogueNotice)
      .map(p => p.providerId);
    if (!ids.length) break;
    signal?.throwIfAborted();
    onRetry?.(ids, data);
    await new Promise(resolve => setTimeout(resolve, delay));
    signal?.throwIfAborted();
    const params = new URLSearchParams({ q: query, providers: ids.join(',') });
    try {
      const timeout = AbortSignal.timeout(15_000);
      const response = await fetch('/api/search?' + params, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!response.ok) break;
      const update = await response.json();
      const byId = new Map(update.libraryResults.filter(p => ids.includes(p.providerId)).map(p => [p.providerId, p]));
      if (!byId.size) break;
      data = { ...data, searchedAt: update.searchedAt, libraryResults: data.libraryResults.map(p => byId.get(p.providerId) || p) };
    } catch {
      signal?.throwIfAborted();
      break;
    }
  }
  return data;
}

export async function readSearchCache(query, requireBookMetadata = false) {
  try {
    const db = await openCache();
    if (!db) return null;
    const request = db.transaction('results').objectStore('results').get(normalizeQuery(query));
    return await new Promise(resolve => {
      request.onsuccess = () => {
        const cached = request.result;
        // Refresh pre-Seodaemun snapshots when an installed app reopens.
        const current = cached?.catalogVersion === 2 || cached?.libraryResults?.some(provider => provider.providerId === 'seodaemun');
        resolve(current && (!requireBookMetadata || cached.hasBookMetadata) ? cached : null);
      };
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
      results.put({ key, catalogVersion: 2, libraryResults, searchedAt, hasBookMetadata: true });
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
