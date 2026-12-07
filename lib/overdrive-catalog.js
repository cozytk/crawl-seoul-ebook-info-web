import { catalogueDataError } from './provider-retry.js';
import { load } from 'cheerio';
import { normalizeIsbn } from '../public/book-identity.js';

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cover(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.endsWith('.od-cdn.com') ? url.href : null;
  } catch {
    return null;
  }
}

export function parseOverdriveSearchPage(html, url) {
  const $ = load(html);
  // The ordered search collection is different from the page's mediaItems cache,
  // which may also include books that are not search hits.
  const encoded = html.match(/^\s*window\.OverDrive\.titleCollection\s*=\s*(\[.*\]);\s*$/m)?.[1];
  const source = encoded ? JSON.parse(encoded) : null;
  const heading = $('.search-text').first().text();
  const english = heading.match(/showing\s+[\d,]+\s*-\s*([\d,]+)\s+of\s+([\d,]+)\s+results?\b/i);
  const korean = heading.match(/해당하는\s+([\d,]+)의\s+[\d,]+\s*-\s*([\d,]+)\s+결과/);
  const resultCount = english ? [english[1], english[2]] : korean ? [korean[2], korean[1]] : null;
  const empty = !resultCount && Boolean($('#noresults').length);
  if (!Array.isArray(source) || (empty ? source.length !== 0 : !resultCount || !source.length)) {
    throw catalogueDataError('OverDrive 공개 검색 결과를 확인할 수 없습니다.');
  }
  const readCount = (n) => Number(n.replace(/,/g, ''));
  const totalResults = empty ? 0 : readCount(resultCount[1]);
  const hasMore = !empty && readCount(resultCount[0]) < totalResults;
  const books = [];
  for (const item of source) {
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    const contentKind = item?.type?.id;
    if (!title || !/^\d+$/.test(String(item.id ?? '')) || !['ebook', 'audiobook'].includes(contentKind)) continue;
    const holdingsCount = count(item.ownedCopies);
    const availableCount = count(item.availableCopies);
    const reservationCount = count(item.holdsCount);
    const decision = item.isRestricted === true || item.isPreReleaseTitle === true
      ? { state: 'unknown', confidence: 'low', reason: 'insufficient_signals' }
      : item.isAvailable === true
        ? { state: 'borrow_now', confidence: 'medium', reason: 'overdrive_public_availability' }
        : item.isAvailable === false && item.isHoldable === true
          ? { state: 'reserve', confidence: 'medium', reason: 'overdrive_public_holdable' }
          : { state: 'unknown', confidence: 'low', reason: 'insufficient_signals' };
    const isbn = (Array.isArray(item.formats) ? item.formats : []).flatMap(f => Array.isArray(f?.identifiers) ? f.identifiers : [])
      .map(i => i?.type === 'ISBN' ? normalizeIsbn(i.value) : null).find(Boolean) ?? null;
    books.push({
      title, author: item.firstCreatorName ?? '', publisher: item.publisher?.name ?? '', isbn,
      publicationDate: typeof item.publishDate === 'string' ? item.publishDate.slice(0, 10) : null,
      detailURL: new URL(`/media/${item.id}`, url).href,
      coverImageURL: cover(item.covers?.cover300Wide?.href ?? item.covers?.cover150Wide?.href),
      contentKind, contentType: contentKind === 'ebook' ? 'EB' : 'AB', storeName: '국외 · OverDrive',
      holdingsCount, availableCount, reservationCount, decision,
      rawStatusText: decision.state === 'borrow_now' ? '공개 목록 대출 가능' : decision.state === 'reserve' ? '공개 목록 예약 가능' : '도서관에서 이용 상태 확인'
    });
  }
  if (source.length && !books.length) throw catalogueDataError('OverDrive 검색 자료를 읽지 못했습니다.');
  return { books, totalResults, recordCount: source.length, hasMore };
}
