import { bookIdentity } from './book-identity.js';

const sites = { kyobo: '교보문고', yes24: 'YES24', aladin: '알라딘', sarak: '사락', watcha: '왓챠피디아', goodreads: 'Goodreads', amazon: 'Amazon', librarything: 'LibraryThing' };
const messages = { not_found: '일치하는 책 없음', identity_mismatch: '판본 확인 필요', unavailable: '책 정보 확인 필요', blocked: '조회 제한', timeout: '응답 지연', network_error: '연결 실패', parse_error: '평점 확인 필요' };
const storage = 'seoul-library:ratings:v1';
let controller;
function node(tag, text, style) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (style) item.className = style;
  return item;
}
function cache() {
  try { return JSON.parse(localStorage.getItem(storage)) || {}; } catch { return {}; }
}
function save(key, data) {
  const all = cache();
  const entries = Object.entries(all).filter(([k]) => k !== key).slice(-49);
  entries.push([key, { data, time: Date.now() }]);
  try { localStorage.setItem(storage, JSON.stringify(Object.fromEntries(entries))); } catch { /* Optional cache */ }
}
export async function showRatings(query, book, force = false) {
  controller?.abort();
  const current = controller = new AbortController();
  const key = book?.isbn || query;
  const grid = document.getElementById('rating-grid');
  const status = document.getElementById('rating-status');
  const retry = document.getElementById('rating-retry');
  const missing = document.getElementById('rating-missing');
  missing.hidden = true;
  const saved = cache()[key];
  const paint = data => {
    const rows = data.ratings.filter(row => !book || book.isbn || bookIdentity(book, { title: row.book_title, author: row.author, isbn: row.isbn }) === 'match');
    const values = Object.entries(sites).map(([id, name]) => {
      const row = rows.find(value => value.platform === id);
      const rated = Number.isFinite(row?.rating);
      const box = node('li', '', rated ? 'rating-card rated' : 'rating-card');
      const label = node('strong', name);
      box.append(label);
      if (rated) {
        const score = node('span', row.rating.toLocaleString('ko-KR', { maximumFractionDigits: 2 }), 'rating-score');
        score.append(node('small', ' / ' + row.rating_scale));
        box.append(score);
        const count = Number.isInteger(row.rating_count) ? '평가 ' + row.rating_count.toLocaleString('ko-KR') + '개'
          : Number.isInteger(row.text_review_count) ? '리뷰 ' + row.text_review_count.toLocaleString('ko-KR') + '개' : '';
        if (count) box.append(node('span', count, 'rating-count'));
        if (row.edition_note) box.append(node('small', row.edition_note, 'rating-count'));
      } else {
        const state = data.statuses?.[id];
        box.append(node('span', messages[state] || (row ? '평점 미등록' : '평점 확인 필요'), 'rating-count'));
      }
      if (row?.url && /^https?:\/\//.test(row.url)) {
        const link = node('a', name + ' ↗');
        link.href = row.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', name + '에서 ' + (row.book_title || query) + ' 평점 보기');
        label.replaceChildren(link);
      }
      return box;
    });
    const rated = values.filter(value => value.classList.contains('rated'));
    const other = values.filter(value => !value.classList.contains('rated'));
    grid.replaceChildren(...rated, ...other);
    missing.hidden = !rated.length || !other.length;
    const toggleMissing = expanded => {
      for (const value of other) value.hidden = !expanded;
      missing.setAttribute('aria-expanded', String(expanded));
      missing.textContent = expanded ? '미확인 사이트 접기' : `평점 미확인 ${other.length}곳 보기`;
    };
    toggleMissing(!rated.length);
    missing.onclick = () => toggleMissing(missing.getAttribute('aria-expanded') !== 'true');
    status.textContent = '8곳 중 ' + rows.filter(row => Number.isFinite(row.rating)).length + '곳에서 평점 확인';
  };
  retry.onclick = () => showRatings(query, book, true);
  retry.hidden = true;
  if (saved) paint(saved.data);
  else { grid.replaceChildren(); status.textContent = '사이트별 평점을 확인하고 있어요…'; }
  if (!force && saved && Date.now() - saved.time < (saved.data.ratings.length ? 86400000 : 600000)) {
    retry.hidden = false;
    return;
  }
  try {
    const response = await fetch('/api/ratings?' + new URLSearchParams({ q: key, ...(force && { fresh: String(Date.now()) }) }), {
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(60000)])
    });
    if (!response.ok) throw Error();
    const data = await response.json();
    if (!Array.isArray(data.ratings) || current !== controller) return;
    save(key, data);
    paint(data);
  } catch {
    if (!current.signal.aborted) status.textContent = saved ? '평점을 갱신하지 못해 저장된 결과를 표시해요.' : '평점 사이트에 연결하지 못했어요.';
  } finally { if (current === controller) retry.hidden = false; }
}
