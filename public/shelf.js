import './session-update.js?v=6';
import { connectJournal } from './journal-link.js';
import { icon, mountPageControls } from './controls.js';
import { readReasons, reasonButton } from './shelf-reason.js';
import { sectionToggle, setDisclosureGroup } from './disclosure.js';
import { mountSearchHistory } from './search-history.js';
import { loadFilters, saveFilter, OWNER_KEY, scopeKey, shelfOwner } from './shelf-local.js';
import { editionRatings, mountSavedRatings, shelfRatingSummary, shelfRatingViews } from './ratings.js?v=6';
import { due as ratingsDue, lookupRatings, ratingKey, sites } from './rating-cache.js?v=6';
import { bookURL, coverURL, displayEdition, displayAuthor, displayBooks, jacket } from './book-display.js';
import { migrateWatchKeys, syncWatch, pruneWatches, newerSnapshot, watchState, WATCH_POLL_MS } from './shelf-watch.js';
import { isReadingActive, loadShelf, needsDailyCheck, READING_STATES, registerTitles,
  saveShelf, shelfBook, shelfBookKey, shelfLookupTitle, shelfWorkKey, SHELF_KEY, updateReadingStatus } from './shelf-model.js';
import { formatCheckedAt, readSearchCache, writeSearchCache } from './search-cache.js';
import { openJournal, snapshot } from './journal-store.js';
import { MAX_REQUESTS, groups, projectedStates, displayState, immediate, due, failed, observation,
  storedResult, storeResult } from './shelf-availability.js';
import { mountListArchive } from './list-archive.js';
import { mountBookPicker } from './book-picker.js';

