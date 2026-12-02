import { syncWatch, pruneWatches, newerSnapshot, watchState } from './shelf-watch.js';
import { classifyTitle, loadShelf, registerTitles, saveShelf, shelfBook, shelfBookKey, SHELF_KEY } from './shelf-model.js';
import { formatCheckedAt, hasSearchResults, readSearchCache, writeSearchCache } from './search-cache.js';
import { mountBookPicker } from './book-picker.js';

const $ = (selector) => document.querySelector(selector);
const lanes = [...document.querySelectorAll('[data-category]')];
const input = $('#shelf-title');
const bulk = $('#shelf-titles');
const refresh = $('#shelf-refresh');
const undo = $('#shelf-undo');
const results = new Map();
const queue = new Map();
const running = new Set();
let titles = loadShelf();
let removed;
let pauseUntil = 0;
let view = 'all';
const filters = { all: null, available: ['now', 'mutual'], waiting: ['reserve', 'unavailable', 'check', 'sam'], sam: ['sam'] };

function updateWatch(book) {
  const key = shelfBookKey(book);
  return syncWatch(book, results.get(key)).then(state => {
    const snapshot = newerSnapshot(results.get(key), state?.latest);
    if (snapshot) results.set(key, snapshot);
    render();
  });
}
document.querySelector('.shelf-filters').addEventListener('click', event => {
  const button = event.target.closest('[data-view]');
  if (!button) return;
  view = button.dataset.view;
  for (const option of document.querySelectorAll('[data-view]')) option.setAttribute('aria-pressed', String(option === button));
  render();
});

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function feedback(message) {
  $('#shelf-feedback').textContent = message;
}

function persist() {
  const saved = saveShelf(titles);
  return saved ? '' : ' 브라우저에 저장할 수 없어 이 탭에서만 유지됩니다.';
}

function register(lines, field) {
  const update = registerTitles(titles, lines);
  const messages = [];
  if (update.added || update.updated) {
    const oldKeys = new Set(titles.map(shelfBookKey));
    applyTitles(update.titles);
    const saved = persist();
    if (!saved) {
      for (const book of titles.filter(item => !oldKeys.has(shelfBookKey(item)))) void updateWatch(book);
      void pruneWatches();
    }
    if (update.added) messages.push(`${update.added}권을 담았어요.`);
    if (update.updated) messages.push('목록의 도서에 저자 정보를 추가했어요.');
    if (saved) messages.push(saved.trim());
  }
  if (update.duplicates) messages.push(`이미 담은 제목 ${update.duplicates}개는 건너뛰었어요.`);
  if (update.invalid.length) messages.push('등록하지 못한 제목은 글자나 숫자를 포함해 80자 이하로 입력해 주세요.');
  feedback(messages.join(' ') || '책 제목을 입력해 주세요.');
  if (update.added || update.updated || update.duplicates || field === bulk) field.value = update.invalid.join('\n');
  field.focus();
}

const picker = mountBookPicker({
  input, form: $('#shelf-add'), panel: $('#book-picker'),
  chooseBook: book => register([book], input),
  useQuery: title => register([title], input), queryLabel: '제목으로만 등록'
});
$('#shelf-bulk-form').addEventListener('submit', (event) => {
  event.preventDefault();
  register(bulk.value.split(/\r?\n|\r/), bulk);
});
input.addEventListener('paste', (event) => {
  const value = event.clipboardData?.getData('text') || '';
  if (value.trim().split(/\r?\n|\r/).length < 2) return;
  event.preventDefault();
  picker.close();
  $('#shelf-bulk').open = true;
  bulk.value = [bulk.value, value.trim()].filter(Boolean).join('\n');
  bulk.focus();
});
$('#shelf-bulk').addEventListener('toggle', () => {
  if ($('#shelf-bulk').open) bulk.focus();
});

function remove(book) {
  const key = shelfBookKey(book);
  const index = titles.findIndex(item => shelfBookKey(item) === key);
  if (index < 0) return;
  removed = { book, index };
  titles.splice(index, 1);
  queue.delete(key);
  undo.hidden = false;
  render();
  undo.focus();
  feedback(`‘${shelfBook(book).title}’을(를) 목록에서 삭제했어요.${persist()}`);
  void pruneWatches();
}

undo.addEventListener('click', () => {
  if (!removed) return;
  const { book, index } = removed;
  if (!titles.some(item => shelfBookKey(item) === shelfBookKey(book))) {
    titles.splice(index, 0, book);
    feedback(`‘${shelfBook(book).title}’을(를) 다시 담았어요.${persist()}`);
    if (!results.has(shelfBookKey(book))) enqueue([book]);
    else void updateWatch(book);
  }
  removed = null;
  undo.hidden = true;
  render();
  input.focus();
});

function enqueue(items, fresh = false) {
  for (const book of items) {
    const key = shelfBookKey(book);
    if (!running.has(key)) queue.set(key, { book, fresh });
  }
  pump();
}

function applyTitles(items) {
  titles = items;
  const keys = new Set(titles.map(shelfBookKey));
  for (const key of queue.keys()) if (!keys.has(key)) queue.delete(key);
  enqueue(titles.filter(book => !results.has(shelfBookKey(book))));
}

