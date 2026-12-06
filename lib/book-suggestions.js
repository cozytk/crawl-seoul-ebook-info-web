import { load } from 'cheerio';
import { authorKey, normalizeBookSelection, titleKey } from '../public/book-identity.js';
import { readKyoboAuthors } from './subscription-catalogs.js';

const text = value => (value || '').replace(/\s+/g, ' ').trim();

export function parseBookSuggestions(html, query) {
  const $ = load(html);
  const total = $('input[name="totalNumber"]').first().val();
  const rows = $('#shopData_list li.prod_item').toArray();
  if ($('#targetHidden').val() !== 'total' || !/^\d[\d,]*$/.test(total || '') || (Number(total.replace(/,/g, '')) > 0 && !rows.length)) {
    throw new Error('도서 후보 목록을 확인할 수 없습니다.');
  }
  const key = titleKey(query);
  const candidates = new Map();
  for (const row of rows) {
    const item = $(row);
    const description = item.find('a.prod_info').first();
    if (!/^\[(?:국내도서|외국도서|eBook|전자책)\]$/i.test(text(description.find('.prod_category').text()))) continue;
    const title = text(description.find('[id^="cmdtName_"]').first().text()).replace(/^\[(?:epub[\d.]*|전자책)\]\s*/i, '');
    const name = titleKey(title);
    if (!name.includes(key)) continue;
    const author = readKyoboAuthors($, item);
    const thumbnail = item.find('.prod_thumb_box img').first();
    const barcode = thumbnail.attr('data-kbbfn-bid') || '';
    const adult = thumbnail.attr('data-kbbfn-adult');
    const coverImageURL = /^[\dA-Za-z]{13}$/.test(barcode) && (!adult || /^(0|n)$/i.test(adult))
      ? `https://contents.kyobobook.co.kr/sih/fit-in/200x0/pdt/${barcode}.jpg` : null;
    const selection = normalizeBookSelection({ title, author, isbn: barcode });
    if (!selection) continue;
    const publisher = text(item.find('.prod_publish a.text').first().text());
    const work = `${name}:${authorKey(author)}`;
    const identity = `${work}:${selection.isbn || publisher}`;
    if (!selection.isbn && [...candidates.values()].some(book => titleKey(book.title) === name &&
      authorKey(book.author) === authorKey(author) && book.publisher === publisher)) continue;
    if (selection.isbn) candidates.delete(`${work}:${publisher}`);
    if (!candidates.has(identity) || (!candidates.get(identity).isbn && selection.isbn)) {
      candidates.set(identity, { ...selection, publisher, coverImageURL });
    }
  }
  const rank = item => titleKey(item.title) === key ? 0 : titleKey(item.title).startsWith(key) ? 1 : 2;
  return [...candidates.values()].sort((a, b) => rank(a) - rank(b)).slice(0, 6);
}
