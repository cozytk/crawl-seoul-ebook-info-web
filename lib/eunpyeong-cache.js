const RECENT_MS = 10 * 60_000;
const HISTORY_SECONDS = 24 * 60 * 60;

// Both catalogues sometimes serve the same error page for an entire search.
// Keep complete observations across function instances, including verified zeroes.
export function withEunpyeongCache(live, cache, now = Date.now) {
  return async function get(provider, query, options = {}) {
    if (provider.id !== 'eunpyeong-public' && provider.id !== 'eunpyeong-ebook') {
      return live(provider, query, options);
    }
    const key = provider.id + ':' + query.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
    const read = async () => {
      try { return await cache.get(key); } catch { return null; }
    };
    const recent = record => record && now() - Date.parse(record.checkedAt) < RECENT_MS;
    if (!options.fresh) {
      const record = await read();
      options.signal?.throwIfAborted();
      if (recent(record)) return { ...record, cacheHit: true };
    }
    const result = await live(provider, query, options);
    options.signal?.throwIfAborted();
    if (result.ok && result.searchable && !result.partialResults) {
      if (!result.cacheHit) {
        try { await cache.set(key, result, { ttl: HISTORY_SECONDS, name: provider.id }); } catch { /* The catalogue response is still usable. */ }
      }
      return result;
    }
    if (!result.retryable) return result;
    // Another lookup may have succeeded while this one was in flight.
    const record = await read();
    if (recent(record)) return { ...record, cacheHit: true, refreshFailed: true, attemptedAt: result.checkedAt };
    if (record && now() - Date.parse(record.checkedAt) < HISTORY_SECONDS * 1000) {
      return { ...result, lastKnown: { checkedAt: record.checkedAt, count: record.checkedResults } };
    }
    return result;
  };
}