function pump() {
  while (pauseUntil <= Date.now() && running.size < 2 && queue.size) {
    const [key, { book, fresh }] = queue.entries().next().value;
    queue.delete(key);
    running.add(key);
    void lookup(book, fresh).finally(() => {
      running.delete(key);
      if (titles.some(item => shelfBookKey(item) === key)) void updateWatch(book);
      pump();
    });
  }
  render();
}

async function lookup(book, fresh) {
  const { title, author } = shelfBook(book);
  const key = shelfBookKey(book);
  const params = new URLSearchParams({ q: title });
  if (fresh) params.set('fresh', '1');
  try {
    if (!fresh) {
      const background = watchState(book).latest;
      if (background) results.set(key, background);
      const cached = await readSearchCache(title, Boolean(author));
      if (cached) {
        results.set(key, newerSnapshot({ ...classifyTitle(book, cached.libraryResults), searchedAt: cached.searchedAt }, background));
        return;
      }
      if (background) return;
    }
    const response = await fetch(`/api/search?${params}`, { signal: AbortSignal.timeout(30000) });
    if (response.status === 429) {
      const delay = Math.max(Number(response.headers.get('retry-after')) || 60, 1) * 1000;
      pauseUntil = Date.now() + delay;
      setTimeout(pump, delay);
      if (titles.some(item => shelfBookKey(item) === key)) queue.set(key, { book, fresh });
      return;
    }
    if (!response.ok) throw new Error('조회 실패');
    const data = await response.json();
    if (!hasSearchResults(data.libraryResults)) throw new Error('조회 실패');
    results.set(key, { ...classifyTitle(book, data.libraryResults), searchedAt: data.searchedAt });
    await writeSearchCache(title, data);
  } catch {
    const previous = results.get(key);
    results.set(key, previous?.searchedAt
      ? { ...previous, refreshFailed: true }
      : { category: 'check', incomplete: true });
  }
}

const routeActions = {
  read: '읽으러 가기', visit: '소장처 보기', mutual: '상호대차 확인', reserve: '예약 확인', sam: 'SAM 이용권 확인'
};

function describe(result) {
  if (result.entry) {
    const { book, provider, route } = result.entry;
    const source = book.localLibraryName || provider.providerName;
    const plans = book.subscriptionPlanLabels?.join(' · ');
    const facts = [source, plans, route === 'sam' ? '유료 이용권 필요' : provider.isExternalProvider && !plans ? '구독 필요' : '',
      route === 'visit' ? '방문 대출' : '', book.author ? `저자 ${book.author}` : ''];
    return facts.filter(Boolean).join(' · ');
  }
  if (result.category === 'unavailable') {
    return result.matched ? '대출·예약 가능한 소장본을 찾지 못했어요.' : '검색한 서비스에서 일치하는 도서를 찾지 못했어요.';
  }
  if (result.identityUnverified) return '같은 제목의 기록에서 저자나 ISBN을 확인하지 못했어요.';
  return result.incomplete ? '일부 검색처 응답을 확인하지 못했어요.' : '현재 대출이나 예약 가능 여부를 확인하기 어려워요.';
}

function textLink(label, href, action) {
  const link = element('a', `text-button${action ? ' shelf-primary-action' : ''}`, label);
  link.href = href;
  link.dataset.action = action || 'search';
  return link;
}

