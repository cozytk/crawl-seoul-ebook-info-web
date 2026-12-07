import { bookIdentity, normalizeBookSelection, matchesBookTitle, titleKey } from './book-identity.js';
export { matchesBookTitle, titleKey } from './book-identity.js';

// Shared, DOM-free search presentation rules. Every source record remains inspectable.
export function formatOf(entry) {
  if (entry.provider.isPhysicalProvider || entry.book.localLibraryAccess) return 'physical';
  return entry.book.contentKind === 'audiobook' ? 'audio' : 'ebook';
}

export function isStrong(entry) {
  return ['exact', 'starts_with', 'contains'].includes(entry.book.titleMatch?.level);
}

export function entriesFrom(providers, selection = null) {
  return providers.flatMap(provider => (provider.books || []).map((book, index) => ({
    provider, book, key: `${provider.providerId}:${book.detailURL || book.title}:${index}`
  })).filter(entry => !selection || bookIdentity(selection, entry.book) === 'match'));
}

export function filterEntries(entries, filters, ignore = '') {
  return entries.filter(entry =>
    (ignore === 'format' || filters.format === 'all' || formatOf(entry) === filters.format) &&
    (ignore === 'status' || filters.status === 'all' || (entry.book.decision?.state || 'unknown') === filters.status) &&
    (ignore === 'provider' || filters.provider === 'all' || entry.provider.providerId === filters.provider)
  );
}

export function isSam(entry) {
  return entry.provider.providerId === 'kyobo-sam';
}

export function compareEntries(a, b) {
  const stateRank = entry => ({ borrow_now: 0, reserve: 1, unknown: 2, unavailable: 3 })[entry.book.decision?.state] ?? 2;
  const rank = entry => entry.provider.isExternalProvider ? 0 : formatOf(entry) === 'physical' ? 3 : entry.book.decision?.reason === 'library_subscription_provider_listed' ? 2 : 1;
  return Number(isSam(a)) - Number(isSam(b)) || stateRank(a) - stateRank(b) ||
    Number(b.provider.providerId === 'millie') - Number(a.provider.providerId === 'millie') || rank(a) - rank(b) ||
    Number(formatOf(a) === 'audio') - Number(formatOf(b) === 'audio') ||
    Number(Boolean(b.book.isPreferredDaejo)) - Number(Boolean(a.book.isPreferredDaejo)) ||
    Number(Boolean(a.book.isLargePrint)) - Number(Boolean(b.book.isLargePrint)) ||
    (b.book.availableCount || 0) - (a.book.availableCount || 0) ||
    a.provider.providerName.localeCompare(b.provider.providerName, 'ko');
}

export function groupEntries(entries, sort = 'relevance', query = '', selection = null) {
  const groups = new Map();
  for (const entry of entries) {
    const title = selection?.title || entry.book.title;
    const key = titleKey(title);
    if (!groups.has(key)) groups.set(key, { key, title, entries: [] });
    groups.get(key).entries.push(entry);
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.entries.sort(compareEntries);
    group.score = Math.max(...group.entries.map(e => e.book.titleMatchScore || 0));
    group.strong = group.entries.some(isStrong);
    group.available = group.entries.some(e => e.book.decision?.state === 'borrow_now');
  }
  return result.sort((a, b) =>
    (sort === 'available' ? Number(b.available) - Number(a.available) : 0) ||
    (query ? Number(b.key === titleKey(query)) - Number(a.key === titleKey(query)) : 0) ||
    b.score - a.score || Number(b.available) - Number(a.available) ||
    b.entries.length - a.entries.length || a.title.localeCompare(b.title, 'ko')
  );
}

export function bestEntry(entries, query, selection = null) {
  const candidates = entries.filter(e => !isSam(e) && (selection || isStrong(e)) && ['borrow_now', 'reserve'].includes(e.book.decision?.state));
  if (selection) return candidates.sort(compareEntries)[0] || null;
  const matchingTitles = candidates.filter(entry => matchesBookTitle(query, entry.book.title));
  if (matchingTitles.length) return matchingTitles.sort(compareEntries)[0];
  return candidates.sort((a, b) => (b.book.titleMatchScore || 0) - (a.book.titleMatchScore || 0) || compareEntries(a, b))[0] || null;
}

