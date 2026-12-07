import { catalogueDataError } from './provider-retry.js';
import { load } from 'cheerio';

export function parseBookcubeSearchPage(html, url, page, decideAvailability) {
  const $ = load(html);
  const countText = $('#container > h2 span em').first().text();
  const match = countText.match(/총\s*([\d,]+)\s*종/);
  const totalResults = match ? Number(match[1].replace(/,/g, '')) : null;
  const records = $('#detail_list > li.item');
  const empty = /검색결과가 없습니다/.test($('.book_list .no_data').text());
  if (totalResults === null || (totalResults === 0 ? !empty || records.length : !records.length)) {
    throw catalogueDataError('북큐브 공개 검색 응답을 확인하지 못했습니다.');
  }
  const origin = new URL(url).origin;
  const books = [];
  records.each((_, el) => {
    const row = $(el);
    const anchor = row.find('.subject a').first();
    const title = anchor.text().trim();
    const action = anchor.attr('href')?.match(/^javascript:goView\('([\w-]+)','([\w-]*)','([\w-]*)','([YN])'\);?$/);
    if (!title || !action) return;
    const [, id, category, categoryType, auth] = action;
    const detailURL = auth === 'N' ? new URL('/FxLibrary/product/view/', origin) : null;
    if (detailURL) detailURL.search = new URLSearchParams({ num: id, category, category_type: categoryType });
    const metadata = row.find('.info .i1').first();
    const status = row.find('.info .i2').text();
    const owned = status.match(/대출\s*(\d+)\s*\/\s*(\d+)/);
    const reservation = status.match(/예약\s*(\d+)/);
    const loanedCount = owned ? Number(owned[1]) : null;
    const holdingsCount = owned ? Number(owned[2]) : null;
    const availableCount = owned ? Math.max(0, holdingsCount - loanedCount) : null;
    const reservationCount = reservation ? Number(reservation[1]) : null;
    const actions = row.find('.right_btn').text();
    const reservable = /예약불가/.test(actions) ? false : /예약하기/.test(actions) ? true : null;
    const isAudio = /audiobook|오디오북/i.test(row.find('.category').text());
    let coverImageURL = null;
    try {
      const cover = new URL(row.find('.thumb img').attr('src') || '');
      if (cover.protocol === 'https:' && cover.hostname === 'bookimg.bookcube.com') coverImageURL = cover.href;
    } catch { /* no public cover */ }
    books.push({
      title, author: metadata.find('li').eq(0).find('a').text().trim(), publisher: metadata.find('li').eq(1).text().trim(),
      publicationDate: metadata.find('li').eq(2).text().trim(), detailURL: detailURL?.href ?? null, coverImageURL,
      contentKind: isAudio ? 'audiobook' : 'ebook', contentType: isAudio ? 'AB' : 'EB',
      storeName: '소장형', availableCount, holdingsCount, loanedCount, reservationCount,
      rawStatusText: auth === 'Y' ? '도서관에서 이용자 인증 필요' : status.replace(/\s+/g, ' ').trim(),
      decision: auth === 'Y' ? { state: 'unknown', confidence: 'low', reason: 'insufficient_signals' }
        : decideAvailability({ text: '', holdingsCount, availableCount, reservationCount, reservable })
    });
  });
  if (records.length && !books.length) throw catalogueDataError('북큐브 검색 자료를 읽지 못했습니다.');
  return { books, totalResults, recordCount: records.length, hasMore: page * 20 < totalResults };
}