function renderBook(book, showPaid) {
  const { title, author, isbn } = shelfBook(book);
  const key = shelfBookKey(book);
  const row = element('li', 'shelf-book');
  row.dataset.title = title;
  row.dataset.bookKey = key;
  const saved = results.get(key);
  const result = showPaid ? { ...saved, entry: saved.paid } : saved;
  const canManage = !showPaid || saved.category === 'sam';
  const waiting = queue.has(key) || running.has(key);
  const sourceCover = result?.entry?.book.coverImageURL || saved?.paid?.book.coverImageURL;
  const coverURL = isbn ? 'https://contents.kyobobook.co.kr/sih/fit-in/200x0/pdt/' + isbn + '.jpg' : sourceCover;
  if (coverURL && /^https?:\/\//i.test(coverURL)) {
    const cover = element('img', 'shelf-cover');
    cover.alt = ''; cover.loading = 'lazy'; cover.decoding = 'async';
    cover.referrerPolicy = 'no-referrer';
    cover.src = coverURL;
    cover.onerror = () => { cover.remove(); };
    row.append(cover);
  }
  row.append(element('h4', '', title));
  if (author) row.append(element('p', '', author));
  const pending = pauseUntil > Date.now() ? '잠시 후 다시 확인해요.' : '이용 상태 확인 중…';
  const description = result ? describe(result) : pending;
  row.append(element('p', '', waiting && result ? `${description} · 다시 확인 중` : description));
  if (result?.searchedAt) {
    const time = element('time', '', `${formatCheckedAt(result.searchedAt)} ${result.background ? '자동 확인' : '확인'}`);
    time.dateTime = result.searchedAt;
    const stamp = element('p');
    stamp.append(time);
    row.append(stamp);
  }
  if (canManage && !waiting) {
    if (result?.refreshFailed) row.append(element('p', '', '새로 확인하지 못해 이전 결과를 표시해요.'));
    else if (result?.incomplete && result.entry) row.append(element('p', '', '일부 검색처는 확인하지 못했어요.'));
  }
  const actions = element('div', 'shelf-book-actions');
  if (result?.entry) {
    const { book, provider, route } = result.entry;
    try {
      const url = new URL(book.detailURL || provider.searchURL);
      if (['http:', 'https:'].includes(url.protocol)) {
        const label = provider.providerId === 'millie' ? '밀리의서재에서 읽기' : routeActions[route];
        const link = textLink(label, url.href, route);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        actions.append(link);
      }
    } catch { /* Full search is still available below. */ }
  }
  const search = textLink('평점·이용 방법', `/search?${new URLSearchParams({ q: title, ...(author && { author }), ...(isbn && { isbn }) })}`);
  const name = author ? `${title} · ${author}` : title;
  search.setAttribute('aria-label', `${name} 검색 결과`);
  actions.append(search);
  if (canManage && (result?.incomplete || result?.refreshFailed) && !waiting) {
    const retry = element('button', 'text-button', '다시 확인');
    retry.type = 'button';
    retry.dataset.action = 'retry';
    retry.addEventListener('click', () => enqueue([book], true));
    actions.append(retry);
  }
  if (canManage) {
    const removeButton = element('button', 'text-button shelf-remove', '삭제');
    removeButton.type = 'button';
    removeButton.dataset.action = 'remove';
    removeButton.setAttribute('aria-label', `${name} 목록에서 삭제`);
    removeButton.addEventListener('click', () => remove(book));
    actions.append(removeButton);
  }
  row.append(actions);
  return row;
}

function render() {
  $('#shelf-count').textContent = `${titles.length}권`;
  $('#shelf-empty').hidden = titles.length > 0;
  const paused = pauseUntil > Date.now();
  refresh.disabled = !titles.length || running.size > 0 || queue.size > 0 || paused;
  const keys = titles.map(shelfBookKey);
  const finished = keys.filter(key => results.has(key) && !queue.has(key) && !running.has(key)).length;
  const count = keys.filter(key => results.get(key)?.category === 'check').length;
  const message = paused ? '검색 요청이 많아 잠시 멈췄어요. 잠시 후 자동으로 이어집니다.'
    : running.size || queue.size ? `${finished}/${titles.length}권 조회 완료`
      : count ? `${finished}권 조회 완료 · ${count}권 확인 필요` : titles.length ? `${finished}권 조회 완료` : '';
  const progress = $('#shelf-progress');
  if (progress.textContent !== message) progress.textContent = message;
  const active = document.activeElement;
  const focusedBook = active?.closest('.shelf-book')?.dataset.bookKey;
  const focusedCategory = active?.closest('[data-category]')?.dataset.category;
  const focusedAction = active?.dataset.action;
  let replacement;
  for (const lane of lanes) {
    const category = lane.dataset.category;
    const showPaid = category === 'sam';
    const items = titles.filter(book => {
      const result = results.get(shelfBookKey(book));
      return showPaid ? result?.paid && (view !== 'waiting' || result.category === 'sam') : (result?.category || 'check') === category;
    });
    lane.hidden = Boolean(filters[view] && !filters[view].includes(category)) || !titles.length || ((showPaid || category === 'check') && !items.length);
    lane.querySelector('.shelf-lane-count').textContent = `${items.length}권`;
    const list = lane.querySelector('ul');
    if (items.length) {
      const rows = items.map(book => renderBook(book, showPaid));
      list.replaceChildren(...rows);
      const focusedRow = rows.find(row => row.dataset.bookKey === focusedBook);
      if (focusedRow && (!replacement || focusedCategory === category)) replacement = (
        [...focusedRow.querySelectorAll('[data-action]')].find((action) => action.dataset.action === focusedAction) ||
        focusedRow.querySelector('[data-action="search"]')
      );
    } else {
      list.replaceChildren(element('li', 'shelf-lane-empty', '해당하는 책이 없어요.'));
    }
  }
  const watches = titles.map(watchState);
  const watched = watches.filter(state => state.id && !state.error).length;
  const failures = watches.filter(state => state.error).length;
  $('#watch-status').textContent = [watched ? `하루 한 번 자동 확인 · ${watched}권` : '',
    failures ? `자동 확인 연결 대기 · ${failures}권` : '',
    view !== 'all' && !lanes.some(lane => !lane.hidden && lane.querySelector('.shelf-book')) ? '이 상태에 해당하는 책이 없어요.' : ''
  ].filter(Boolean).join(' ／ ');
  replacement?.focus({ preventScroll: true });
}

refresh.addEventListener('click', () => enqueue(titles, true));
window.addEventListener('storage', (event) => {
  if (event.key !== SHELF_KEY) return;
  applyTitles(loadShelf());
});

void pruneWatches();
enqueue(titles);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void pruneWatches();
    for (const book of titles) if (watchState(book).id) void updateWatch(book);
  }
});