export function previewEntries(entries, limit = 3) {
  const selected = [];
  const locations = new Set();
  for (const entry of entries) {
    const location = entry.book.localLibraryName || entry.provider.providerId;
    if (!locations.has(location)) {
      selected.push(entry);
      locations.add(location);
      if (selected.length === limit) break;
    }
  }
  for (const entry of entries) {
    if (selected.length === limit) break;
    if (!selected.includes(entry)) selected.push(entry);
  }
  return [...selected, ...entries.filter(entry => !selected.includes(entry))];
}

export function sourceStatusLabel(result) {
  if (result.refreshFailed) return '갱신 실패 · 이전 결과';
  if (!result.ok || !result.searchable) {
    if (result.failureKind === 'timeout') return '응답 시간 초과';
    if (result.catalogueNotice || result.failureKind === 'catalogue_notice') return '도서관 오류 안내';
    if (result.failureKind === 'invalid_response') return '검색 응답 형식 오류';
    if (result.statusCode >= 400) return '응답 오류 (HTTP ' + result.statusCode + ')';
    return result.lastKnown ? '현재 확인 불가' : '연결 오류';
  }
  if (result.partialResults) return result.partialReason === 'page_limit' ? '일부 확인 · 페이지 한도' : '일부 확인';
  return result.books?.length ? result.books.length + '개 이용 정보' : '결과 없음';
}

export function sourceIssues(providers) {
  return providers.filter(p => !p.ok || !p.searchable || p.partialResults || p.refreshFailed);
}

export function incompleteProviderIds(config, results, filters = { format: 'all', provider: 'all' }) {
  return config.filter(provider =>
    (filters.provider === 'all' || filters.provider === provider.id) &&
    (filters.format === 'all' || (filters.format === 'physical' ? provider.physicalProvider : !provider.physicalProvider))
  ).filter(provider => {
    const result = results.find(item => item.providerId === provider.id);
    return !result || sourceIssues([result]).length;
  }).map(provider => provider.id);
}

export function readSearchView(value) {
  const params = new URL(value).searchParams;
  const allowed = (key, values, fallback) => values.includes(params.get(key)) ? params.get(key) : fallback;
  const provider = params.get('provider') || 'all';
  const query = (params.get('q') || '').trim();
  const selection = normalizeBookSelection({ title: query, author: params.get('author'), isbn: params.get('isbn') });
  return {
    query, ...(selection && { selection }),
    filters: {
      format: allowed('format', ['all', 'ebook', 'audio', 'physical'], 'all'),
      status: allowed('status', ['all', 'borrow_now', 'reserve', 'unknown', 'unavailable'], 'all'),
      provider: /^[a-z0-9-]{1,64}$/.test(provider) ? provider : 'all'
    },
    sort: allowed('sort', ['relevance', 'available'], 'relevance')
  };
}

export function searchViewURL(value, { query, filters, sort, selection }) {
  const url = new URL(value);
  const values = { q: query, author: selection?.author, isbn: selection?.isbn, format: filters.format, status: filters.status, provider: filters.provider, sort };
  const defaults = { format: 'all', status: 'all', provider: 'all', sort: 'relevance' };
  for (const [key, item] of Object.entries(values)) {
    if (!query || !item || item === defaults[key]) url.searchParams.delete(key);
    else url.searchParams.set(key, item);
  }
  return url.href;
}

export function stateLabel(entry) {
  const state = entry.book.decision?.state;
  if (state === 'borrow_now') {
    if (isSam(entry)) return '유료 이용권 필요';
    return entry.provider.isExternalProvider || entry.book.decision?.reason === 'library_subscription_provider_listed'
      ? (formatOf(entry) === 'audio' ? '바로 듣기 가능' : '바로 읽기 가능') : '대출 가능';
  }
  if (state === 'reserve') return '예약 가능';
  if (state === 'unavailable') return '현재 이용 불가';
  return '상태 확인 필요';
}
