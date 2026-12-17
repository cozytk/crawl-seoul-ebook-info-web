import { icon, mountPageControls } from './controls.js';
import { readReasons, reasonButton } from './shelf-reason.js';
import { sectionToggle, setDisclosure, setDisclosureGroup } from './disclosure.js';
import { mountSearchHistory } from './search-history.js';
import { loadFilters, saveFilter, OWNER_KEY, scopeKey, shelfOwner } from './shelf-local.js';
import { editionRatings, mountSavedRatings, shelfRatingSummary, shelfRatingViews } from './ratings.js';
import { bookURL, coverURL, displayEdition, displayAuthor, displayBooks, jacket } from './book-display.js';
import { migrateWatchKeys, syncWatch, pruneWatches, newerSnapshot, watchState, WATCH_POLL_MS } from './shelf-watch.js';
import { classifyTitle, isReadingActive, loadShelf, needsDailyCheck, readingStatus, READING_STATES, registerTitles,
  saveShelf, shelfBook, shelfBookKey, shelfWorkKey, SHELF_KEY, updateReadingStatus } from './shelf-model.js';
import { eunpyeongRetryIds, formatCheckedAt, hasSearchResults, readSearchCache, recoverEunpyeongSearch, writeSearchCache } from './search-cache.js';
import { mountListArchive } from './list-archive.js';
import { mountBookPicker } from './book-picker.js';

mountPageControls();
const $ = (selector) => document.querySelector(selector);
mountListArchive();
$('#start-shelf').addEventListener('click', () => {
  $('#shelf-title').focus();
  $('#shelf-title').scrollIntoView({block:'center'});
});
const lanes = [...document.querySelectorAll('[data-category]')];
for (const lane of lanes) {
  const header = lane.querySelector('.shelf-lane-heading');
  const body = document.createElement('div');
  body.id = 'books-' + lane.dataset.category;
  while (header.nextElementSibling) body.append(header.nextElementSibling);
  lane.append(body);
  sectionToggle(header.querySelector('h3'), body, { count: header.querySelector('.shelf-lane-count') });
}

const input = $('#shelf-title');
$('#clear-shelf').addEventListener('click', () => {
  picker.close();
  input.value = '';
  input.focus();
});
const bulk = $('#shelf-titles');
const refresh = $('#shelf-refresh');
const readingFilter = $('#reading-filter');
const readingOptions = [...readingFilter.querySelectorAll('input[type="checkbox"]')];
for (const option of readingOptions) option.checked = option.defaultChecked;
const undo = $('#shelf-undo');
const results = new Map();
const queue = new Map();
const running = new Set();
let savedRatingRecords = {};
let reasons = readReasons();
let titles = loadShelf();
migrateWatchKeys(titles);
let displayedTitles = [...titles];
let displayedScope = shelfOwner();
let removed;
let pauseUntil = 0;
let resumeTimer;
let view = 'all';
const filters = { all: null, available: ['borrowed', 'now', 'mutual'], waiting: ['reserve', 'unavailable', 'check', 'sam'], sam: ['sam'] };

function updateWatch(book) {
  const key = shelfBookKey(book);
  const before = watchState(book);
  return syncWatch(book, results.get(key)).then(state => {
    const previous = results.get(key);
    const snapshot = newerSnapshot(previous, state?.latest);
    if (snapshot !== previous) results.set(key, snapshot);
    const current = state || watchState(book);
    if (snapshot !== previous || before.id !== current.id || before.error !== current.error) render();
  });
}