mountPageControls();
const $ = (selector) => document.querySelector(selector);
mountListArchive();
$('#start-shelf').addEventListener('click', () => {
  openPanel('find');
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
const running = new Map();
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
let journalStates = new Map();
const plannedKey = () => 'bookway:explicit-planned:'+JSON.stringify(displayedScope);
function readOverrides() {
  try { return new Set(JSON.parse(localStorage.getItem(plannedKey())) || []); }
  catch { return new Set(); }
}
let manualPlanned = readOverrides();
const statusFor = book => displayState(book,journalStates,manualPlanned);
const checkable = book => isReadingActive(book) && !['paused','read','stopped'].includes(statusFor(book));
async function readLocalStates() {
  let db;
  try {
    db = await openJournal();
    return projectedStates(titles,(await snapshot(db)).file.books);
  } catch { return new Map(); }
  finally { db?.close(); }
}
document.querySelector('.reading-groups').addEventListener('click',event=>{
  const button = event.target.closest('[data-group]');
  if (!button) return;
  const selected = groups[button.dataset.group];
  for (const input of readingOptions) input.checked = selected.includes(input.value);
  saveReadingFilter();
  saveFilter('view','all');
  setView('all');
});

function updateWatch(book) {
  const key = shelfBookKey(book);
  const scope = displayedScope;
  const before = watchState(book);
  return syncWatch(book, results.get(key)).then(state => {
    if (scope !== displayedScope || !titles.some(b=>shelfBookKey(b)===key)) return;
    const previous = results.get(key);
    const remote = state?.latest;
    const snapshot = remote?.incomplete || remote?.refreshFailed ? previous : newerSnapshot(previous, remote);
    if (snapshot !== previous) {
      results.set(key,{ ...snapshot,origin:'saved' });
      storeResult(scope,book,results.get(key));
    }
    const current = state || watchState(book);
    if (snapshot !== previous || before.id !== current.id || before.error !== current.error) render();
  });
}

const mobile = matchMedia('(max-width: 760px)');
const dialog = $('#reading-dialog');
const smallScreen = matchMedia('(max-width:376px)');
const accessFilter = $('.shelf-filters');
function placeAccessFilter() {
  if (smallScreen.matches) dialog.querySelector('form').before(accessFilter);
  else $('.shelf-display-tools').before(accessFilter);
}
smallScreen.addEventListener('change',placeAccessFilter);
placeAccessFilter();
$('#reading-close').append(icon('close'));
$('#reading-close').addEventListener('click', () => dialog.close());
const readingTrigger = $('#reading-trigger');
const changeBar = $('#shelf-change');
const quickBar = $('.compare-bar');
const toggleRatings = $('#toggle-all-ratings');
const toggleHome = toggleRatings.parentElement;
const panels = ['check','find','tools'];
function openPanel(name) {
  for (const id of panels) {
    $('#'+id+'-toggle').setAttribute('aria-expanded', String(id === name));
    document.body.classList.toggle('show-'+id,id === name);
  }
  if (name === 'find') input.focus();
}
$('#check-toggle').prepend(icon('refresh'));
$('#tools-toggle').append(icon('more'));
for (const id of panels) {
  const button = $('#'+id+'-toggle');
  button.addEventListener('click', () => openPanel(button.getAttribute('aria-expanded') === 'true' ? null : id));
}
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.key !== 'Escape' || event.target.closest('dialog') || document.querySelector('dialog[open]')) return;
  const trigger = quickBar.querySelector('[aria-expanded=true]');
  if (trigger) { openPanel(null); trigger.focus(); }
});
$('.skip-link').addEventListener('click', () => openPanel('find'));
function positionTools() {
  if (mobile.matches) {
    $('#tools-toggle').before(readingTrigger);
    if (!smallScreen.matches) accessFilter.after(toggleRatings);
    else toggleHome.append(toggleRatings);
  } else {
    openPanel(null);
    changeBar.before(toggleRatings,readingTrigger);
  }
}
mobile.addEventListener('change',positionTools);
smallScreen.addEventListener('change',positionTools);
positionTools();
let changedKey;
function placeFilter() {
  const activeMenu = document.querySelector('.shelf-book-management[open]');
  if (activeMenu) activeMenu.open = false;
  if (mobile.matches) dialog.querySelector(smallScreen.matches ? '.shelf-filters' : 'form').before(readingFilter);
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
  readingOptions.find(input => input.value === statusFor(book)).checked = true;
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
  if (status === 'planned') manualPlanned.add(key);
  else manualPlanned.delete(key);
  try { localStorage.setItem(plannedKey(),JSON.stringify([...manualPlanned])); } catch { /* This tab only */ }
  const notice = persist();
  if (!checkable(updated)) queue.delete(key);
  if (checkable(updated) && !isReadingActive(previous)) enqueue([updated], true);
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

function enqueue(items, manual = false) {
  for (const book of items) {
    if (!checkable(book)) continue;
    const key = shelfBookKey(book);
    if (running.has(key) || queue.has(key)) continue;
    if (manual || due(results.get(key))) {
      const prior = results.get(key);
      if (prior?.searchedAt) results.set(key,{ ...prior,origin:'saved' });
      queue.set(key, { book, manual });
    }
  }
  pump();
}

function applyTitles(items) {
  titles = items;
  const keys = new Set(titles.filter(checkable).map(shelfBookKey));
  for (const key of queue.keys()) if (!keys.has(key)) queue.delete(key);
  for (const [key,controller] of running) if (!keys.has(key)) controller.abort();
  void restoreAndCheck();
}

function pump() {
  clearTimeout(resumeTimer);
  if (document.hidden || !navigator.onLine || restoring) return render();
  const wait = pauseUntil - Date.now();
  if (wait > 0) {
    resumeTimer = setTimeout(pump, Math.max(wait, 50));
    return render();
  }
  while (running.size < MAX_REQUESTS && queue.size) {
    const [key, job] = queue.entries().next().value;
    queue.delete(key);
    const controller = new AbortController();
    running.set(key,controller);
    void lookup(key,job,controller).finally(() => {
      if (running.get(key) !== controller) return;
      running.delete(key);
      pump();
    });
  }
  render();
}

async function lookup(key,job,controller) {
  const {book,manual} = job;
  const title = shelfLookupTitle(book);
  const scope = displayedScope;
  const previous = results.get(key);
  const params = new URLSearchParams({ q:title });
  // Explicit checks must never refresh ratings, subscriptions, watches or saved books.
  if (manual) params.set('scope','loans');
  if (manual || previous) params.set('fresh','1');
  const active = () => running.get(key) === controller && scope === displayedScope &&
    titles.some(item=>shelfBookKey(item)===key && checkable(item));
  try {
    const response = await fetch('/api/search?'+params, {
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]),cache:'no-store'
    });
    if (!active() || controller.signal.aborted) return;
    if (response.status === 429) {
      const delay = Math.max(Number(response.headers.get('retry-after')) || 60, 1) * 1000;
      pauseUntil = Math.max(pauseUntil, Date.now()+delay);
      if (!job.retried) queue.set(key,{...job,retried:true});
      results.set(key,failed(results.get(key),'limited',Date.now(),delay));
    } else {
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!active() || controller.signal.aborted) return;
      const current = results.get(key);
      const next = observation(book,data,current);
      if (manual && current?.paid && !next.paid) next.paid = current.paid;
      results.set(key,next);
      if (!manual && !next.refreshFailed && next.origin !== 'cache') {
        void writeSearchCache(title,{ ...data,searchedAt:next.searchedAt });
        void updateWatch(book);
      }
    }
  } catch {
    if (!active()) return;
    results.set(key,failed(results.get(key),controller.signal.aborted ? 'interrupted' : 'failed'));
  }
  storeResult(scope,book,results.get(key));
}

