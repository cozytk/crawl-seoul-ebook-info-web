import { sectionToggle } from './disclosure.js';
import { bookIdentity, normalizeIsbn } from './book-identity.js';

const sites = { kyobo: '교보문고', yes24: 'YES24', aladin: '알라딘', sarak: '사락', watcha: '왓챠피디아', goodreads: 'Goodreads', amazon: 'Amazon', librarything: 'LibraryThing' };
const messages = { pending: '확인 중…', not_found: '일치하는 책 없음', identity_mismatch: '판본 확인 필요', edition_required: 'ISBN이 있는 판본 선택 필요', unavailable: '판본·원서 정보 미확인', blocked: '조회 제한', timeout: '응답 지연', network_error: '연결 실패', parse_error: '평점 정보 확인 실패', unrated: '아직 평가 없음', not_provided: '점수 미제공' };
const foreignSites = new Set(['goodreads', 'amazon', 'librarything']);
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
function save(key, data, title, book) {
  const all = cache();
  const entries = Object.entries(all).filter(([k]) => k !== key).slice(-49);
  entries.push([key, { data, title, author: book?.author, publisher: book?.publisher || all[key]?.publisher, version: 2, lookupRevision: 5, time: Date.now() }]);
  try { localStorage.setItem(storage, JSON.stringify(Object.fromEntries(entries))); } catch { /* Optional cache */ }
}
function ratingRows(query, rows, data, legacy, isbn) {
  return Object.entries(sites).map(([id, name]) => {
      const row = rows.find(value => value.platform === id);
      const rated = Number.isFinite(row?.rating) && row.rating_count !== 0;
      const box = node('li', '', rated ? 'rating-card rated' : 'rating-card');
      box.dataset.domain = foreignSites.has(id) ? 'foreign' : 'domestic';
      box.dataset.platform = id;
      const label = node('strong', name);
      box.append(label);
      if (rated) {
        const score = node('span', row.rating.toLocaleString('ko-KR', { maximumFractionDigits: 3 }), 'rating-score');
        score.append(node('small', ' / ' + row.rating_scale));
        box.append(score);
        const counts = [['평가', row.rating_count], ['리뷰', row.text_review_count], ['짧은평', row.short_review_count]]
          .filter(([, count]) => Number.isInteger(count))
          .map(([label, count]) => label + ' ' + count.toLocaleString('ko-KR') + '개');
        if (!Number.isInteger(row.rating_count)) counts.unshift('평가 수 미제공');
        if (counts.length === 1 && !Number.isInteger(row.rating_count) && row.review_count > 0)
          counts.push('원문 집계 ' + row.review_count.toLocaleString('ko-KR') + '개 (유형 미표기)');
        box.append(node('span', counts.join(' · '), 'rating-count'));
        const note = legacy ? '이전 조회 · 집계 범위 미검증' : row.edition_note;
        if (note && (legacy || !isbn || note !== '한국어판 ISBN ' + isbn)) box.append(node('small', note, 'rating-count'));
        if (row.previous) box.append(node('small', '최근 확인 실패 · 이전에 조회한 평점', 'rating-count'));
      } else {
        const state = row?.rating_count === 0 ? 'unrated' : data.statuses?.[id];
        if (row?.edition_note) box.append(node('small', row.edition_note, 'rating-count'));
        box.append(node('span', messages[state || (data.pending && 'pending')] || (row ? '평점 미등록' : '평점 확인 필요'), 'rating-count'));
      }
      if (row?.url && /^https?:\/\//.test(row.url)) {
        const link = node('a', name, 'rating-source');
        link.href = row.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', name + '에서 ' + (row.book_title || query) + ' 평점 보기 (새 창)');
        label.replaceChildren(link);
      }
      return box;
    });
}

function fillLedger(list, values, isbn, legacy) {
  const focused = list.contains(document.activeElement) && document.activeElement.closest('.rating-card')?.dataset.platform;
  list.replaceChildren();
  const groups = [];
  for (const [domain, heading] of [['domestic', '국내 평점'], ['foreign', '해외 평점']]) {
    const group = node('li', '', 'rating-domain');
    const header = node('h4', heading);
    if (domain === 'domestic' && isbn && !legacy) header.append(node('small', '선택 ISBN ' + isbn + ' · 왓챠는 등록 도서 기준'));
    const entries = node('ul', '');
    const items = values.filter(row => row.dataset.domain === domain);
    entries.append(...items);
    group.append(header, entries);
    list.append(group);
    groups.push({group, items});
  }
  if (focused) values.find(item => item.dataset.platform === focused)?.querySelector('a')?.focus({preventScroll:true});
  return () => { for (const {group, items} of groups) group.hidden = items.every(item => item.hidden); };
}

