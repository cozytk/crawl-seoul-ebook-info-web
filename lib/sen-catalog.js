import { catalogueDataError } from './provider-retry.js';
import { normalizeIsbn } from '../public/book-identity.js';

const origin = 'https://e-lib.sen.go.kr';
const pageSize = 20;
const groups = [
  { key: 'searchTY01', list: 'ContentDataList', count: 'totalCount', pages: 'totalPage' },
  { key: 'searchTY02', list: 'bookSearchResponses', count: 'bookTotalCount', pages: 'pageTotalCount' },
  { key: 'searchTY03', list: 'ContentDataList', count: 'totalCount', pages: 'totalPage' }
];

export function senSearchRequest(query, page, headers) {
  const url = new URL('/api/contents/search', origin);
  url.search = new URLSearchParams({
    searchKeyword: query.replace(/\s+/g, ''), title: '', author: '', publisher: '', userId: '',
    searchOption: '0', orderOption: '', typeOption: '1', contentType: '', innerSearchYN: 'N',
    innerKeyword: '', currentCount: String(page), pageCount: String(pageSize), loanable: 'N', type: '', cate: ''
  });
  return { url, headers: { ...headers, Accept: 'application/json', Referer: `${origin}/contents/search`, 'X-Requested-With': 'XMLHttpRequest' } };
}

function count(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function https(value) {
  try { const url = new URL(value, origin); return value && url.protocol === 'https:' ? url.href : null; }
  catch { return null; }
}

function ownedBook(item, isAudio, decideAvailability) {
  const title = text(item?.title);
  if (!title) return null;
  const holdingsCount = count(item.copys);
  const loanedCount = count(item.loanCount);
  const reservationCount = count(item.resvCount);
  const availableCount = item.unlimitCopysYn === 'Y' || holdingsCount === null || loanedCount === null
    ? null : Math.max(0, holdingsCount - loanedCount);
  return {
    title, author: text(item.author), publisher: text(item.publisher), isbn: normalizeIsbn(item.isbn),
    detailURL: item.contentsKey ? `${origin}/contents/detail?no=${encodeURIComponent(item.contentsKey)}` : null,
    coverImageURL: https(item.coverUrl), contentType: isAudio ? 'AB' : 'EB',
    storeName: isAudio ? '오디오북' : '소장형', holdingsCount, loanedCount, reservationCount, availableCount,
    decision: item.unlimitCopysYn === 'Y'
      ? { state: 'unknown', confidence: 'low', reason: 'insufficient_signals' }
      : decideAvailability({ text: '', holdingsCount, availableCount, reservationCount }),
    rawStatusText: isAudio ? '오디오북' : '소장형 전자책'
  };
}

function subscriptionBook(item) {
  const title = text(item?.ucm_title);
  if (!title) return null;
  return {
    title, author: text(item.ucm_writer), publisher: text(item.ucp_brand), isbn: normalizeIsbn(item.ucm_ebook_isbn),
    detailURL: null, coverImageURL: https(item.ucm_cover_url), contentType: 'SUBS', storeName: '구독형 · 부커스',
    holdingsCount: null, loanedCount: null, reservationCount: null, availableCount: null,
    decision: { state: 'unknown', confidence: 'low', reason: 'library_subscription_provider_listed' },
    rawStatusText: '부커스 구독형 목록에 있음 · 이번 달 이용 가능 여부는 도서관에서 확인'
  };
}

export function parseSenSearchPage(payload, page, decideAvailability) {
  if (payload?.statusCode !== 200) throw catalogueDataError('서울시교육청 전자도서관 검색 응답을 확인하지 못했습니다.');
  const books = [], failed = [];
  let recordCount = 0, totalResults = 0, hasMore = false;
  for (const group of groups) {
    const section = payload[group.key];
    const total = count(section?.[group.count]);
    const pages = count(section?.[group.pages]);
    const rawList = section?.[group.list];
    // Bookers returns null (not []) for a confirmed empty list or a page beyond its results.
    const list = group.key === 'searchTY02' && rawList == null &&
        ((total === 0 && pages === 0) || (total > 0 && pages > 0 && page > pages)) ? [] : rawList;
    if (section?.statusCode !== 200 || !Array.isArray(list) || total === null || pages === null ||
        total < list.length || (page <= pages && total > 0 && list.length === 0)) {
      failed.push(group.key);
      continue;
    }
    const rows = list.map(item => group.key === 'searchTY02' ? subscriptionBook(item) : ownedBook(item, group.key === 'searchTY03', decideAvailability));
    books.push(...rows.filter(Boolean));
    recordCount += list.length;
    totalResults += total;
    hasMore ||= page < pages;
  }
  if (failed.length === groups.length) throw catalogueDataError('서울시교육청 소장형·구독형·오디오북 검색을 모두 확인하지 못했습니다.');
  return { books, recordCount, totalResults: failed.length ? null : totalResults, hasMore, failed };
}