let restoring = true, generation = 0;
async function restoreAndCheck() {
  const turn = ++generation;
  restoring = true;
  const states = readLocalStates();
  const batch = new Map();
  // Read the old IndexedDB search cache concurrently, then publish once.
  await Promise.all(titles.map(async book=>{
    const key = shelfBookKey(book);
    const {author} = shelfBook(book);
    const local = results.get(key) || storedResult(displayedScope,book);
    let best = local;
    if (!local && checkable(book)) {
      const legacy = await readSearchCache(shelfLookupTitle(book),Boolean(author));
      if (legacy?.libraryResults?.length) {
        best = { ...observation(book,legacy),origin:'saved' };
        if (!best.searchedAt) best.retryAt = 0;
      }
    }
    const remote = watchState(book).latest;
    if (remote && !remote.incomplete && !remote.refreshFailed && newerSnapshot(best,remote) === remote)
      best = { ...remote,origin:'saved' };
    if (best) batch.set(key,{book,best,save:best !== local && best.searchedAt});
  }));
  const localStates = await states;
  if (turn !== generation) return;
  journalStates = localStates;
  for (const [key,{book,best,save}] of batch) {
    if (save) storeResult(displayedScope,book,best);
    results.set(key,newerSnapshot(best,results.get(key)));
  }
  restoring = false;
  checkDue(true);
  reconcileWatches();
}

function checkDue(restored = false) {
  if (restoring || document.hidden || !navigator.onLine) {
    if (restored) render();
    return;
  }
  const pending = titles.filter(book=>{
    const key = shelfBookKey(book);
    return checkable(book) && !running.has(key) && !queue.has(key) && due(results.get(key));
  });
  if (!pending.length && !restored) return;
  const priority = b=>Number(immediate(results.get(shelfBookKey(b))));
  enqueue(pending.sort((a,b)=>priority(a)-priority(b)));
}