export async function readRatingResponse(response, onProgress) {
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const rows = new Map();
  const statuses = {};
  let buffer = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value,{stream:!done});
      let end;
      let changed = false;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0,end);
        buffer = buffer.slice(end+1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.done) return event.done;
        if (event.error) throw Error(event.error);
        if (!Object.hasOwn(sites,event.platform)) continue;
        statuses[event.platform] = event.status;
        if (event.row) rows.set(event.platform,event.row);
        changed = true;
      }
      if (changed) onProgress({ratings:[...rows.values()], statuses:{...statuses}, pending:true});
      if (done) throw Error('평점 연결이 중간에 끊겼어요.');
    }
  } finally { reader.releaseLock(); }
}

export function cancelRatings() {
  controller?.abort();
  controller = null;
}

export async function showRatings(query, book, force = false) {
  controller?.abort();
  const current = controller = new AbortController();
  const key = book?.isbn || (book?.author ? JSON.stringify([query, book.author]) : query);
  const grid = document.getElementById('rating-grid');
  const status = document.getElementById('rating-status');
  const retry = document.getElementById('rating-retry');
  const missing = document.getElementById('rating-missing');
  missing.hidden = true;
  const saved = cache()[key];
  let expandedMissing = force && grid.dataset.selection === key && missing.getAttribute('aria-expanded') === 'true';
  grid.dataset.selection = key;
  let partial;
  const paint = (data, legacy = false) => {
    const rows = data.ratings.filter(row => !book || book.isbn || (!legacy && ['work', 'original_product'].includes(row.comparison_scope)) || bookIdentity(book, { title: row.book_title, author: row.author, isbn: row.isbn }) === 'match');
    const values = ratingRows(query, rows, data, legacy, book?.isbn);
    const rated = values.filter(value => value.classList.contains('rated'));
    const other = values.filter(value => !value.classList.contains('rated'));
    const updateGroups = fillLedger(grid, values, book?.isbn, legacy);
    missing.hidden = data.pending || !rated.length || !other.length;
    const toggleMissing = expanded => {
      for (const value of other) value.hidden = !expanded;
      updateGroups();
      missing.setAttribute('aria-expanded', String(expanded));
      missing.textContent = expanded ? '미확인 사이트 접기' : `평점 미확인 ${other.length}곳 보기`;
    };
    toggleMissing(expandedMissing || (!data.pending && !rated.length));
    missing.onclick = () => {
      expandedMissing = missing.getAttribute('aria-expanded') !== 'true';
      toggleMissing(expandedMissing);
    };
    status.textContent = '8곳 중 ' + rows.filter(row => Number.isFinite(row.rating) && row.rating_count !== 0).length + '곳에서 평점 확인' + (data.pending ? ' · 나머지 확인 중…' : '');
  };
  retry.onclick = () => showRatings(query, book, true);
  if (document.activeElement === retry) {
    document.querySelector('#ratings-heading button')?.focus({ preventScroll:true });
  }
  retry.hidden = true;
  grid.setAttribute('aria-busy', 'false');
  if (saved) paint(saved.data, saved.version !== 2);
  else { grid.replaceChildren(); status.textContent = '사이트별 평점을 확인하고 있어요…'; }
  const transient = new Set(['network_error', 'blocked', 'timeout', 'parse_error']);
  // Recheck results from before the edition and Watcha fixes when a
  // reader opens this title. Never refetch an entire shelf in the background.
  const outdated = saved && saved.lookupRevision !== 5;
  const retrySoon = !saved?.data.ratings.some(row => Number.isFinite(row.rating)) ||
    Object.values(saved.data.statuses || {}).some(status => transient.has(status));
  if (!force && !outdated && saved?.version === 2 && Date.now() - saved.time < (retrySoon ? 600000 : 86400000)) {
    retry.hidden = false;
    return;
  }
  grid.setAttribute('aria-busy', 'true');
  if (saved) status.textContent = '저장된 평점 표시 중 · 새 평점을 확인하고 있어요.';
  try {
    const response = await fetch('/api/ratings?' + new URLSearchParams({ q: book?.isbn || query, ...(book?.author && !book.isbn && { author: book.author }), v: '5', stream: '1', ...((force || outdated) && { fresh: String(Date.now()) }) }), {
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(60000)])
    });
    if (!response.ok) throw Error();
    const data = await readRatingResponse(response, update => {
      if (current !== controller || saved) return;
      partial = update;
      paint(update);
    });
    if (current !== controller) return;
    if (!Array.isArray(data?.ratings)) throw Error('평점 응답 형식 오류');
    const previous = saved?.version === 2 ? saved.data : null;
    if (previous) {
      // Preserve a known score and its original timestamp on a transient miss.
      for (const old of previous.ratings) {
        if (!Number.isFinite(old.rating) || old.rating_count === 0 || !transient.has(data.statuses?.[old.platform])) continue;
        if (data.ratings.some(row => row.platform === old.platform && Number.isFinite(row.rating))) continue;
        data.ratings = data.ratings.filter(row => row.platform !== old.platform);
        data.ratings.push({ ...old, previous: true });
      }
    }
    save(key, data, query, book);
    paint(data);
  } catch {
    if (!current.signal.aborted) status.textContent = saved ? '평점을 갱신하지 못해 저장된 결과를 표시해요.' : partial?.ratings.length ? '도착한 평점만 표시해요. 나머지는 다시 확인해 주세요.' : '평점 사이트에 연결하지 못했어요.';
  } finally {
    if (current === controller) {
      grid.setAttribute('aria-busy', 'false');
      retry.hidden = false;
    }
  }
}