const mobile = matchMedia('(max-width: 760px)');
const dialog = $('#reading-dialog');
$('#reading-close').append(icon('close'));
$('#reading-close').addEventListener('click', () => dialog.close());
const readingTrigger = $('#reading-trigger');
const changeBar = $('#shelf-change');
let changedKey;
function placeFilter() {
  const activeMenu = document.querySelector('.shelf-book-management[open]');
  if (activeMenu) activeMenu.open = false;
  if (mobile.matches) dialog.querySelector('form').before(readingFilter);
  else {
    dialog.close();
    $('.shelf-index').prepend(readingFilter);
  }
}
mobile.addEventListener('change', placeFilter);
placeFilter();
readingTrigger.addEventListener('click', () => {
  readingTrigger.focus({ preventScroll: true });
  dialog.showModal();
});
dialog.addEventListener('click', event => {
  if (event.target === dialog && event.clientY < dialog.getBoundingClientRect().top) dialog.close();
});
dialog.addEventListener('close', () => {
  if (mobile.matches && $('.catalog-list').getBoundingClientRect().top < 0) $('.catalog-list').scrollIntoView();
});
$('#recent-toggle').addEventListener('click', event => {
  const toggle = event.currentTarget;
  toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
});
for (const option of readingOptions) option.parentElement.append(element('span', 'reading-count'));
for (const preset of ['all', 'planned']) {
  $('#select-' + preset).addEventListener('click', () => {
    for (const option of readingOptions) option.checked = preset === 'all' || option.value === preset;
    saveReadingFilter();
    render();
  });
}
function saveReadingFilter() {
  saveFilter('reading', readingOptions.filter(option => option.checked).map(option => option.value));
}
readingFilter.addEventListener('change', () => { saveReadingFilter(); render(); });