function interrupt() {
  queue.clear();
  clearTimeout(resumeTimer);
  for (const [key,controller] of running) {
    const book = titles.find(value=>shelfBookKey(value)===key);
    if (book) {
      const last = failed(results.get(key),'interrupted');
      results.set(key,last);
      storeResult(displayedScope,book,last);
    }
    controller.abort();
  }
  running.clear();
  for (const [key,result] of results) results.set(key,{ ...result,origin:'saved' });
  render();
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
  const current = statusFor(book);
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

// Recompute from the visible shelf after filters, sync and navigation settle.
// Do not prefetch the rest of a large library or send shelf data to history sync.
const candidates = new WeakMap();
const loading = new Map();
const cooldown = new Map();
let scan;
function scheduleRatings() {
  if (!scan && !document.hidden && navigator.onLine) scan = setTimeout(checkVisible,300);
}
function stopRatings() {
  clearTimeout(scan);
  scan = null;
  for (const active of loading.values()) active.abort();
}
function checkVisible() {
  scan = null;
  if (document.hidden || !navigator.onLine) return;
  for (const row of document.querySelectorAll('.shelf-book')) {
    if (loading.size >= 2) break;
    const candidate = candidates.get(row);
    if (!candidate || row.querySelector('.shelf-rating-list[hidden]')) continue;
    const {key,title,edition} = candidate;
    if (loading.has(key) || cooldown.get(key) > Date.now() || !ratingsDue(savedRatingRecords[key])) continue;
    const rect = row.getBoundingClientRect();
    if (!rect.height || rect.top >= innerHeight || rect.bottom <= 0) continue;
    const current = new AbortController();
    loading.set(key,current);
    drawScores(row);
    void lookupRatings(title,edition,{signal:current.signal}).then(() => {
      // Also bound retries if localStorage is full or unavailable.
      cooldown.set(key,Date.now()+600000);
    }).catch(() => {
      if (!current.signal.aborted) cooldown.set(key,Date.now()+60000);
    }).finally(() => {
      loading.delete(key);
      for (const active of document.querySelectorAll('.shelf-book')) if (candidates.get(active)?.key === key) drawScores(active);
      scheduleRatings();
    });
  }
}
window.addEventListener('scroll',() => {
  clearTimeout(scan);
  scan = null;
  scheduleRatings();
},{passive:true});
$('.shelf-sections').addEventListener('click',scheduleRatings);
for (const event of ['resize','online','pageshow']) window.addEventListener(event,scheduleRatings,{passive:true});
for (const event of ['offline','pagehide']) window.addEventListener(event,stopRatings);
document.addEventListener('visibilitychange',() => document.hidden ? stopRatings() : scheduleRatings());
setInterval(scheduleRatings,60000);

function renderBook(book, showPaid) {
  const { title, author } = shelfBook(book);
  const key = shelfBookKey(book);
  const row = element('li', 'shelf-book');
  row.dataset.title = title;
  row.dataset.bookKey = key;
  const saved = results.get(key);
  const result = showPaid ? { ...saved, entry: saved.paid } : saved;
  const checksAvailability = checkable(book);
  const waiting = running.has(key);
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
  const pending = waiting ? '확인 중…' : '미확인';
  const links = element('div', 'shelf-book-links');
  const actions = element('div', 'shelf-book-actions');
  const name = author ? title + ' · ' + author : title;
  const status = statusFor(book);
  const short = {read:'읽기',visit:'소장처',mutual:'상호대차',reserve:'예약',sam:'이용권'};
  const detailsBox = element('div','shelf-more-info');
  const incomplete = result?.incomplete || result?.refreshFailed;
  if (checksAvailability) {
    const entry = result?.entry;
    const access = element('p','book-access');
    let label = pending;
    if (entry) {
      const { provider, book:copy, route } = entry;
      label = provider.providerId === 'millie' ? '밀리의 서재' : copy.localLibraryName || provider.providerName;
      if (route === 'sam') label += ' · 유료';
      else if (provider.isExternalProvider && provider.providerId !== 'millie') label += ' · 구독 필요';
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
    } else if (result || !waiting) {
      label = !result ? '미확인' : !result.searchedAt && incomplete ? '미확인 · 재시도' : result.identityUnverified ? '판본 확인 필요'
        : result.matched ? '대출·예약 불가' : '일치하는 책 없음';
    }
    if (status !== 'planned') label = READING_STATES[status]+' · '+label;
    access.append(element('span','location-label',label));
    if (waiting && result) access.append(element('span','check-signal','확인 중'));
    else if (result?.refreshFailed || (entry && incomplete))
      access.append(element('span','check-signal',result.searchedAt ? '이전 결과' : '일부 미확인'));
    info.append(access);
    if (result) detailsBox.append(element('p','',describe(result)));
    const stamp = result?.searchedAt || result?.attemptedAt;
    if (stamp) {
      const source = result.searchedAt ? ({ saved:'저장 결과',cache:'캐시',mixed:'새 확인 · 일부 캐시',live:'새 확인' }[result.origin] || '저장 결과') : '일부 응답';
      const time = element('time','book-stamp',source+' · '+formatCheckedAt(stamp));
      time.dateTime = stamp;
      detailsBox.append(time);
    }
    if (incomplete) detailsBox.append(element('p','check-signal',result.searchedAt ?
      '새 확인이 끝나지 않아 지난 결과를 표시해요.' : '모든 검색처의 응답을 확인하지 못했어요.'));
    const retry = element('button','text-button', incomplete ? '이 책 다시 확인' : '이 책 대출·예약 확인');
    retry.type = 'button';
    retry.dataset.action = 'retry';
    retry.disabled = waiting || queue.has(key) || pauseUntil > Date.now() || !navigator.onLine;
    retry.setAttribute('aria-label',name+' 한 권의 도서관 대출·예약 다시 확인');
    retry.prepend(icon('refresh'));
    retry.addEventListener('click', () => enqueue([book], true));
    links.append(retry);
  } else info.append(element('p','book-access',READING_STATES[status]));

  const search = textLink('소장처 비교',titleLink.href);
  search.setAttribute('aria-label',name+' 소장처 비교');
  links.append(search);
  const edition = displayEdition(book,sourceBook);
  const lookupKey = ratingKey(title,edition);
  const ratingURL = titleLink.href+'#reader-ratings';
  const ratingLink = textLink('평점 보기',ratingURL);
  links.append(ratingLink);
  const candidate = {title,edition,key:lookupKey,name,ratingURL,ratingLink};
  if (edition.isbn || edition.author) candidates.set(row,candidate);
  if (candidates.has(row)) detailsBox.append(element('p','score-key','10점 기준 · 괄호는 평가 수, 글은 리뷰·짧은평 수입니다. 왓챠는 등록 도서 기준입니다.'));
  const reason = reasons.get(key)?.text;
  const journal = textLink('독서 기록','/journal.html');
  journal.dataset.action = 'journal';
  journal.setAttribute('aria-label',name+' 독서 기록');
  connectJournal(journal,() => ({ shelf:book }));
  links.prepend(journal);
  links.prepend(reasonButton(key, name, reason, displayedScope, true));
  actions.append(bookManagement(book, name, links, detailsBox));
  row.append(actions);
  if (reason) row.append(reasonButton(key, name, reason, displayedScope));
  if (candidates.has(row)) drawScores(row);
  else {
    ratingLink.dataset.action = 'ratings';
    ratingLink.setAttribute('aria-label',name+' 평점 보기');
    const lookup = textLink('평점 조회',ratingURL);
    lookup.classList.add('rating-lookup');
    lookup.setAttribute('aria-label',name+' 평점 조회');
    row.append(lookup);
  }
  return row;
}

function drawScores(row) {
  const {key,edition,name,ratingURL,ratingLink} = candidates.get(row);
  const snapshot = savedRatingRecords[key];
  const ratings = editionRatings(savedRatingRecords,edition);
  const states = snapshot?.version === 2 ? {...snapshot.data?.statuses} : {};
  if (snapshot?.version === 2 && Array.isArray(snapshot.data?.ratings)) {
    for (const old of snapshot.data.ratings) if (old.rating_count === 0) states[old.platform] = 'unrated';
  }
  if (loading.has(key)) {
    for (const id of Object.keys(sites)) states[id] ??= 'pending';
  }
  ratingLink.textContent = ratings.length ? '평점 상세' : '평점 보기';
  ratingLink.dataset.action = ratings.length ? 'rating-detail' : 'ratings';
  ratingLink.setAttribute('aria-label',name+' '+ratingLink.textContent);
  const old = row.querySelector('.shelf-rating-summary');
  const action = old?.contains(document.activeElement) && document.activeElement.dataset.action;
  const summary = shelfRatingSummary(ratings,row.dataset.bookKey,name,ratingURL,states);
  if (old) old.replaceWith(summary);
  else row.append(summary);
  if (action) summary.querySelector('[data-action="'+action+'"]')?.focus({preventScroll:true});
}

const allRatings = $('#toggle-all-ratings');
allRatings.append(icon('fold'));
const ratingToggles = () => document.querySelectorAll('.shelf-rating-summary .section-toggle');
function updateRatingAction() {
  scheduleRatings();
  const toggles = [...ratingToggles()].filter(t => !t.closest('.shelf-lane[hidden]'));
  allRatings.hidden = !toggles.length;
  // In a mixed view close the remaining open rows first.
  const anyOpen = toggles.some(t => t.getAttribute('aria-expanded') === 'true');
  allRatings.dataset.next = anyOpen ? 'close' : 'open';
  const label = anyOpen ? '평점 모두 접기' : '평점 모두 펼치기';
  allRatings.setAttribute('aria-label', label);
  allRatings.querySelector('span').textContent = label;
  allRatings.setAttribute('aria-expanded',String(anyOpen));
}
allRatings.addEventListener('click', () => {
  setDisclosureGroup(shelfRatingViews, ratingToggles(), allRatings.dataset.next === 'open');
  updateRatingAction();
});
$('.shelf-sections').addEventListener('click', event => {
  const toggle = event.target.closest('[data-action=toggle-ratings]');
  if (!toggle) return;
  updateRatingAction();
});

function shelfSelection() {
  const selected = readingOptions.filter(input=>input.checked).map(input=>input.value);
  const filtered = titles.filter(book=>selected.includes(statusFor(book)));
  const matches = (book,mode) => {
    const result = results.get(shelfBookKey(book));
    if (mode === 'all') return true;
    if (!checkable(book)) return mode === 'available' && statusFor(book) === 'borrowed';
    if (mode === 'sam') return Boolean(result?.paid);
    if (mode === 'available') return result?.category === 'now';
    return result?.category !== 'now';
  };
  const visible = filtered.filter(book=>matches(book,view));
  return { selected, filtered, matches, visible, targets:visible.filter(checkable) };
}
const shortDate = new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function renderFilters() {
  const {selected,filtered,matches,visible,targets} = shelfSelection();
  const histogram = {};
  for (const book of titles) {
    const status = statusFor(book);
    histogram[status] = (histogram[status] || 0)+1;
  }
  for (const button of document.querySelectorAll('[data-group]')) {
    const states = groups[button.dataset.group];
    const count = states.reduce((sum,key)=>sum+(histogram[key] || 0),0);
    button.querySelector('span').textContent = count;
    button.setAttribute('aria-label',button.firstChild.textContent.trim()+' '+count+'권');
    button.setAttribute('aria-pressed',String(selected.length===states.length && states.every(s=>selected.includes(s))));
  }
  for (const option of document.querySelectorAll('[data-view]')) {
    const total = filtered.filter(book=>matches(book,option.dataset.view)).length;
    option.querySelector('.filter-count').textContent = total;
    option.setAttribute('aria-label',option.firstChild.textContent.trim()+' '+total+'권');
  }
  for (const option of readingOptions) option.nextElementSibling.textContent = histogram[option.value] || 0;
  readingTrigger.textContent = selected.length === readingOptions.length ? '모든 상태'
    : selected.length === 1 ? READING_STATES[selected[0]] : selected.length ? '상태 '+selected.length+'개' : '상태 선택';
  readingTrigger.prepend(icon('filter'));
  readingTrigger.setAttribute('aria-label', '독서 상태 · ' + readingTrigger.textContent);
  dialog.querySelector('form button').textContent = visible.length+'권 보기';
  $('#shelf-count').textContent = visible.length+'권';
  $('#filter-empty').hidden = !titles.length || Boolean(visible.length);
  $('#filter-empty-message').textContent = !selected.length ? '독서 상태를 하나 이상 선택해 주세요.' : '선택한 조건에 해당하는 책이 없어요.';
  const keys = targets.map(shelfBookKey);
  const checking = keys.filter(key=>running.has(key)).length;
  const waiting = keys.some(key=>queue.has(key));
  const records = keys.map(key=>results.get(key));
  const complete = records.filter(result=>result?.searchedAt);
  const latest = complete.map(result=>result.searchedAt).sort().at(-1);
  const live = complete.filter(result=>['live','mixed'].includes(result.origin)).length;
  const cached = complete.filter(result=>result.origin === 'cache').length;
  const errors = records.filter(result=>result?.refreshFailed).length;
  const pieces = [];
  if (restoring) pieces.push('저장 결과 여는 중');
  else if (keys.length) {
    pieces.push('확인 '+complete.length+'/'+keys.length+'권');
    if (live) pieces.push('새 확인 '+live);
    if (cached) pieces.push('캐시 '+cached);
    if (!live && !cached && complete.length) pieces.push('저장 결과');
    if (!navigator.onLine) pieces.push('오프라인');
    else if (pauseUntil > Date.now()) pieces.push('잠시 후 재시도');
    else if (checking) pieces.push(checking+'권 확인 중');
    else if (errors) pieces.push('재시도 '+errors);
  } else pieces.push('대출 조회 대상 없음');
  const message = pieces.join(' · ');
  const label = errors ? '오류 '+errors : checking ? complete.length+'/'+keys.length+' 확인 중' : latest ? formatCheckedAt(latest).slice(-5) : '갱신';
  $('#check-toggle span').textContent = label;
  $('#check-toggle').setAttribute('aria-label','대출·예약 갱신 현황 · '+message);
  $('#check-toggle').classList.toggle('check-errors',Boolean(errors));
  const progress = $('#shelf-progress');
  if (progress.textContent !== message) progress.textContent = message;
  const lastCheck = $('#last-check');
  lastCheck.textContent = latest ? '최근 성공 '+shortDate.format(new Date(latest)) : '확인 주기와 범위';
  lastCheck.dataset.time = latest || '';
  refresh.disabled = restoring || !keys.length || Boolean(checking || waiting) || pauseUntil>Date.now() || !navigator.onLine;
  refresh.querySelector('span').textContent = '이 목록 '+keys.length+'권';
  refresh.setAttribute('aria-label','현재 필터 '+keys.length+'권 도서관 대출·예약 새로 확인');
  return { visible, targets };
}


function render() {
  $('#shelf-empty').hidden = titles.length > 0;
  const { visible:filtered, targets:activeSelection } = renderFilters();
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
      if (!checkable(book)) {
        const status = statusFor(book);
        return category === (['read', 'stopped'].includes(status) ? 'archived' : status);
      }
      const result = results.get(shelfBookKey(book));
      if (view === 'sam') return showPaid;
      // A paid option can co-exist with another route. Keep one visible row.
      return (result?.category || 'check') === category;
    });
    if (category === 'check') {
      const pending = items.filter(book => running.has(shelfBookKey(book))).length;
      $('#check-label').textContent = pending === items.length ? '확인 중' : pending ? '확인 중 · 다시 확인' : '확인 필요';
    }
    lane.hidden = !items.length;
    lane.querySelector('.shelf-lane-count').textContent = `${items.length}권`;
    const list = lane.querySelector('ul');
    if (items.length) {
      const rows = items.map(book=>renderBook(book,showPaid));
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
  (smallScreen.matches ? readingTrigger : all).focus();
});
refresh.addEventListener('click', () => {
  if (!refresh.disabled) enqueue(shelfSelection().targets,true);
});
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
    interrupt();
    results.clear();
    displayedScope = shelfOwner();
    manualPlanned = readOverrides();
    journalStates.clear();
    displayedTitles = null;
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
function resume() {
  if (document.hidden) return;
  updateFromStorage();
  if (!restoring) void restoreAndCheck();
}
window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
window.addEventListener('pagehide',interrupt);
restoreFilters();
mountSearchHistory({ shelf:true, update() {}, open(book) { location.assign(bookURL(book)); } });

function reconcileWatches() {
  if (document.hidden || restoring || !navigator.onLine) return;
  void pruneWatches();
  for (const book of titles) {
    const result = results.get(shelfBookKey(book));
    const watch = watchState(book);
    if (watch.id || watch.error || (checkable(book) && result?.searchedAt && needsDailyCheck(result))) void updateWatch(book);
  }
}

void restoreAndCheck();
document.addEventListener('visibilitychange', () => document.hidden ? interrupt() : resume());
window.addEventListener('online',resume);
window.addEventListener('offline',interrupt);
setInterval(checkDue,60_000);
setInterval(reconcileWatches, WATCH_POLL_MS);

mountSavedRatings(document.getElementById('saved-ratings'), records => {
  const previous = savedRatingRecords;
  savedRatingRecords = records;
  // Swap just the affected score column. Leave open menus, notes, scroll
  // position, cover images and other books untouched while results stream in.
  for (const row of document.querySelectorAll('.shelf-book')) {
    const candidate = candidates.get(row);
    if (!candidate) continue;
    const {key} = candidate;
    if (JSON.stringify(previous[key]) !== JSON.stringify(records[key])) drawScores(row);
  }
  updateRatingAction();
});