// The outer key binds foreign work scores to the selected Korean edition.
// A title, author, cover or a different library copy cannot establish that link.
export function editionRatings(records, edition) {
  const isbn = normalizeIsbn(edition?.isbn);
  const saved = isbn && records[isbn];
  if (saved?.version !== 2 || !Array.isArray(saved.data?.ratings)) return [];
  return Object.keys(sites).flatMap(platform => {
    const row = saved.data.ratings.find(r => r?.platform === platform);
    if (!Number.isFinite(row?.rating) || row.rating_count === 0 || !Number.isFinite(row.rating_scale) || row.rating_scale <= 0 || row.rating < 0 || row.rating > row.rating_scale) return [];
    if (platform === 'watcha' && row.comparison_scope === 'watcha_entry') {
      return normalizeIsbn(row.selected_isbn) === isbn && !row.isbn && row.author && row.book_title &&
        /^https:\/\/pedia\.watcha\.com\/ko(?:-KR)?\/contents\/b\w+$/.test(row.url) ? [row] : [];
    }
    const scope = foreignSites.has(platform) ? (platform === 'amazon' ? 'original_product' : 'work') : 'edition';
    if (row.comparison_scope !== scope || (scope === 'edition' && normalizeIsbn(row.isbn) !== isbn)) return [];
    return [row];
  });
}

export function shelfRatingCount(row) {
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const format = (label,value) => label+' '+value.toLocaleString('ko-KR')+'개';
  if (count(row.rating_count)) return format('평가',row.rating_count);
  const written = [];
  if (count(row.text_review_count)) written.push(format('리뷰',row.text_review_count));
  if (count(row.short_review_count)) written.push(format('짧은평',row.short_review_count));
  return written.join(' · ') || '평가 수 미제공';
}

export const shelfRatingViews = { expanded:true, choices:new Map() };
const favicons = {
  "kyobo": "kyobo.png",
  "yes24": "yes24.ico",
  "aladin": "aladin.ico",
  "sarak": "sarak.ico",
  "watcha": "watcha.ico",
  "goodreads": "goodreads.png",
  "amazon": "amazon.ico",
  "librarything": "librarything.ico"
};

// Keep each source's scale and evidence in the cache. Only the shelf is normalized.
export function compactRating(row) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const { rating, rating_scale:scale, rating_count:total, text_review_count:reviews, short_review_count:short } = row;
  const parts = [reviews, short].filter(count);
  const sum = parts.reduce((a,b) => a+b,0);
  const value = count(total) ? total : parts.length ? sum : null;
  const label = count(total) ? '평가' : parts.length === 2 ? '리뷰와 짧은평 합계' : count(reviews) ? '리뷰' : count(short) ? '짧은평' : '평가';
  const score = Number((rating * 10 / scale).toFixed(8)).toLocaleString('ko-KR',{maximumFractionDigits:1});
  const number = count(value) ? value.toLocaleString('ko-KR') : '';
  return { score, number, evidence:number ? label+' '+number+'개' : '평가 수 미제공' };
}

const shortStatus = { unrated:'0개', not_provided:'미제공', unavailable:'미확인', pending:'확인 중',
  blocked:'제한', timeout:'지연', network_error:'실패', parse_error:'오류', not_found:'없음',
  identity_mismatch:'불일치', edition_required:'판본' };