function showChange(message, key) {
  feedback('');
  changeBar.hidden = false;
  changeBar.querySelector('p').textContent = message;
  changedKey = key;
  $('#view-changed').hidden = !key;
  undo.hidden = !!key;
  (key ? $('#view-changed') : undo).focus({ preventScroll: true });
}
$('#dismiss-change').addEventListener('click', () => {
  changeBar.hidden = true;
  (mobile.matches ? readingTrigger : $('#select-all')).focus();
});
function revealBook(key) {
  changeBar.hidden = true;
  const book = titles.find(item => shelfBookKey(item) === key);
  if (!book) return;
  readingOptions.find(input => input.value === readingStatus(book)).checked = true;
  setView('all');
  const row = [...document.querySelectorAll('.shelf-lane:not([hidden]) .shelf-book')].find(row => row.dataset.bookKey === key);
  const section = row?.closest('.shelf-lane');
  section?.querySelector('.shelf-lane-heading button[aria-expanded="false"]')?.click();
  row?.scrollIntoView({ block: 'center' });
  row?.querySelector('.book-title-link').focus({ preventScroll: true });
}
$('#view-changed').addEventListener('click', () => revealBook(changedKey));
document.querySelector('.shelf-filters').addEventListener('click', event => {
  const button = event.target.closest('[data-view]');
  if (!button) return;
  saveFilter('view', button.dataset.view);
  setView(button.dataset.view);
});
function setView(value) {
  view = value;
  for (const option of document.querySelectorAll('[data-view]')) option.setAttribute('aria-pressed', String(option.dataset.view === view));
  render();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function feedback(message) {
  $('#shelf-feedback').textContent = message;
}

function persist(restore) {
  if (displayedScope !== shelfOwner()) {
    updateFromStorage();
    return ' 연결된 책장이 바뀌었어요. 현재 책장에서 다시 시도해 주세요.';
  }
  const saved = saveShelf(titles, displayedTitles, restore);
  if (saved) {
    reasons = readReasons();
    displayedTitles = loadShelf();
    if (JSON.stringify(displayedTitles) !== JSON.stringify(titles)) applyTitles([...displayedTitles]);
  }
  return saved ? '' : ' 브라우저에 저장할 수 없어 이 탭에서만 유지됩니다.';
}

function markReadingStatus(book, status) {
  const key = shelfBookKey(book);
  const index = titles.findIndex(item => shelfBookKey(item) === key);
  if (index < 0 || !Object.hasOwn(READING_STATES, status)) return;
  const previous = titles[index];
  const updated = updateReadingStatus(previous, status);
  titles[index] = updated;
  const notice = persist();
  if (!isReadingActive(updated)) queue.delete(key);
  if (isReadingActive(updated) && !isReadingActive(previous)) enqueue([updated], true);
  else void updateWatch(updated);
  render();
  showChange(`${shelfBook(book).title} · ${READING_STATES[status]}${notice}`, key);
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
  if (update.added) {
    readingOptions.find(input => input.value === 'planned').checked = true;
    setView('all');
    changeBar.hidden = true;
    const latest = shelfBookKey(titles.at(-1));
    const jump = element('button', 'text-button', '담은 책 보기');
    jump.type = 'button';
    jump.addEventListener('click', () => revealBook(latest));
    $('#shelf-feedback').append(' ', jump);
  }
  if (mobile.matches && !update.invalid.length) {
    if (field === bulk) $('#shelf-bulk').open = false;
    $('#shelf-add [type=submit]').focus({ preventScroll: true });
  } else field.focus();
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
  removed = { book, index, reason:reasons.get(key) };
  titles.splice(index, 1);
  queue.delete(key);
  undo.hidden = false;
  render();
  showChange(`${shelfBook(book).title} · 삭제됨${persist()}`);
  void pruneWatches();
}

undo.addEventListener('click', () => {
  if (!removed) return;
  const { book, index } = removed;
  if (!titles.some(item => shelfBookKey(item) === shelfBookKey(book))) {
    titles.splice(index, 0, book);
    feedback(`‘${shelfBook(book).title}’을(를) 다시 담았어요.${persist(removed.reason)}`);
    if (!results.has(shelfBookKey(book))) enqueue([book]);
    else void updateWatch(book);
  }
  removed = null;
  undo.hidden = true;
  revealBook(shelfBookKey(book));
});

function enqueue(items, fresh = false) {
  for (const book of items) {
    if (!isReadingActive(book)) continue;
    const key = shelfBookKey(book);
    if (!running.has(key)) queue.set(key, { book, fresh });
  }
  pump();
}

function applyTitles(items) {
  titles = items;
  const keys = new Set(titles.filter(isReadingActive).map(shelfBookKey));
  for (const key of queue.keys()) if (!keys.has(key)) queue.delete(key);
  enqueue(titles.filter(book => !results.has(shelfBookKey(book))));
}

function pump() {
  clearTimeout(resumeTimer);
  const wait = pauseUntil - Date.now();
  if (wait > 0) {
    // A timer can wake before the wall-clock deadline. Always schedule the remainder.
    resumeTimer = setTimeout(pump, Math.max(wait, 50));
    render();
    return;
  }
  while (running.size < 2 && queue.size) {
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
  let cached;
  if (fresh) params.set('fresh', '1');
  try {
    if (!fresh) {
      const existing = watchState(book);
      const background = (existing.id ? await syncWatch(book) : existing)?.latest;
      if (background) results.set(key, background);
      cached = await readSearchCache(title, Boolean(author));
      if (cached) {
        results.set(key, newerSnapshot({ ...classifyTitle(book, cached.libraryResults), searchedAt: cached.searchedAt }, background));
        if (background?.searchedAt >= cached.searchedAt) return;
        const retryIds = eunpyeongRetryIds(cached);
        if (!retryIds.length) return;
        params.set('providers', retryIds.join(','));
        render();
      } else if (background) return;
    }
    const response = await fetch(`/api/search?${params}`, { signal: AbortSignal.timeout(30000) });
    if (response.status === 429) {
      const delay = Math.max(Number(response.headers.get('retry-after')) || 60, 1) * 1000;
      pauseUntil = Math.max(pauseUntil, Date.now() + delay);
      if (titles.some(item => shelfBookKey(item) === key && isReadingActive(item))) queue.set(key, { book, fresh });
      return;
    }
    if (!response.ok) throw new Error('조회 실패');
    let data = await response.json();
    if (cached) {
      const refreshed = new Map(data.libraryResults.map(provider => [provider.providerId, provider]));
      data.libraryResults = cached.libraryResults.map(provider => refreshed.get(provider.providerId) || provider);
    }
    data = await recoverEunpyeongSearch(title, data, {
      providers: params.get('providers')?.split(','),
      onRetry(_, partial) {
        results.set(key, { ...classifyTitle(book, partial.libraryResults), searchedAt: partial.searchedAt });
        render();
      }
    });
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

function describe(result) {
  if (result.entry) {
    const { book, provider, route } = result.entry;
    const source = book.localLibraryName || provider.providerName;
    const plans = book.subscriptionPlanLabels?.join(' · ');
    const facts = [source, plans, route === 'sam' ? '유료 이용권 필요' : provider.isExternalProvider && !plans ? '구독 필요' : '',
      route === 'visit' ? '방문 대출' : ''];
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

function bookManagement(book, name, links, detail) {
  const menu = element('details', 'shelf-book-management');
  const current = readingStatus(book);
  const summary = element('summary', 'shelf-status-trigger');
  summary.append(element('span','sr-only',READING_STATES[current]),icon('more'));
  summary.dataset.action = 'reading-status';
  summary.setAttribute('aria-label', `${name} 더보기, 독서 상태 ${READING_STATES[current]}`);
  const panel = element('div', 'shelf-book-menu');
  // A floating list above a narrow row can leave half-covered controls tappable.
  // Keep the native desktop disclosure but present the same buttons modally on phones.
  let sheet;
  function closeMenu() {
    if (sheet?.open) sheet.close();
    menu.open = false;
    if (summary.isConnected) summary.focus({ preventScroll: true });
  }
  function showSheet() {
    if (sheet?.open) return;
    summary.setAttribute('aria-haspopup', 'dialog');
    sheet = element('dialog', 'status-sheet');
    sheet.setAttribute('aria-label', name + ' 책 관리');
    const header = element('div', 'dialog-header');
    const dismiss = element('button', 'icon-button');
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', '책 관리 닫기');
    dismiss.append(icon('close'));
    dismiss.addEventListener('click', closeMenu);
    header.append(element('h2', '', '책 관리'), dismiss);
    sheet.append(header, element('p', 'sheet-book', name), panel);
    menu.append(sheet);
    sheet.addEventListener('click', event => {
      if (event.target === sheet && event.clientY < sheet.getBoundingClientRect().top) closeMenu();
    });
    sheet.addEventListener('cancel', event => { event.preventDefault(); closeMenu(); });
    sheet.showModal();
    panel.querySelector('[aria-pressed=true]')?.focus({ preventScroll:true });
  }
  if (mobile.matches) summary.setAttribute('aria-haspopup', 'dialog');
  panel.append(detail,links,element('p','status-caption','독서 상태'));
  links.addEventListener('click', () => closeMenu(), {capture:true});
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', '독서 상태 변경');
  for (const [value, label] of Object.entries(READING_STATES)) {
    const choice = element('button', 'shelf-status-choice', label);
    choice.type = 'button';
    choice.dataset.action = `status-${value}`;
    choice.setAttribute('aria-pressed', String(value === current));
    choice.addEventListener('click', () => {
      closeMenu();
      markReadingStatus(book, value);
    });
    panel.append(choice);
  }
  const removeButton = element('button', 'shelf-menu-remove', '책장에서 삭제');
  removeButton.type = 'button';
  removeButton.dataset.action = 'remove';
  removeButton.setAttribute('aria-label', `${name} 목록에서 삭제`);
  removeButton.addEventListener('click', () => { closeMenu(); remove(book); });
  panel.append(removeButton);
  menu.append(summary, panel);
  summary.addEventListener('click', () => {
    const other = document.querySelector('.shelf-book-management[open]');
    if (other && other !== menu) other.open = false;
  });
  menu.addEventListener('toggle', () => {
    if (!menu.isConnected) return;
    if (!menu.open) {
      if (sheet) {
        sheet.close();
        menu.append(panel);
        sheet.remove();
        sheet = null;
      }
      return;
    }
    if (mobile.matches) return showSheet();
    summary.removeAttribute('aria-haspopup');
    const bounds = summary.getBoundingClientRect();
    const nav = $('.header-actions');
    // Account for a fixed navigation bar at intermediate window sizes.
    const bottom = getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : window.innerHeight;
    const below = bottom - bounds.bottom;
    const above = bounds.top - $('.shelf-results-heading').offsetHeight;
    const opensUp = below < panel.scrollHeight && above > below;
    menu.classList.toggle('opens-up', opensUp);
    panel.style.maxHeight = `${Math.max(90, Math.floor((opensUp ? above : below) - 8))}px`;
  });
  menu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    closeMenu();
  });
  return menu;
}

document.addEventListener('click', event => {
  const openMenu = document.querySelector('.shelf-book-management[open]');
  if (openMenu && !openMenu.contains(event.target)) openMenu.open = false;
});

function renderBook(book, showPaid) {
  const { title, author } = shelfBook(book);
  const key = shelfBookKey(book);
  const row = element('li', 'shelf-book');
  row.dataset.title = title;
  row.dataset.bookKey = key;
  const saved = results.get(key);
  const result = showPaid ? { ...saved, entry: saved.paid } : saved;
  const checksAvailability = isReadingActive(book);
  const waiting = queue.has(key) || running.has(key);
  const sourceBook = result?.entry?.book || saved?.paid?.book;
  const heading = element('h4');
  const titleLink = element('a', 'book-title-link', title);
  titleLink.href = bookURL(book, sourceBook);
  titleLink.dataset.action = 'title';
  heading.append(titleLink);
  const info = element('div', 'shelf-book-info');
  info.append(heading);
  const credit = displayAuthor(book, result?.entry?.book.author);
  const isbn = shelfBook(book).isbn;
  const distinguish = isbn && titles.some(item => shelfBookKey(item) !== key && shelfWorkKey(item) === shelfWorkKey(book));
  const details = [credit, distinguish && 'ISBN ' + isbn].filter(Boolean).join(' · ');
  if (details) info.append(element('p', 'book-credit', details));
  const cover = element('a', 'shelf-cover-link');
  cover.href = titleLink.href;
  cover.tabIndex = -1;
  cover.setAttribute('aria-hidden', 'true');
  cover.append(jacket(title, coverURL(book, sourceBook), 'shelf-cover'));
  row.append(cover, info);
  const pending = pauseUntil > Date.now() ? '잠시 후 다시 확인' : '확인 중…';
  const links = element('div', 'shelf-book-links');
  const actions = element('div', 'shelf-book-actions');
  const name = author ? title + ' · ' + author : title;
  const status = readingStatus(book);
  const short = {read:'읽기',visit:'소장처',mutual:'상호대차',reserve:'예약',sam:'이용권'};
  const detailsBox = element('div','shelf-more-info');
  const incomplete = result?.incomplete || result?.refreshFailed;
  if (checksAvailability) {
    const entry = result?.entry;
    const access = element('p','book-access');
    let label = pending;
    if (entry) {
      const { provider, book:copy, route } = entry;
      label = provider.providerId === 'millie' ? '밀리' : copy.localLibraryName || provider.providerName;
      if (route === 'sam') label += ' · 유료';
      else if (provider.isExternalProvider) label += ' · 구독 필요';
      try {
        const url = new URL(copy.detailURL || provider.searchURL);
        if (['http:', 'https:'].includes(url.protocol)) {
          const link = textLink(short[route] || '보기', url.href, route);
          link.setAttribute('aria-label', title+' '+label+' '+link.textContent+' (새 창)');
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.append(icon('external'));
          actions.append(link);
        }
      } catch { /* A title always leads to the full search. */ }
    } else if (!waiting) {
      label = incomplete || !result ? '확인 필요' : result.identityUnverified ? '판본 확인 필요'
        : result.matched ? '대출·예약 불가' : '일치하는 책 없음';
    }
    if (status !== 'planned') label = READING_STATES[status]+' · '+label;
    access.append(element('span','location-label',label));
    if (waiting && entry) access.append(element('span','check-signal','갱신 중'));
    else if (result?.refreshFailed || (entry && incomplete))
      access.append(element('span','check-signal',result.refreshFailed ? '이전 결과' : '일부 미확인'));
    info.append(access);
    if (result) detailsBox.append(element('p','',describe(result)));
    if (result?.searchedAt) {
      const time = element('time','book-stamp',formatCheckedAt(result.searchedAt)+(result.background ? ' 자동 확인' : ' 확인'));
      time.dateTime = result.searchedAt;
      detailsBox.append(time);
    }
    if (incomplete && !waiting) {
      detailsBox.append(element('p','check-signal',result.refreshFailed ? '새로 확인하지 못해 이전 결과를 표시해요.' : '일부 검색처가 응답하지 않았어요.'));
      const retry = element('button','text-button','다시 확인');
      retry.type = 'button';
      retry.dataset.action = 'retry';
      retry.prepend(icon('refresh'));
      retry.addEventListener('click', () => enqueue([book], true));
      links.append(retry);
    }
  } else info.append(element('p','book-access',READING_STATES[status]));

  const search = textLink('소장처 비교',titleLink.href);
  search.setAttribute('aria-label',name+' 소장처 비교');
  links.append(search);
  const ratings = editionRatings(savedRatingRecords,displayEdition(book,sourceBook));
  const ratingURL = titleLink.href+'#reader-ratings';
  if (ratings.length) detailsBox.append(element('p','score-key','10점 환산 · 괄호에는 리뷰와 짧은평의 합을, 둘 다 없으면 평가 수를 표시해요.'));
  const ratingLink = textLink(ratings.length ? '평점 상세' : '평점 보기',ratingURL);
  ratingLink.dataset.action = ratings.length ? 'rating-detail' : 'ratings';
  ratingLink.setAttribute('aria-label',name+' '+ratingLink.textContent);
  links.append(ratingLink);
  const reason = reasons.get(key)?.text;
  const journal = textLink('독서 기록','/journal.html#shelf');
  journal.dataset.action = 'journal';
  journal.setAttribute('aria-label',name+' 독서 기록');
  journal.addEventListener('click',() => {
    try { sessionStorage.setItem('bookway:selection',JSON.stringify(book)); }
    catch { /* The journal still allows manual selection. */ }
  });
  links.prepend(journal);
  links.prepend(reasonButton(key, name, reason, displayedScope, true));
  actions.append(bookManagement(book, name, links, detailsBox));
  row.append(actions);
  if (reason) row.append(reasonButton(key, name, reason, displayedScope));
  if (ratings.length) row.append(shelfRatingSummary(ratings, key, name, ratingURL));
  return row;
}

const allRatings = $('#toggle-all-ratings');
allRatings.append(icon('fold'));
const ratingToggles = () => document.querySelectorAll('.shelf-rating-summary .section-toggle');
function updateRatingAction() {
  const toggles = [...ratingToggles()].filter(t => !t.closest('.shelf-lane[hidden]'));
  allRatings.hidden = !toggles.length;
  // In a mixed view close the remaining open rows first.
  const anyOpen = toggles.some(t => t.getAttribute('aria-expanded') === 'true');
  allRatings.dataset.next = anyOpen ? 'close' : 'open';
  const label = anyOpen ? '평점 모두 접기' : '평점 모두 펼치기';
  allRatings.setAttribute('aria-label', label);
  allRatings.querySelector('span').textContent = label;
}
allRatings.addEventListener('click', () => {
  setDisclosureGroup(shelfRatingViews, ratingToggles(), allRatings.dataset.next === 'open');
  updateRatingAction();
});
$('.shelf-sections').addEventListener('click', event => {
  const toggle = event.target.closest('[data-action=toggle-ratings]');
  if (!toggle) return;
  // One edition can appear in both the regular results and the SAM lane.
  const key = toggle.closest('.shelf-book').dataset.bookKey;
  for (const other of ratingToggles()) {
    if (other !== toggle && other.closest('.shelf-book').dataset.bookKey === key)
      setDisclosure(other, toggle.getAttribute('aria-expanded') === 'true');
  }
  updateRatingAction();
});

function render() {
  $('#shelf-empty').hidden = titles.length > 0;
  const paused = pauseUntil > Date.now();
  const activeTitles = titles.filter(isReadingActive);
  refresh.disabled = !activeTitles.length || running.size > 0 || queue.size > 0 || paused;
  const selectedStates = new Set(readingOptions.filter(option => option.checked).map(option => option.value));
  const filtered = titles.filter(book => selectedStates.has(readingStatus(book)));
  const activeSelection = filtered.filter(isReadingActive);
  const keys = activeSelection.map(shelfBookKey);
  const checking = keys.some(key => queue.has(key) || running.has(key));
  const finished = keys.filter(key => results.has(key) && !queue.has(key) && !running.has(key)).length;
  displayBooks($('#book-exhibit'), titles, item => {
    const result = results.get(shelfBookKey(item));
    return result?.entry?.book || result?.paid?.book;
  });
  const gallery = $('#book-exhibit');
  const covers = $('.recent-covers');
  if (covers.dataset.books !== gallery.dataset.books) {
    covers.dataset.books = gallery.dataset.books;
    covers.replaceChildren(...Array.from(gallery.querySelectorAll('.display-cover img')).slice(0, 3).map(img => {
      const cover = document.createElement('img');
      cover.alt = '';
      cover.src = img.src;
      cover.onerror = () => cover.remove();
      return cover;
    }));
  }
  const counts = { all: filtered.length, available: filtered.filter(book => readingStatus(book) === 'borrowed').length, waiting: 0, sam: 0 };
  for (const book of activeSelection) {
    const result = results.get(shelfBookKey(book));
    if (filters.available.includes(result?.category)) counts.available++;
    else if (result) counts.waiting++;
    if (result?.paid) counts.sam++;
  }
  for (const option of document.querySelectorAll('[data-view]')) {
    const total = counts[option.dataset.view];
    option.querySelector('.filter-count').textContent = total;
    option.setAttribute('aria-label', `${option.firstChild.textContent.trim()} ${total}권`);
  }
  const stateCounts = {};
  for (const book of titles) {
    const status = readingStatus(book);
    stateCounts[status] = (stateCounts[status] || 0) + 1;
  }
  for (const option of readingOptions) option.nextElementSibling.textContent = stateCounts[option.value] || 0;
  const selected = [...selectedStates];
  readingTrigger.textContent = selected.length === readingOptions.length ? '모든 상태'
    : selected.length === 1 ? READING_STATES[selected[0]] : selected.length ? `상태 ${selected.length}개` : '상태 선택';
  readingTrigger.prepend(icon('filter'));
  readingTrigger.setAttribute('aria-label', '독서 상태 · ' + readingTrigger.textContent);
  dialog.querySelector('form button').textContent = `${counts[view]}권 보기`;
  $('#shelf-count').textContent = `${counts[view]}권`;
  $('#filter-empty').hidden = !titles.length || counts[view] > 0;
  $('#filter-empty-message').textContent = !selectedStates.size ? '독서 상태를 하나 이상 선택해 주세요.'
    : checking ? '책을 확인하고 있어요. 결과가 도착하면 여기에 표시합니다.' : '선택한 조건에 해당하는 책이 없어요.';
  const count = keys.filter(key => results.get(key)?.category === 'check').length;
  const message = checking && paused ? '검색 요청이 많아 잠시 멈췄어요. 잠시 후 자동으로 이어집니다.'
    : checking ? `${finished}/${keys.length}권 조회 완료`
      : count ? `${finished}권 조회 완료 · ${count}권 확인 필요` : keys.length ? `${finished}권 조회 완료` : '';
  const progress = $('#shelf-progress');
  if (progress.textContent !== message) progress.textContent = message;
  progress.classList.toggle('sr-only', !checking && !count);
  const active = document.activeElement;
  const focusedBook = active?.closest('.shelf-book')?.dataset.bookKey;
  const focusedCategory = active?.closest('[data-category]')?.dataset.category;
  const focusedAction = active?.dataset.action;
  const openMenu = document.querySelector('.shelf-book-management[open]');
  const openBook = openMenu?.closest('.shelf-book')?.dataset.bookKey;
  const openCategory = openMenu?.closest('[data-category]')?.dataset.category;
  let replacement;
  for (const lane of lanes) {
    const category = lane.dataset.category;
    const showPaid = category === 'sam';
    const items = filtered.filter(book => {
      if (!isReadingActive(book)) {
        const status = readingStatus(book);
        return category === (['read', 'stopped'].includes(status) ? 'archived' : status);
      }
      const result = results.get(shelfBookKey(book));
      if (view === 'waiting' && !result) return false;
      return showPaid ? result?.paid && (view !== 'waiting' || result.category === 'sam') : (result?.category || 'check') === category;
    });
    if (category === 'check') {
      const pending = items.filter(book => running.has(shelfBookKey(book)) || queue.has(shelfBookKey(book))).length;
      $('#check-label').textContent = pending === items.length ? '확인 중' : pending ? '확인 중 · 다시 확인' : '확인 필요';
    }
    lane.hidden = Boolean(filters[view] && !filters[view].includes(category)) || !items.length;
    lane.querySelector('.shelf-lane-count').textContent = `${items.length}권`;
    const list = lane.querySelector('ul');
    if (items.length) {
      const rows = items.map(book => renderBook(book, showPaid));
      list.replaceChildren(...rows);
      if (!lane.hidden && openBook && category === openCategory) {
        const replacementMenu = rows.find(row => row.dataset.bookKey === openBook)?.querySelector('.shelf-book-management');
        if (replacementMenu) replacementMenu.open = true;
      }
      const focusedRow = rows.find(row => row.dataset.bookKey === focusedBook);
      if (!lane.hidden && !list.parentElement.hidden && focusedRow && (!replacement || focusedCategory === category)) replacement = (
        [...focusedRow.querySelectorAll('[data-action]')].find((action) => action.dataset.action === focusedAction) ||
        focusedRow.querySelector('[data-action="title"]')
      );
    } else {
      list.replaceChildren();
    }
  }
  updateRatingAction();
  const watches = activeSelection.map(watchState);
  const watched = watches.filter(state => state.id && !state.error).length;
  const failures = watches.filter(state => state.error).length;
  $('#watch-status').classList.toggle('sr-only', !failures);
  $('#watch-status').textContent = [watched ? `자동 확인 ${watched}권` : '',
    failures ? `자동 확인 대기 ${failures}권` : ''
  ].filter(Boolean).join(' ／ ');
  if (replacement) replacement.focus({ preventScroll: true });
  else if (focusedAction === 'reading-status') (mobile.matches ? readingTrigger : readingOptions[0]).focus({ preventScroll: true });
}

$('#show-all-books').addEventListener('click', () => {
  for (const option of readingOptions) option.checked = true;
  saveReadingFilter();
  const all = document.querySelector('[data-view="all"]');
  all.click();
  all.focus();
});
refresh.addEventListener('click', () => enqueue(titles, true));
let lastFilterSignature;
function restoreFilters() {
  const prefs = loadFilters();
  const signature = JSON.stringify([shelfOwner(), prefs]);
  if (signature === lastFilterSignature) return;
  lastFilterSignature = signature;
  for (const input of readingOptions) input.checked = prefs.reading ? prefs.reading.value.includes(input.value) : input.defaultChecked;
  view = prefs.view?.value || 'all';
  for (const tab of document.querySelectorAll('[data-view]')) tab.setAttribute('aria-pressed', String(view === tab.dataset.view));
}
function updateFromStorage() {
  reasons = readReasons();
  const next = loadShelf();
  restoreFilters();
  if (displayedScope !== shelfOwner()) {
    displayedScope = shelfOwner();
    removed = null;
    changeBar.hidden = true;
  }
  if (JSON.stringify(displayedTitles) !== JSON.stringify(next)) {
    displayedTitles = [...next];
    applyTitles(next);
    reconcileWatches();
  }
  render();
}
window.addEventListener('shelf-updated', updateFromStorage);
window.addEventListener('storage', event => {
  if (event.key === SHELF_KEY || event.key === OWNER_KEY || event.key === scopeKey(shelfOwner())) updateFromStorage();
});
window.addEventListener('pageshow', event => { if (event.persisted) updateFromStorage(); });
restoreFilters();
mountSearchHistory({ shelf:true, update() {}, open(book) { location.assign(bookURL(book)); } });

function reconcileWatches() {
  if (document.hidden) return;
  void pruneWatches();
  for (const book of titles) {
    const result = results.get(shelfBookKey(book));
    const watch = watchState(book);
    if (watch.id || watch.error || (isReadingActive(book) && result && needsDailyCheck(result))) void updateWatch(book);
  }
}

enqueue(titles);
reconcileWatches();
document.addEventListener('visibilitychange', reconcileWatches);
window.addEventListener('online', reconcileWatches);
setInterval(reconcileWatches, WATCH_POLL_MS);

mountSavedRatings(document.getElementById('saved-ratings'), records => {
  savedRatingRecords = records;
  render();
});