export function shelfRatingSummary(rows, bookKey, name, href, statuses = {}) {
  const section = node('div','','shelf-rating-summary');
  const heading = node('h5','');
  const list = node('ul','','shelf-rating-list');
  const link = node('a','','score-link');
  link.href = href;
  link.dataset.action = 'ratings';
  const labels = [];
  for (const platform of Object.keys(sites)) {
    const rated = rows.find(entry => entry.platform === platform);
    const row = rated || {platform};
    const item = node('li','',rated ? 'shelf-rating-row' : 'shelf-rating-empty');
    item.dataset.platform = row.platform;
    const source = node('span','','shelf-rating-source');
    const logo = document.createElement('img');
    logo.alt = '';
    logo.width = logo.height = 16;
    logo.referrerPolicy = 'no-referrer';
    logo.addEventListener('error', () => source.textContent = sites[row.platform].slice(0,2), {once:true});
    logo.src = '/rating-icons/' + favicons[row.platform];
    source.append(logo);
    if (!rated) {
      const state = statuses[platform];
      const description = sites[platform]+' · '+(messages[state] || '미확인');
      item.title = description;
      item.setAttribute('aria-label',description);
      item.dataset.state = state || 'unknown';
      item.append(source, node('span','–','shelf-rating-score'),
        node('span',shortStatus[state] || '미확인','shelf-rating-count'));
      labels.push(description);
      list.append(item);
      continue;
    }
    const { score, number, evidence } = compactRating(row);
    if (number.length >= 6) list.classList.add('large-counts');
    if (number.length >= 9) list.classList.add('millions');
    const scope = row.comparison_scope === 'watcha_entry' ? row.edition_note : row.comparison_scope === 'edition' ? '선택 판본' : row.comparison_scope === 'work' ? '작품 전체' : '원서 상품';
    const original = row.rating+' / '+row.rating_scale;
    const label = [sites[row.platform],scope,'10점 기준 '+score,evidence,'원점수 '+original,
      shelfRatingCount(row),row.previous && '이전 조회'].filter(Boolean);
    const description = [...new Set(label)].join(' · ');
    labels.push(description);
    item.title = description;
    item.setAttribute('aria-label',description);
    if (row.previous) item.classList.add('previous-score');
    const written = number && !Number.isSafeInteger(row.rating_count);
    const tally = node('span',number ? (written ? '글 '+number : '('+number+')') : '수 미상','shelf-rating-count');
    if (number.length >= (written ? 4 : 6)) {
      const n = Number(number.replaceAll(',',''));
      const compact = new Intl.NumberFormat('ko-KR',{notation:'compact',maximumFractionDigits:1}).format(n);
      tally.dataset.compact = written ? '글 '+compact : '('+compact+')';
    }
    if (written) tally.classList.add('written-total');
    item.append(source,node('strong',score,'shelf-rating-score'),tally);
    list.append(item);
  }
  link.setAttribute('aria-label',name+' 평점 상세. '+labels.join('. '));
  link.append(list);
  section.append(link,heading);
  const toggle = sectionToggle(heading, list, { state:shelfRatingViews, key:bookKey });
  toggle.dataset.action = 'toggle-ratings';
  toggle.setAttribute('aria-label',name+' 평점 '+Object.keys(sites).length+'곳');
  return section;
}

// Read-only on the shelf. Returning from a detail page, including via bfcache,
// never schedules a rating crawl or a history-sync write.
export function mountSavedRatings(panel, onChange) {
  const list = panel.querySelector('.saved-rating-books');
  let signature;
  function update() {
    const records = cache();
    const items = Object.entries(records).filter(([, item]) => Array.isArray(item?.data?.ratings))
      .sort((a, b) => b[1].time - a[1].time);
    const next = JSON.stringify(items.map(([key, item]) => [key, item.time]));
    if (next === signature) return;
    signature = next;
    onChange?.(records);
    panel.hidden = !items.length;
    panel.querySelector('summary span').textContent = items.length + '권';
    list.replaceChildren();
    for (const [key, item] of items) {
      const domestic = item.data.ratings.find(row => !['goodreads','amazon','librarything'].includes(row.platform) && row.book_title);
      const title = item.title || domestic?.book_title || key;
      const record = document.createElement('details');
      const sameEditionName = items.some(([otherKey, other]) => otherKey !== key && other.title === item.title &&
        other.author === item.author && other.publisher === item.publisher);
      const identifier = sameEditionName && /^\d{10,13}$/.test(key) ? 'ISBN ' + key : '';
      record.append(node('summary', [title, item.author, item.publisher, identifier].filter(Boolean).join(' · ')));
      record.addEventListener('toggle', () => {
        if (!record.open || record.querySelector('ul')) return;
        const stamp = new Date(item.time).toLocaleDateString('ko-KR');
        record.append(node('p', stamp + ' 조회 · 이 기기에 저장', 'book-stamp'));
        const rows = document.createElement('ul');
        const isbn = /^\d{10,13}$/.test(key) ? key : null;
        const legacy = item.version !== 2;
        fillLedger(rows, ratingRows(title, item.data.ratings, item.data, legacy, isbn), isbn, legacy);
        record.append(rows);
      });
      list.append(record);
    }
  }
  window.addEventListener('pageshow', update);
  window.addEventListener('storage', event => { if (event.key === storage || event.key === null) update(); });
  update();
}
