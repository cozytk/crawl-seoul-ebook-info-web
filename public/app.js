import './session-update.js?v=6';
import { connectJournal } from './journal-link.js';
import { icon, mountPageControls } from './controls.js';
import { sectionToggle } from './disclosure.js';
import { coverURL, displayBooks } from './book-display.js';
import { showRatings, cancelRatings } from './ratings.js?v=6';
import { syncWatch, pruneWatches, watchState } from './shelf-watch.js';
import { entriesFrom, filterEntries, formatOf, groupEntries, bestEntry, compareEntries, isSam, previewEntries, sourceIssues, sourceStatusLabel, stateLabel, incompleteProviderIds, readSearchView, searchViewURL } from './search-model.js';
import { classifyTitle, loadShelf, registerTitles, routeFor, saveShelf } from './shelf-model.js';
import { searchRefreshIds, formatCheckedAt, hasSearchResults, readSearchCache, recoverEunpyeongSearch, writeSearchCache } from './search-cache.js';
import { bookIdentity, catalogueTitle, normalizeBookSelection, titleKey } from './book-identity.js';
import { mountSearchHistory } from './search-history.js';
import { mountBookPicker } from './book-picker.js';

mountPageControls();
const $ = selector => document.querySelector(selector);
for (const [heading, body] of [
  ['#recommendation-heading', '#recommendation-content'], ['#library-options-heading', '#library-options-content'],
  ['#results-title', '#holdings-content'], ['#sam-results-title', '#sam-content'], ['#ratings-heading', '#ratings-content']
]) sectionToggle($(heading), $(body));
$('#results-title button').setAttribute('aria-describedby', 'result-meta');
$('#ratings-heading button').setAttribute('aria-describedby', 'rating-status');

const icons = {
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
  book: '<path d="M3 5h6c2 0 3 1 3 3v13c0-2-1-3-3-3H3V5Zm18 0h-6c-2 0-3 1-3 3v13c0-2 1-3 3-3h6V5Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>'
};
const formatLabels = { ebook: '전자책', audio: '오디오북', physical: '실물도서' };
const defaults = () => ({ format: 'all', status: 'all', provider: 'all' });
const state = {
  query: '', selection: null, providers: [], config: [], total: 0, loading: false, complete: false,
  error: '', stopped: false, filters: defaults(), sort: 'relevance', limit: 10, samLimit: 10,
  expanded: new Set(), requestId: 0, controller: null, searchedAt: '', fromStorage: false, retrying: new Set()
};
let recent = [];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function svg(name) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('viewBox', '0 0 24 24');
  node.setAttribute('fill', 'none');
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = icons[name];
  return node;
}
function button(text, className, action) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function safeURL(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}
function link(text, url, className = '', accessibleName = '') {
  const node = el('a', className, text);
  const href = safeURL(url);
  if (href) node.href = href;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  if (accessibleName) node.setAttribute('aria-label', `${accessibleName} (새 창)`);
  else node.setAttribute('aria-label', `${text} (새 창)`);
  node.append(svg('arrow'));
  return node;
}
function announce(message) { $('#announcement').textContent = message; }

function updateSaveButton() {
  const saved = registerTitles(loadShelf(), [state.selection || state.query]).duplicates > 0;
  const trigger = $('#save-search-title');
  trigger.textContent = saved ? '담음' : '담기';
  trigger.setAttribute('aria-label', saved ? '내 책장에 담음' : '내 책장에 담기');
  trigger.classList.toggle('is-saved', saved);
}
function saveTitle(book) {
  const title = typeof book === 'string' ? book : `${book.title} · ${book.author}`;
  const result = registerTitles(loadShelf(), [book]);
  const saved = (result.added || result.updated) && saveShelf(result.titles);
  if (saved) {
    displayBooks($('#book-exhibit'), result.titles);
    const matches = state.query === (typeof book === 'string' ? book : book.title);
    const availability = matches && state.complete ? { ...classifyTitle(book, state.providers), searchedAt: state.searchedAt } : null;
    void syncWatch(book, availability);
    void pruneWatches();
  }
  const feedback = $('#save-search-feedback');
  feedback.replaceChildren(
    document.createTextNode(saved ? `‘${title}’을(를) 담았어요. ` : result.duplicates ? '이미 담아둔 책이에요. ' : '책을 담지 못했어요. 제목과 브라우저 저장 설정을 확인해 주세요. '),
    linkToShelf()
  );
  feedback.hidden = false;
  updateSaveButton();
  return saved || result.duplicates > 0;
}

function linkToShelf() {
  const anchor = el('a', '', '내 책장 보기');
  anchor.href = '/';
  return anchor;
}
function renderSuggestions() {
  const container = $('#search-suggestions');
  container.replaceChildren(el('span', 'suggestions-label', recent.length ? '최근 검색' : '검색 예시'));
  const items = el('div', 'suggestion-items');
  for (const item of (recent.length ? recent.slice(0, 3) : ['불편한 편의점', '소년이 온다', '쇳돌'])) {
    const query = typeof item === 'string' ? item : item.title;
    const selection = typeof item === 'string' ? null : item;
    items.append(button(selection ? `${query} · ${selection.author}` : query, '', () => search(query, { selection })));
  }
  container.append(items);
}

const picker = mountBookPicker({
  input: $('#q'), form: $('#search-form'), panel: $('#book-picker'),
  chooseBook: selection => search(selection.title, { selection }),
  useQuery: query => search(query), queryLabel: '키워드로 검색'
});
$('#q').addEventListener('input', () => {
  $('#clear-search').hidden = !$('#q').value;
  $('#query-error').hidden = true;
  $('#q').removeAttribute('aria-invalid');
});
$('#clear-search').addEventListener('click', () => {
  picker.close();
  $('#q').value = '';
  $('#clear-search').hidden = true;
  $('#query-error').hidden = true;
  $('#q').removeAttribute('aria-invalid');
  $('#q').focus();
});
$('#cancel-search').addEventListener('click', () => {
  state.requestId++;
  state.controller?.abort();
  state.controller = null;
  state.loading = false;
  state.stopped = true;
  state.retrying.clear();
  render();
  announce('검색을 중지했습니다. 도착한 결과는 계속 확인할 수 있습니다.');
  $('#q').focus();
});
$('#save-search-title').addEventListener('click', () => saveTitle(state.selection || state.query));
for (const link of [$('#write-search-entry'),$('.header-tools .journal-link')]) {
  connectJournal(link,() => state.selection && { search:state.selection });
}
$('#refresh-search').addEventListener('click', () => search(state.query, { preserve: true, fresh: true }));
$('#share-search').addEventListener('click', async () => {
  const view = new URL(location.href);
  view.hash = '';
  const url = searchViewURL(view.href, state);
  try {
    await navigator.clipboard.writeText(url);
    announce('검색어와 필터가 담긴 링크를 복사했습니다.');
    $('#share-search').textContent = '복사 완료';
    setTimeout(() => { $('#share-search').replaceChildren(icon('share'), '검색 공유'); }, 2000);
  } catch {
    $('#share-fallback').hidden = false;
    $('#share-url').value = url;
    $('#share-url').focus();
    $('#share-url').select();
    announce('검색 링크를 선택했습니다. 복사해 공유하세요.');
  }
});
$('#close-share').addEventListener('click', () => { $('#share-fallback').hidden = true; $('#share-search').focus(); });
for (const trigger of document.querySelectorAll('[data-open-sources]')) trigger.addEventListener('click', openSources);
$('#close-sources').addEventListener('click', () => $('#sources-dialog').close());
$('#sources-dialog').addEventListener('click', event => {
  if (event.target !== $('#sources-dialog')) return;
  const rect = event.target.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.target.close();
});
$('#format-filters').addEventListener('click', event => {
  const target = event.target.closest('[data-format]');
  if (!target) return;
  state.filters.format = target.dataset.format;
  resetPageAndRender();
});
$('#status-filter').addEventListener('change', event => { state.filters.status = event.target.value; resetPageAndRender(); });
$('#provider-filter').addEventListener('change', event => { state.filters.provider = event.target.value; resetPageAndRender(); });
$('#sort-order').addEventListener('change', event => { state.sort = event.target.value; resetPageAndRender(); });
$('#reset-filters').addEventListener('click', resetFilters);
for (const [control, list, limit] of [['#load-more', '#book-results', 'limit'], ['#sam-load-more', '#sam-books', 'samLimit']]) {
  $(control).addEventListener('click', () => {
    const oldLimit = state[limit];
    state[limit] += 10;
    renderBooks();
    renderRouteIndex();
    const firstNew = $(list).children[oldLimit]?.querySelector('h3');
    if (firstNew) { firstNew.tabIndex = -1; firstNew.focus(); }
    announce('다음 검색 결과를 표시했습니다.');
  });
}
window.addEventListener('popstate', () => {
  const view = readSearchView(location.href);
  if (state.query && new URL(searchViewURL(location.href, state)).search === location.search) return;
  const query = view.query;
  picker.close();
  $('#q').value = query;
  if (query) search(query, { historyMode: 'none', view });
  else {
    state.requestId++;
    cancelRatings();
    state.controller?.abort();
    state.controller = null;
    Object.assign(state, { query: '', selection: null, providers: [], loading: false, complete: false, error: '', stopped: false });
    $('#search-results').hidden = true;
    $('#welcome').hidden = false;
    document.body.classList.remove('has-query');
    $('#clear-search').hidden = true;
    document.title = '책 검색 — 책닿음';
  }
});

function resetPageAndRender() {
  state.limit = 10;
  state.samLimit = 10;
  state.expanded.clear();
  syncURL('replace');
  renderResults();
  announce($('#result-meta').textContent);
}
function resetFilters() {
  state.filters = defaults();
  $('#status-filter').value = 'all';
  $('#provider-filter').value = 'all';
  resetPageAndRender();
  $('#format-filters button').focus();
}

function syncURL(mode = 'replace') {
  if (mode === 'none') return;
  const view = new URL(location.href);
  if (mode === 'push') view.hash = '';
  const url = searchViewURL(view.href, state);
  if (url !== location.href) history[mode === 'push' ? 'pushState' : 'replaceState']({}, '', url);
}

function retrySources(ids = incompleteProviderIds(state.config, state.providers)) {
  if (!ids.length || state.loading) return;
  if ($('#sources-dialog').open) $('#sources-dialog').close();
  $('#q').focus({ preventScroll: true });
  search(state.query, { preserve: true, providers: ids, fresh: true });
}

async function search(query, { historyMode = 'push', view, selection, preserve = false, providers, fresh = false,
  record = historyMode === 'push' && !preserve } = {}) {
  query = query.trim();
  if (!query || query.length > 80 || /[\u0000-\u001F\u007F]/.test(query)) {
    $('#q').value = query;
    $('#q').setAttribute('aria-invalid', 'true');
    $('#query-error').textContent = '검색어는 특수 제어 문자 없이 1자 이상 80자 이하로 입력해 주세요.';
    $('#query-error').hidden = false;
    announce('검색어는 1자 이상 80자 이하로 입력해 주세요.');
    $('#q').focus();
    return;
  }
  $('#query-error').hidden = true;
  picker.close();
  $('#save-search-feedback').hidden = true;
  $('#q').removeAttribute('aria-invalid');
  const edition = view?.selection || selection || (preserve ? state.selection : null);
  const lookupTitle = edition ? catalogueTitle(query) : query;
  // A second tap must not abort both active streams. Compare the edition, not just the title.
  const same = state.query === query && edition?.isbn === state.selection?.isbn && edition?.author === state.selection?.author;
  if (state.loading && same && !view) {
    $('#q').value = query;
    announce(query + ' 검색이 진행 중이에요.');
    return;
  }
  state.controller?.abort();
  const requestId = ++state.requestId;
  const controller = new AbortController();
  const previous = { providers: state.providers.slice(), searchedAt: state.searchedAt, fromStorage: state.fromStorage };
  let recoveringStored = false;
  let deadline;
  let completionNotice = false;
  Object.assign(state, {
    query, selection: edition,
    providers: preserve ? state.providers : [], loading: true, complete: false, error: '', stopped: false,
    filters: view?.filters || (preserve ? state.filters : defaults()),
    sort: view?.sort || (preserve ? state.sort : 'relevance'),
    total: state.config.length || state.total, limit: preserve ? state.limit : 10, samLimit: preserve ? state.samLimit : 10, controller,
    fromStorage: preserve && state.fromStorage, interruptedOffline: false, announcedFirst: false,
    searchedAt: preserve ? state.searchedAt : '', retrying: new Set(preserve ? (providers || state.config.map(p => p.id)) : []),
    retryTotal: preserve ? (providers || state.config).length : 0
  });
  if (!preserve) state.expanded.clear();
  $('#q').value = query;
  $('#clear-search').hidden = false;
  $('#status-filter').value = state.filters.status;
  $('#provider-filter').value = state.filters.provider;
  $('#sort-order').value = state.sort;
  $('#share-fallback').hidden = true;
  $('#welcome').hidden = true;
  $('#search-results').hidden = false;
  document.body.classList.add('has-query');
  document.title = `${query}${state.selection ? ` · ${state.selection.author}` : ''} 검색 — 책닿음`;
  syncURL(historyMode);
  if (record) searchHistory.record(state.selection || query);
  $('#detail-title').textContent = query;
  $('#write-search-entry').hidden = !state.selection;
  updateSaveButton();
  if (historyMode === 'push' && !preserve) {
    $('#detail-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  const credit = $('#detail-author');
  credit.textContent = [state.selection?.author, state.selection?.publisher].filter(Boolean).join(' · ');
  if (state.selection?.isbn) credit.append(el('small', 'edition-number', 'ISBN ' + state.selection.isbn));
  const holder = $('#detail-jacket');
  const coverSrc = coverURL(state.selection || query);
  if (holder.dataset.src !== coverSrc) {
    holder.dataset.src = coverSrc;
    holder.replaceChildren();
    holder.hidden = !coverSrc;
    if (coverSrc) {
      const image = el('img');
      image.id = 'detail-cover';
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('load', () => image.classList.add('ready'), {once:true});
      image.addEventListener('error', () => image.remove(), {once:true});
      image.src = coverSrc;
      holder.append(image);
    }
  }
  if (!preserve || fresh && !providers?.length) void showRatings(query, state.selection, fresh);
  render();
  try {
    if (!fresh) {
      const cached = await readSearchCache(lookupTitle, Boolean(state.selection));
      if (requestId !== state.requestId) return;
      const watched = watchState(state.selection || query).latest;
      if (cached && !(watched?.searchedAt > cached.searchedAt)) {
        const configured = new Set(state.config.map(source => source.id));
        const stored = configured.size ? cached.libraryResults.filter(p => configured.has(p.providerId)) : cached.libraryResults;
        Object.assign(state, { providers: stored, searchedAt: cached.searchedAt, complete: true, fromStorage: true });
        const retryIds = searchRefreshIds(cached,state.config);
        if (!retryIds.length) {
          announce(`${query}의 저장된 검색 결과를 불러왔습니다.`);
          return;
        }
        recoveringStored = true;
        providers = configured.size && retryIds.length < configured.size ? retryIds : undefined;
        Object.assign(previous, { providers: state.providers.slice(), searchedAt: state.searchedAt, fromStorage: true });
        Object.assign(state, { complete: false, retrying: new Set(providers || []), retryTotal: providers?.length || 0 });
        render();
      }
    }
    announce(`${query} 검색을 시작합니다. 도착하는 결과부터 표시합니다.`);
    const params = new URLSearchParams({ q: lookupTitle, compact: '1' });
    if (providers?.length) params.set('providers', providers.join(','));
    if (fresh) params.set('fresh', '1');
    if (controller.signal.aborted) throw controller.signal.reason;
    // Bound stalled connections, including a missing final event.
    deadline = setTimeout(() => controller.abort(new DOMException('검색처 응답이 지연되고 있어요.', 'TimeoutError')), 75000);
    const response = await fetch(`/api/search/stream?${params}`, { signal: controller.signal });
    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({}));
      throw new Error(response.status === 429 ? '검색 요청이 많습니다. 1분 정도 기다린 뒤 다시 시도해 주세요.' : data.error || '검색 서비스에 연결하지 못했습니다.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedDone = false;
    let expected = providers?.length || state.config.length;
    const refreshedIds = new Set();
    let recovery;
    let frame;
    const retryableSources = ['eunpyeong-ebook','eunpyeong-public'].filter(id => !providers || providers.includes(id));
    const received = new Map();
    function startRecovery() {
      if (recovery || !retryableSources.every(id => received.has(id))) return;
      const subset = retryableSources.map(id => received.get(id));
      if (!subset.some(p => !p.ok && p.catalogueNotice)) return;
      // Keep the existing bounded retry policy, but overlap it with unrelated
      // libraries. A later search must never receive results from this request.
      recovery = recoverEunpyeongSearch(lookupTitle, { libraryResults:subset, searchedAt:state.searchedAt },
        { signal:controller.signal, providers:retryableSources }).then(data => {
          if (requestId === state.requestId && !controller.signal.aborted) {
            mergeResults(data.libraryResults);
            render();
          }
          return data;
        }).catch(() => null);
    }
    function scheduleRender() {
      if (frame || document.hidden) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (requestId === state.requestId && state.loading) render();
      });
    }
    function mergeResults(results) {
      for (const result of results) {
        const index = state.providers.findIndex(p => p.providerId === result.providerId);
        if (index >= 0) state.providers[index] = result;
        else state.providers.push(result);
        state.retrying.delete(result.providerId);
      }
    }
    function consume(chunk) {
      if (requestId !== state.requestId) return;
      const lines = chunk.split('\n');
      const type = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
      const payload = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!payload) return;
      const data = JSON.parse(payload);
      if (type === 'start') {
        expected = data.totalProviders || expected;
        if (!preserve && !recoveringStored) state.total = data.totalProviders || state.total;
        if (!state.fromStorage) state.searchedAt = data.searchedAt || '';
      } else if (type === 'provider') {
        refreshedIds.add(data.providerId);
        mergeResults([data]);
        if (retryableSources.includes(data.providerId)) {
          received.set(data.providerId,data);
          startRecovery();
        }
      } else if (type === 'done') {
        receivedDone = true;
        state.searchedAt = data.searchedAt || state.searchedAt;
        // Some servers include final results; others only signal completion.
        if (Array.isArray(data.libraryResults)) {
          for (const provider of data.libraryResults) refreshedIds.add(provider.providerId);
          mergeResults(data.libraryResults);
        }
        // Some proxies finish with 'done' even when a provider event is missing.
        // Count unique responses; a previous cache entry is not a fresh response.
        const requested = providers || state.config.map(source => source.id);
        if (!refreshedIds.size || refreshedIds.size < (data.totalProviders || expected) || requested.some(id => !refreshedIds.has(id))) {
          for (const old of state.providers) {
            if (requested.includes(old.providerId) && !refreshedIds.has(old.providerId)) {
              mergeResults([{providerId:old.providerId, providerName:old.providerName, searchURL:old.searchURL,
                books:[], ok:false, searchable:false, failureKind:'invalid_response'}]);
            }
          }
          throw new Error('일부 검색처 응답이 도착하지 않았어요.');
        }
        state.complete = true;
      } else if (type === 'error') {
        throw new Error(data.error || '검색을 완료하지 못했습니다.');
      } else return;
      scheduleRender();
    }
    while (true) {
      const { value, done } = await reader.read();
      if (requestId !== state.requestId) { await reader.cancel(); return; }
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        consume(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
      if (done && buffer.trim()) consume(buffer);
      if (done) break;
    }
    clearTimeout(deadline);
    if (!receivedDone) throw new Error('검색 연결이 중간에 끊겼습니다.');
    if (frame) cancelAnimationFrame(frame);
    if (recovery) {
      const early = await recovery;
      if (requestId !== state.requestId) return;
      if (early) {
        mergeResults(early.libraryResults);
        if (early.searchedAt > state.searchedAt) state.searchedAt = early.searchedAt;
      }
    }
    const currentResults = { libraryResults:state.providers, searchedAt:state.searchedAt };
    const recovered = recovery ? currentResults : await recoverEunpyeongSearch(lookupTitle, currentResults, {
      signal: controller.signal, providers,
      onRetry(ids, data) {
        Object.assign(state, { providers: data.libraryResults, complete: false, retrying: new Set(ids), retryTotal: ids.length });
        render();
      }
    });
    if (requestId !== state.requestId) return;
    if (controller.signal.aborted) throw controller.signal.reason;
    Object.assign(state, { providers: recovered.libraryResults, searchedAt: recovered.searchedAt, complete: true });
    // A retry of just one source cannot mark other missing responses as complete.
    if (state.config.some(source => !state.providers.some(p => p.providerId === source.id))) {
      throw new Error('아직 응답하지 않은 검색처가 있어요.');
    }
    if ((preserve || recoveringStored) && !hasSearchResults(state.providers) && hasSearchResults(previous.providers)) {
      throw new Error('새로 확인하지 못해 이전 결과를 표시해요.');
    }
    state.fromStorage = false;
    await writeSearchCache(lookupTitle, { libraryResults: state.providers, searchedAt: state.searchedAt });
    if (requestId !== state.requestId) return;
    completionNotice = true;
  } catch (error) {
    if (requestId !== state.requestId) return;
    const timeout = controller.signal.reason?.name === 'TimeoutError';
    controller.abort();
    const fallback = !hasSearchResults(state.providers) && (preserve || recoveringStored) && hasSearchResults(previous.providers);
    if (fallback) Object.assign(state, previous, {fromStorage:true});
    state.complete = false;
    state.interruptedOffline = !navigator.onLine || controller.signal.reason?.name === 'OfflineError';
    state.error = state.interruptedOffline ? '인터넷이 끊겼어요. 연결되면 검색을 이어갑니다.'
      : timeout ? '검색처 응답이 지연되고 있어요.'
        : error.name === 'TypeError' ? '검색 서비스에 연결하지 못했어요.' : error.message || '검색을 완료하지 못했습니다.';
    announce(state.error);
  } finally {
    clearTimeout(deadline);
    if (requestId === state.requestId) {
      state.loading = false;
      state.controller = null;
      state.retrying.clear();
      state.retryTotal = 0;
      render();
      if (completionNotice) announce(`${query} · ${$('#progress-label').textContent}. ${$('#result-meta').textContent}`);
    }
  }
}

function render() {
  const completed = state.providers.length;
  const issues = sourceIssues(state.providers);
  const partialCount = issues.filter(p => !p.refreshFailed && p.ok && p.searchable && p.partialResults).length;
  const failedCount = issues.length - partialCount;
  const coverage = [partialCount && `일부 확인 ${partialCount}곳`, failedCount && `조회 실패 ${failedCount}곳`].filter(Boolean).join(' · ');
  const retryIds = incompleteProviderIds(state.config, state.providers);
  const retrying = state.loading && state.retryTotal;
  // Cached results can arrive before the provider directory on a returning visit.
  const total = Math.max(state.total, state.config.length, completed);
  const progressTotal = retrying ? state.retryTotal : Math.max(1, total);
  const progressDone = retrying ? state.retryTotal - state.retrying.size : completed;
  $('#cancel-search').hidden = !state.loading;
  $('#refresh-search').disabled = state.loading;
  $('#book-results').setAttribute('aria-busy', String(state.loading));
  const cacheNote = $('#cache-note');
  cacheNote.hidden = !state.fromStorage && (state.loading || !state.providers.some(p => p.cacheHit));
  if (!cacheNote.hidden) cacheNote.textContent = state.fromStorage
    ? `이 브라우저에 저장된 결과 · ${formatCheckedAt(state.searchedAt)} 확인. ${state.loading ? '도착하는 도서관부터 최신 상태로 바꾸고 있어요.' : '최신 상태는 ‘새로 확인’을 눌러 조회하세요.'}`
    : '최근 확인한 결과를 불러왔어요. 최신 상태는 ‘새로 확인’을 눌러 조회하세요.';
  $('#status-dot').className = `status-dot${state.loading ? ' pending' : state.error || state.stopped || issues.length ? ' interrupted' : ''}`;
  $('#search-progress').style.width = `${state.complete ? 100 : Math.max(3, progressDone / progressTotal * 100)}%`;
  $('#search-progressbar').setAttribute('aria-valuemax', String(progressTotal));
  $('#search-progressbar').setAttribute('aria-valuenow', String(Math.min(progressTotal, progressDone)));
  $('#search-progressbar').setAttribute('aria-valuetext', `${progressTotal}곳 중 ${progressDone}곳 확인`);
  $('#progress-label').textContent = state.loading
    ? retrying ? `${progressDone}/${state.retryTotal}곳 재확인 중` : total ? `${completed}/${total}곳 검색 중` : '검색 시작 중'
    : state.stopped ? `검색 중지 · ${completed}곳의 결과 확인`
      : state.error ? `연결 중단 · ${completed}곳의 결과 확인`
        : issues.length ? `${completed - issues.length}곳 확인 · ${coverage}`
        : `${completed}곳 확인 완료${state.searchedAt ? ` · ${new Date(state.searchedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}` : ''}`;
  $('#coverage-status').textContent = '검색처 상태';
  const warning = $('#search-warning');
  const focusedWarning = document.activeElement?.dataset.warningAction;
  warning.replaceChildren();
  warning.hidden = !issues.length && !state.error && !state.stopped;
  if (!warning.hidden) {
    warning.append(el('p', '', state.error || (state.stopped ? '검색을 중지했어요. 아직 확인하지 못한 검색처가 있습니다.'
        : failedCount ? '응답하지 않은 곳에 책이 있을 수 있어요. 그곳만 다시 확인할 수 있어요.'
          : '일부 검색처는 목록의 일부만 확인했어요. 확인한 소장 정보는 아래에 표시합니다.')));
    const actions = el('div', 'warning-actions');
    const addAction = (label, key, action) => {
      const control = button(label, 'text-button', action);
      control.dataset.warningAction = key;
      actions.append(control);
    };
    if (retryIds.length && !state.loading) addAction(`미완료 ${retryIds.length}곳 다시 확인`, 'retry', () => retrySources(retryIds));
    else if ((state.error || state.stopped) && !state.loading) addAction('다시 검색', 'retry', () => search(state.query, { preserve: true, fresh: true }));
    if (actions.childElementCount) warning.append(actions);
  }
  if (focusedWarning) {
    const replacement = [...warning.querySelectorAll('button')].find(control => control.dataset.warningAction === focusedWarning);
    (replacement || $('#coverage-status')).focus({ preventScroll: true });
  }
  renderResults();
  if ($('#sources-dialog').open) renderSources();
}
// Providers arrive as immutable snapshots. Reclassify only a replacement
// snapshot or a different selected edition when streaming or filtering.
const indexedProviders = new WeakMap();
function indexedResults() {
  let unverified = false;
  const entries = state.providers.flatMap(provider => {
    let index = indexedProviders.get(provider);
    if (!index || index.selection !== state.selection) {
      index = {selection:state.selection, unverified:false};
      index.entries = entriesFrom([provider]).filter(entry => {
        if (!state.selection) return true;
        const match = bookIdentity(state.selection,entry.book);
        if (match === 'unknown') index.unverified = true;
        return match === 'match';
      });
      indexedProviders.set(provider,index);
    }
    unverified ||= index.unverified;
    return index.entries;
  });
  return {entries, unverified};
}

function renderResults() {
  const {entries, unverified} = indexedResults();
  const identityNote = $('#identity-note');
  identityNote.hidden = !unverified;
  if (unverified) identityNote.textContent = '같은 제목으로 조회됐지만 저자나 ISBN을 확인할 수 없는 소장 정보가 있습니다.';
  const counts = {all:new Set(), ebook:new Set(), audio:new Set(), physical:new Set()};
  for (const entry of filterEntries(entries,state.filters,'format')) {
    const key = titleKey(state.selection?.title || entry.book.title);
    counts.all.add(key);
    counts[formatOf(entry)].add(key);
  }
  for (const node of document.querySelectorAll('#format-filters [data-format]')) {
    const format = node.dataset.format;
    node.setAttribute('aria-pressed', String(state.filters.format === format));
    node.querySelector('span').textContent = counts[format].size;
  }
  $('#reset-filters').hidden = Object.values(state.filters).every(value => value === 'all');
  renderRecommendation(filterEntries(entries, state.filters));
  renderBooks(entries);
  $('.route-wait').hidden = !state.loading || Boolean(entries.length);
  renderRouteIndex();
  if (state.loading && !state.announcedFirst && !$('#recommendation').hidden) {
    state.announcedFirst = true;
    announce(`${state.query} · ${$('#recommendation-kind').textContent} · ${$('.route-place').textContent}. 나머지 검색처 확인 중.`);
  }
}
function renderRecommendation(entries) {
  const container = $('#recommendation');
  const candidate = bestEntry(entries, state.query, state.selection);
  renderLibraryOptions(entries, candidate);
  container.hidden = !candidate;
  if (!candidate) return;
  const { provider, book } = candidate;
  const signature = `${state.requestId}:${candidate.key}:${book.decision.state}:${book.rawStatusText}:${provider.checkedAt}:${state.config.length}`;
  if (container.dataset.signature === signature) return;
  container.dataset.signature = signature;
  const content = $('#recommendation-content');
  const active = content.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
  content.replaceChildren();
  const available = book.decision.state === 'borrow_now';
  content.classList.toggle('is-reserve', !available);
  $('#recommendation-kind').textContent = routeTitles[lendingRoute(candidate)];
  const mark = el('span', 'recommendation-icon');
  mark.append(svg(available ? 'check' : 'clock'));
  const copy = el('div', 'recommendation-copy');
  const name = book.localLibraryName || provider.providerName;
  copy.append(el('h4', 'route-place', name));
  if (!state.selection || titleKey(book.title) !== titleKey(state.query)) {
    copy.append(el('p', 'recommendation-author', [book.title, book.author].filter(Boolean).join(' · ')));
  }
  const condition = provider.isExternalProvider ? book.subscriptionPlanLabels?.length ? `${book.subscriptionPlanLabels.join(' · ')} 구독 필요` : '서비스 구독 필요' : formatOf(candidate) === 'physical' ? '도서관 방문 · 회원 대출' : provider.providerId === 'seodaemun' ? '소장형 · 대출증 소지 정회원' : '도서관 회원 이용';
  copy.append(el('p', 'recommendation-detail', `${formatLabels[formatOf(candidate)]} · ${condition}`));
  const label = !provider.isExternalProvider ? (formatOf(candidate) === 'physical' ? '소장 위치 확인' : '도서관에서 확인')
    : provider.providerId === 'millie' && available ? `밀리의서재에서 ${formatOf(candidate) === 'audio' ? '듣기' : '읽기'}` : '공식 서비스에서 확인';
  const action = link(label, book.detailURL || provider.searchURL, 'button button-primary', `${label} · ${name} ${book.title}`);
  content.append(mark, copy, action);
  if (provider.providerId === 'seodaemun') {
    const config = state.config.find(p => p.id === provider.providerId);
    if (config?.loginGuideURL) content.append(link('첫 대출 · 정회원 이용 안내', config.loginGuideURL, 'route-guide'));
  }
  if (active) {
    const same = [...content.querySelectorAll('a')].find(anchor => anchor.getAttribute('href') === active);
    (same || $('#recommendation-heading button')).focus({preventScroll:true});
  }
}
// A keyword can describe different editions. Compare only identified records.
function renderLibraryOptions(entries, candidate) {
  const panel = $('#library-options');
  const edition = state.selection || (candidate?.book.author && { title: candidate.book.title, author: candidate.book.author });
  const ordered = edition && candidate ? entries.filter(entry => entry.key !== candidate.key && !entry.provider.isExternalProvider &&
    (state.selection || bookIdentity(edition, entry.book) === 'match')).sort(compareEntries) : [];
  const seen = new Set([candidate && (candidate.book.localLibraryName || candidate.provider.providerId)]);
  const options = ordered.filter(entry => {
    const location = entry.book.localLibraryName || entry.provider.providerId;
    if (seen.has(location)) return false;
    seen.add(location);
    return true;
  }).slice(0, 3);
  panel.hidden = !options.length;
  const signature = JSON.stringify([state.requestId, options.map(e => [e.key, e.book.decision?.state, e.book.availableCount])]);
  if (signature === panel.dataset.signature) return;
  panel.dataset.signature = signature;
  const focused = panel.contains(document.activeElement) && document.activeElement.dataset.focusKey;
  $('#library-options-heading .section-count').textContent = options.length + '곳';
  const content = $('#library-options-content');
  content.replaceChildren();
  for (const entry of options) {
    const { book, provider } = entry;
    const name = book.localLibraryName || provider.providerName;
    const format = formatLabels[formatOf(entry)];
    const available = stateLabel(entry);
    const destination = link('', book.detailURL || provider.searchURL, 'library-option',
      `${name} ${format} ${available} · ${book.title} 공식 사이트에서 확인`);
    destination.dataset.focusKey = 'compare:' + entry.key;
    const identity = el('span', 'comparison-place');
    identity.append(el('strong', '', name), el('small', '', [format, book.storeName === '소장형' ? '소장형' : '', book.isLargePrint ? '큰글자책' : ''].filter(Boolean).join(' · ')));
    destination.prepend(identity, el('span', 'availability ' + (book.decision?.state || 'unknown'), available));
    content.append(destination);
    if (focused === destination.dataset.focusKey) destination.focus({ preventScroll: true });
  }
}
function renderBooks(entries = indexedResults().entries) {
  const filtered = filterEntries(entries, state.filters);
  const groups = groupEntries(filtered.filter(entry => !isSam(entry)), state.sort, state.query, state.selection);
  const paidGroups = groupEntries(filtered.filter(isSam), state.sort, state.query, state.selection);
  const titleCount = new Set([...groups, ...paidGroups].map(group => group.key)).size;
  const activeFilter = Object.values(state.filters).some(value => value !== 'all');
  $('#results-label').textContent = state.selection ? '전체 소장처' : `‘${state.query}’ 검색 결과`;
  const uncertain = state.loading || state.error || state.stopped || sourceIssues(state.providers).length ||
    incompleteProviderIds(state.config, state.providers, state.filters).length;
  $('#result-meta').textContent = !titleCount && uncertain
    ? state.loading ? '도착하는 소장 정보부터 표시합니다.' : '아직 확인하지 못한 검색처가 있어요.'
    : `${state.selection ? `${state.selection.author} · ` : ''}${titleCount}개 제목 · ${filtered.length}개 소장·구독 정보${activeFilter ? ' · 필터 적용 중' : ''}`;
  $('#filter-result-count').textContent = `${titleCount}개 제목`;
  $('#filter-bar').hidden = !entries.length;
  $('.sort-label').hidden = !entries.length;
  $('#result-note').hidden = !titleCount;
  $('#sam-results').hidden = !paidGroups.length;
  $('#sam-results-title .section-count').textContent = paidGroups.length + '개 제목';
  $('#sam-jump').hidden = !paidGroups.length || !groups.length;
  const container = $('#book-results');
  const wanted = bookCards(container, groups, state.limit);
  if (!titleCount) {
    if (state.loading && !entries.length) {
      const skeleton = el('div', 'skeleton');
      skeleton.setAttribute('aria-hidden', 'true');
      const lines = el('div', 'skeleton-copy');
      lines.append(el('span'), el('span'), el('span'));
      skeleton.append(el('div', 'skeleton-cover'), lines);
      wanted.push(skeleton);
    } else {
      const empty = el('div', 'empty-state');
      empty.append(svg('search'));
      const incompleteIds = incompleteProviderIds(state.config, state.providers, state.filters);
      const incomplete = incompleteIds.length || state.error || state.stopped || (!state.config.length && sourceIssues(state.providers).length);
      empty.append(el('h3', '', state.loading ? '이 조건의 검색처를 살펴보고 있어요' : incomplete ? activeFilter ? '이 조건의 검색처를 확인하지 못했어요' : '아직 책이 없는지 확정할 수 없어요' : activeFilter ? '선택한 조건에 맞는 책이 없어요' : state.selection ? '선택한 도서의 소장·구독 정보를 찾지 못했어요' : '이 검색어로 찾은 책이 없어요'));
      empty.append(el('p', '', state.loading ? '도착하는 검색 결과부터 보여드릴게요.' : incomplete ? '연결되지 않은 검색처에 책이 있을 수 있어요. 해당 검색처만 다시 확인할 수 있습니다.' : activeFilter ? '다른 이용 상태나 검색처를 선택해 보세요.' : state.selection ? '다른 책을 보려면 제목을 다시 입력하고 후보를 선택하세요.' : '제목의 띄어쓰기를 바꾸거나, 핵심 단어만 입력해 보세요.'));
      const actions = el('div', 'empty-actions');
      if (incompleteIds.length && !state.loading && activeFilter) {
        actions.append(button('확인 못한 검색처 다시 확인', 'button button-primary', () => retrySources(incompleteIds)));
        const provider = state.config.find(p => p.id === incompleteIds[0]);
        if (provider?.baseURL) actions.append(link(`${provider.name}에서 직접 검색`, provider.baseURL.replace('{searchTerm}', encodeURIComponent(state.query)), 'text-button'));
      }
      if (activeFilter) actions.append(button('필터 초기화', 'button', resetFilters));
      else if (!state.loading && !incompleteIds.length) actions.append(button('검색어 바꾸기', 'button', () => { $('#q').focus(); $('#q').select(); }));
      empty.append(actions);
      wanted.push(empty);
    }
  }
  replaceCards(container, wanted);
  const paidContainer = $('#sam-books');
  replaceCards(paidContainer, bookCards(paidContainer, paidGroups, state.samLimit, true));
  updateMore($('#load-more'), groups.length, state.limit);
  updateMore($('#sam-load-more'), paidGroups.length, state.samLimit);
}
function bookCards(container, groups, limit, paid = false) {
  const previousCards = new Map([...container.children].map(card => [card.dataset.key, card]));
  return groups.slice(0, limit).map(group => {
    const signature = Boolean(state.selection) + JSON.stringify(group.entries.map(e => [e.key, e.book.decision?.state, e.book.rawStatusText, e.book.availableCount, e.book.reservationCount, e.provider.checkedAt]));
    const previous = previousCards.get(group.key);
    const card = previous?.dataset.signature === signature ? previous : renderBook(group, paid);
    card.dataset.key = group.key;
    card.dataset.signature = signature;
    return card;
  });
}
function replaceCards(container, wanted) {
  const focusedKey = container.contains(document.activeElement) && document.activeElement.dataset.focusKey;
  // Move only changed nodes; preserve open details and keyboard focus as sources arrive.
  const keep = new Set(wanted);
  for (const child of [...container.children]) if (!keep.has(child)) child.remove();
  wanted.forEach((node, index) => { if (container.children[index] !== node) container.insertBefore(node, container.children[index] || null); });
  if (focusedKey) {
    const target = [...container.querySelectorAll('[data-focus-key]')].find(node => node.dataset.focusKey === focusedKey);
    if (target && target !== document.activeElement) target.focus({ preventScroll: true });
  }
}
function updateMore(button, count, limit) {
  button.hidden = count <= limit;
  if (!button.hidden) button.textContent = `검색 결과 ${Math.min(10, count - limit)}개 더 보기 (${limit}/${count})`;
}
function renderBook(group, paid) {
  const key = `${paid ? 'sam:' : ''}${group.key}`;
  const card = el('article', 'book-card');
  const header = el('header', 'book-header');
  const cover = el('div', 'book-cover');
  cover.setAttribute('aria-hidden', 'true');
  cover.append(svg('book'));
  // The catalogue groups translations and formats of the work. Do not substitute
  // one provider's jacket for the edition the reader actually picked.
  const imageURLs = state.selection ? [coverURL(state.selection)].filter(Boolean)
    : [...new Set(group.entries.map(e => safeURL(e.book.coverImageURL)).filter(Boolean))];
  if (imageURLs.length) {
    const image = el('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.src = imageURLs.shift();
    image.addEventListener('error', () => {
      if (imageURLs.length) image.src = imageURLs.shift();
      else image.remove();
    });
    cover.append(image);
  }
  const heading = el('div', 'book-heading');
  const tags = el('div', 'book-labels');
  if (!state.selection && group.entries.some(e => e.book.isExactTitleMatch)) tags.append(el('span', 'tag tag-exact', '제목 일치'));
  if (!group.strong && !state.selection) tags.append(el('span', 'tag tag-weak', '관련 검색 결과'));
  for (const format of new Set(group.entries.map(formatOf))) tags.append(el('span', 'tag', formatLabels[format]));
  if (group.entries.some(e => e.book.isLargePrint)) tags.append(el('span', 'tag', '큰글자책'));
  heading.append(tags, el('h3', '', group.title));
  const summary = el('p', 'book-summary');
  const count = group.entries.filter(e => e.book.decision?.state === 'borrow_now').length;
  const sources = new Set(group.entries.map(e => e.book.localLibraryName || e.provider.providerName)).size;
  summary.append(document.createTextNode(`${sources}개 검색처 · ${group.entries.length}개 이용 정보`));
  if (count && !paid) summary.append(document.createTextNode(' · '), el('strong', '', `${count}개 바로 이용 가능`));
  heading.append(summary);
  if (state.selection?.isbn && !paid) {
    heading.append(el('p', 'edition-scope', '같은 작품의 다른 판본도 포함될 수 있어요.'));
  }
  const save = button('담기', 'button shelf-save-book', () => {
    if (saveTitle(state.selection || group.title)) {
      save.textContent = '담음';
      save.setAttribute('aria-label', `${group.title} 내 목록에 담음`);
    }
  });
  save.setAttribute('aria-label', `${group.title} 내 목록에 담기`);
  save.dataset.focusKey = `save:${key}`;
  header.append(cover, heading);
  if (!state.selection) header.append(save);
  card.append(header);
  if (state.selection && !paid) {
    const routes = new Map();
    for (const entry of group.entries) {
      const route = lendingRoute(entry);
      if (!routes.has(route)) routes.set(route, []);
      routes.get(route).push(entry);
    }
    const sections = el('div', 'holding-routes');
    for (const [route, label] of Object.entries(routeTitles)) {
      const entries = routes.get(route);
      if (!entries) continue;
      const section = el('section', 'holding-route');
      section.dataset.route = route;
      section.dataset.size = String(entries.length);
      const heading = el('h4', '', label);
      const body = el('div', 'holding-route-body');
      const routeKey = JSON.stringify([state.selection.isbn || state.selection.author, key, route]);
      const count = el('span', 'section-count', entries.length + '건');
      const toggle = sectionToggle(heading, body, { count, key: routeKey });
      toggle.dataset.focusKey = 'toggle:' + routeKey;
      addHoldingRows(body, entries, group.title, routeKey);
      section.append(heading, body);
      sections.append(section);
    }
    card.append(sections);
  } else addHoldingRows(card, group.entries, group.title, key);
  return card;
}

const routeTitles = {
  read: '바로 읽기', listen: '바로 듣기', mutual: '상호대차', visit: '도서관 방문 대출',
  reserve: '예약 가능', check: '상태 확인 필요', unavailable: '현재 이용 불가'
};
// These are source records, not necessarily distinct libraries.
// Keep the anchors themselves stable while streaming counts change.
function renderRouteIndex() {
  const nav = $('#route-index');
  const controls = new Map([...nav.children].map(button => [button.dataset.route, button]));
  const active = document.activeElement;
  const next = [];
  // Keep quick links focused on routes otherwise buried below the direct loans.
  for (const route of ['mutual','reserve']) {
    const label = routeTitles[route];
    const parts = [...document.querySelectorAll(`#book-results [data-route="${route}"]`)];
    if (!parts.length) continue;
    let jump = controls.get(route);
    if (!jump) {
      jump = button('', 'route-jump', () => {
        const target = document.querySelector(`#book-results [data-route="${route}"] h4 button`);
        if (!target) return;
        for (const control of [$('#results-title button'), target]) {
          if (control.getAttribute('aria-expanded') === 'false') control.click();
        }
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'start'});
      });
      jump.dataset.route = route;
    }
    const count = parts.reduce((total, section) => total + Number(section.dataset.size), 0);
    jump.textContent = label + ' ' + count + '건';
    jump.append(icon('down'));
    next.push(jump);
  }
  nav.hidden = !next.length;
  for (const old of controls.values()) if (!next.includes(old)) old.remove();
  next.forEach((jump, i) => { if (nav.children[i] !== jump) nav.insertBefore(jump, nav.children[i] || null); });
  if (nav.hidden && [...controls.values()].includes(active)) $('#results-title button').focus({preventScroll:true});
  else if (next.includes(active) && document.activeElement !== active) active.focus({preventScroll:true});
}
function lendingRoute(entry) {
  const route = routeFor(entry);
  return route === 'read' && formatOf(entry) === 'audio' ? 'listen' : route;
}

// Build long lists only when the reader asks to see more locations.
function addHoldingRows(container, entries, title, key) {
  const rows = el('div', 'book-rows');
  const ordered = previewEntries(entries);
  ordered.slice(0, 3).forEach(entry => rows.append(renderEntry(entry, title)));
  container.append(rows);
  if (entries.length <= 3) return;
  const details = el('details', 'more-locations');
  details.open = state.expanded.has(key);
  const moreLabel = '이용 정보 ' + (entries.length - 3) + '개 더 보기';
  const summary = el('summary', '', details.open ? '추가 이용 정보 접기' : moreLabel);
  summary.dataset.focusKey = 'more:' + key;
  const remaining = el('div', 'book-rows');
  const populate = () => {
    if (remaining.childElementCount) return;
    ordered.slice(3).forEach(entry => remaining.append(renderEntry(entry, title)));
  };
  if (details.open) populate();
  details.append(summary, remaining);
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return;
    if (details.open) { populate(); state.expanded.add(key); } else state.expanded.delete(key);
    summary.textContent = details.open ? '추가 이용 정보 접기' : moreLabel;
  });
  container.append(details);
}
function renderEntry(entry, groupTitle) {
  const { provider, book } = entry;
  const row = el('div', 'availability-row');
  row.dataset.entryKey = entry.key;
  row.dataset.state = book.decision?.state || 'unknown';
  row.dataset.format = formatOf(entry);
  const location = el('div', 'location');
  const title = el('div', 'location-heading');
  const name = book.localLibraryName || provider.providerName;
  title.append(el('span', 'location-name', name));
  if (book.isPreferredDaejo) title.append(el('span', 'preferred-tag', '대조동'));
  location.append(title);
  if (book.subscriptionPlanLabels?.length) {
    const plans = el('div', 'subscription-plans');
    for (const label of book.subscriptionPlanLabels) plans.append(el('span', 'tag tag-subscription', label));
    location.append(plans);
  }
  const sub = [];
  if (!book.storeName?.includes(formatLabels[formatOf(entry)])) sub.push(formatLabels[formatOf(entry)]);
  if (book.author) sub.push(`저자 ${book.author}`);
  if (formatOf(entry) === 'physical') {
    if (book.localShelfLocation) sub.push(book.localShelfLocation);
  } else {
    if (book.storeName && book.storeName !== name) sub.push(book.storeName);
    if (!isSam(entry)) {
      if (provider.isExternalProvider) sub.push('서비스 구독 필요');
      else if (book.decision?.reason === 'library_subscription_provider_listed' || provider.libraryModel === 'subscription') sub.push('구독형 · 도서관 회원 이용');
      else sub.push('도서관 회원 대출');
    }
  }
  if (sub.length) location.append(el('p', 'location-detail', sub.join(' · ')));
  if (book.title !== groupTitle) location.append(el('p', 'location-detail', book.title));
  if (formatOf(entry) === 'physical' && book.localCallNo) {
    const callNumber = el('p', 'call-number', '청구기호 ');
    callNumber.append(el('bdi', '', book.localCallNo));
    location.append(callNumber);
  }
  const physicalActions = [];
  if (book.isMutualLoanAvailable) physicalActions.push('상호대차 가능');
  if (book.isUnmannedReservationAvailable) physicalActions.push('무인예약 가능');
  if (book.isChaekdanbiReservable) physicalActions.push('책단비 예약 가능');
  if (book.isOtherLibraryReturnAvailable) physicalActions.push('타관 반납 가능');
  if (book.localReturnPlanDate) physicalActions.push(`반납 예정 ${book.localReturnPlanDate}`);
  if (physicalActions.length) location.append(el('p', 'copy-detail', physicalActions.join(' · ')));
  const status = el('div', 'location-status');
  const statusClass = isSam(entry) && book.decision?.state === 'borrow_now' ? 'paid' : book.decision?.state || 'unknown';
  status.append(el('span', `availability ${statusClass}`, stateLabel(entry)));
  const counts = [];
  if (typeof book.availableCount === 'number' && typeof book.holdingsCount === 'number' && formatOf(entry) !== 'physical') counts.push(`${book.availableCount}/${book.holdingsCount}권 대출 가능`);
  if (typeof book.reservationCount === 'number' && book.reservationCount > 0) counts.push(`예약 ${book.reservationCount}명`);
  if (formatOf(entry) === 'physical' && book.localLoanStatus) {
    const raw = book.localLoanStatus;
    const equivalent = value => value.replace(/\s+/g, '');
    if (equivalent(raw) !== equivalent(stateLabel(entry))) {
      // Keep all non-duplicate library details, including qualifiers like 비치중.
      const qualifier = equivalent(raw) === '대출가능(비치중)' && stateLabel(entry) === '대출 가능';
      counts.push(qualifier ? '비치중' : raw);
    }
  }
  if (counts.length) status.append(el('span', 'status-detail', counts.join(' · ')));
  const actionLabel = isSam(entry) ? '이용권 확인' : provider.isExternalProvider ? '서비스에서 보기' : '도서관에서 보기';
  const action = link(actionLabel, book.detailURL || provider.searchURL, 'book-link', `${name} ${book.title} ${actionLabel}`);
  action.dataset.focusKey = `entry:${entry.key}`;
  row.append(location, status, action);
  return row;
}

const issueFilter = $('#filter-issues');
issueFilter.addEventListener('click', () => {
  issueFilter.setAttribute('aria-pressed', String(issueFilter.getAttribute('aria-pressed') !== 'true'));
  renderSources();
});
function openSources(event) {
  // WebKit does not focus tapped buttons before opening a native dialog.
  event?.currentTarget?.focus({ preventScroll:true });
  issueFilter.setAttribute('aria-pressed', 'false');
  renderSources();
  $('#sources-dialog').showModal();
}
async function loadConfig() {
  try {
    const response = await fetch('/api/config/providers');
    if (!response.ok) throw new Error('검색처 목록을 불러오지 못했습니다.');
    const data = await response.json();
    state.config = [...(data.libraryProviders || []), ...(data.externalProviders || []), ...(data.physicalProviders || [])];
    $('#source-count').textContent = state.config.length;
    $('#library-count').textContent = `${(data.libraryProviders || []).length}개 목록`;
    $('#subscription-count').textContent = `${(data.externalProviders || []).length}곳`;
    if (state.filters.provider !== 'all' && !state.config.some(p => p.id === state.filters.provider)) {
      state.filters.provider = 'all';
      syncURL('replace');
    }
    const selected = state.filters.provider;
    $('#provider-filter').replaceChildren(new Option('모든 검색처', 'all'));
    state.config.forEach(provider => $('#provider-filter').append(new Option(provider.name, provider.id)));
    $('#provider-filter').value = selected;
    if (state.query) {
      if (state.complete && !state.loading && state.config.some(p => !state.providers.some(r => r.providerId === p.id))) {
        state.complete = false;
        state.error = '일부 검색처 응답이 도착하지 않았어요.';
      }
      render();
    } else renderSources();
  } catch {
    $('#source-count').textContent = '!';
    $('#sources-list').replaceChildren(el('p', '', '검색처 목록을 불러오지 못했습니다.'), button('다시 불러오기', 'text-button', loadConfig));
  }
}
function renderSources() {
  const list = $('#sources-list');
  if (!state.config.length) return;
  // Outstanding requests are not failures. Use the same set as the retry action.
  const ids = new Set(state.query && !state.loading ? incompleteProviderIds(state.config, state.providers) : []);
  if (!ids.size) {
    if (document.activeElement === issueFilter) $('#close-sources').focus();
    issueFilter.setAttribute('aria-pressed', 'false');
  }
  issueFilter.hidden = !ids.size;
  const filtered = issueFilter.getAttribute('aria-pressed') === 'true';
  issueFilter.querySelector('span').textContent = '미완료 ' + ids.size + '곳만 보기';
  const focusedKey = document.activeElement?.dataset.focusKey;
  list.replaceChildren();
  const sections = [
    ['전자도서관', p => !p.externalProvider && !p.physicalProvider],
    ['구독 서비스', p => p.externalProvider],
    ['실물도서', p => p.physicalProvider]
  ];
  for (const [label, matches] of sections) {
    const providers = state.config.filter(p => matches(p) && (!filtered || ids.has(p.id)));
    if (!providers.length) continue;
    const section = el('section', 'source-section');
    section.append(el('h3', '', `${label} · ${providers.length}곳`));
    for (const config of providers) {
      const result = state.providers.find(p => p.providerId === config.id);
      const row = el('div', 'source-row');
      const url = result?.searchURL || config.baseURL?.replace('{searchTerm}', encodeURIComponent(state.query));
      const actions = el('div', 'source-actions');
      const anchor = link(config.name, url);
      anchor.dataset.focusKey = `source:${config.id}`;
      actions.append(anchor);
      const guides = config.subscriptionGuideURL ? el('div', 'source-actions source-access-links') : actions;
      const accessURL = safeURL(config.loginGuideURL || config.loginURL);
      if (!config.externalProvider && !config.physicalProvider && accessURL.startsWith('https://')) {
        const label = config.subscriptionGuideURL ? '소장형 이용 안내' : config.loginGuideURL ? '이용 안내' : config.loginViaHomepage ? '홈에서 로그인' : '로그인';
        const access = link(label, accessURL, 'source-access', `${config.name} ${label}`);
        access.dataset.focusKey = `access:${config.id}`;
        guides.append(access);
      }
      if (config.subscriptionGuideURL) {
        guides.append(link('정회원 로그인', config.loginURL, 'source-access'),
          link('구독형 이용 안내', config.subscriptionGuideURL, 'source-access'));
      }
      row.append(actions);
      const issue = result && sourceIssues([result]).length;
      const status = state.loading && state.retrying.has(config.id) ? '다시 확인 중' : !state.query ? (config.subscriptionGuideURL ? '소장형 검색' : config.libraryModel === 'mixed' ? '대출형·구독형' : config.libraryModel === 'subscription' ? '구독형' : config.physicalProvider ? '실물 대출' : '대출형')
        : !result ? state.loading ? '확인 중' : '확인하지 못함'
          : sourceStatusLabel(result);
      row.append(el('span', `source-state${ids.has(config.id) || issue ? ' is-warning' : result?.books?.length ? ' is-ok' : ''}`, status));
      if (guides !== actions) row.append(guides);
      if (config.subscriptionDescription) row.append(el('p', 'source-description', config.subscriptionDescription));
      if (result?.refreshFailed) {
        const attempted = result.attemptedAt ? formatCheckedAt(result.attemptedAt) + ' 갱신 실패. ' : '';
        row.append(el('p', 'source-description', attempted + '마지막 정상 조회의 소장 정보를 표시합니다.'));
      }
      if (result?.lastKnown) row.append(el('p', 'source-warning', `마지막 정상 조회는 ${formatCheckedAt(result.lastKnown.checkedAt)}이며 검색 결과는 ${result.lastKnown.count}건이었습니다. 현재 소장·대출 상태는 확인되지 않았습니다.`));
      else if (issue && !result.refreshFailed) row.append(el('p', 'source-warning', result.partialResults
        ? `${result.totalResults ?? '?'}개 중 ${result.checkedResults ?? result.books?.length ?? 0}개 확인. ${result.warning || '전체 결과를 확인하지 못했습니다.'}`
        : '연결되지 않아 소장 여부를 확인할 수 없습니다. 도서관에서 직접 검색해 주세요.'));
      if (state.query && !state.loading && (!result || issue)) {
        const retry = button('이 검색처 다시 확인', 'text-button source-retry', () => retrySources([config.id]));
        retry.prepend(icon('refresh'));
        retry.dataset.focusKey = `retry:${config.id}`;
        retry.setAttribute('aria-label', `${config.name} 다시 확인`);
        row.append(retry);
      }
      if (result?.checkedAt) {
        const label = result.refreshFailed ? '마지막 정상 확인' : result.ok ? '확인' : '조회 시도';
        const checked = el('time', 'source-checked', `${formatCheckedAt(result.checkedAt)} ${label}${result.cacheHit && !result.refreshFailed ? ' · 최근 결과' : ''}`);
        checked.dateTime = result.checkedAt;
        row.append(checked);
      }
      section.append(row);
    }
    list.append(section);
  }
  if (focusedKey) [...list.querySelectorAll('[data-focus-key]')].find(node => node.dataset.focusKey === focusedKey)?.focus({ preventScroll: true });
}

// Section heights change as availability and ratings arrive.
const detailNav = $('.detail-nav');
const sections = [...detailNav.querySelectorAll('a:not([href="#q"])')];
let pendingFrame;
function trackSection() {
  if (pendingFrame || $('#search-results').hidden) return;
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = null;
    const offset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const current = sections.filter(a => $(a.hash).getBoundingClientRect().top <= offset + 2).at(-1) || sections[0];
    for (const a of sections) {
      if (a === current) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
  });
}
window.addEventListener('scroll', trackSection, { passive: true });
new ResizeObserver(trackSection).observe($('#search-results'));

const searchHistory = mountSearchHistory({
  update(books) { recent = books; renderSuggestions(); },
  open(book) {
    if (typeof book === 'string') search(book);
    else search(book.title, { selection: book });
  }
});
loadConfig();
const initialQuery = new URL(location.href).searchParams.get('q')?.trim();
if (initialQuery) {
  const record = performance.getEntriesByType('navigation')[0]?.type === 'navigate';
  search(initialQuery, { historyMode: 'replace', view: readSearchView(location.href), record });
}

// Late catalogue results can move the ratings section several screens down.
if (initialQuery && location.hash === '#reader-ratings' &&
    performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') {
  const target = $('#reader-ratings');
  const anchor = new ResizeObserver(() => {
    if (location.hash === '#reader-ratings') target.scrollIntoView({block:'start',behavior:'instant'});
  });
  anchor.observe($('#search-results'));
  const intent = new AbortController();
  function stopFollowing() {
    anchor.disconnect();
    intent.abort();
  }
  for (const event of ['pointerdown','keydown','wheel','touchstart','pagehide','hashchange']) {
    window.addEventListener(event,stopFollowing,{signal:intent.signal,passive:true});
  }
  setTimeout(stopFollowing,60000);
}
displayBooks($('#book-exhibit'), loadShelf());
function refreshShelf() {
  displayBooks($('#book-exhibit'), loadShelf());
  if (state.query) updateSaveButton();
}

// Page restore may skip module initialization. Preserve the user's selection,
// filters and current results, refreshing only providers past their own TTL.
function resumeSearch() {
  if (document.hidden || !navigator.onLine || !state.query || state.stopped) return;
  if ($('#rating-grid').getAttribute('aria-busy') !== 'true') void showRatings(state.query, state.selection);
  if (state.loading) { render(); return; }
  if (state.interruptedOffline) {
    if (!state.config.length) void loadConfig();
    const ids = incompleteProviderIds(state.config, state.providers);
    search(state.query, {preserve:true, fresh:true, providers:ids.length ? ids : undefined});
    return;
  }
  if (state.complete && state.searchedAt) {
    const ids = searchRefreshIds({libraryResults:state.providers, searchedAt:state.searchedAt}, state.config);
    if (ids.length) retrySources(ids);
  }
}
function interruptRatings() {
  cancelRatings();
  $('#rating-grid').setAttribute('aria-busy','false');
  $('#rating-retry').hidden = false;
}
window.addEventListener('pagehide', interruptRatings);
window.addEventListener('offline', () => {
  interruptRatings();
  if (state.query) $('#rating-status').textContent = '오프라인 · 연결되면 다시 확인해요.';
  if (state.loading) state.controller?.abort(new DOMException('인터넷 연결 끊김', 'OfflineError'));
});
window.addEventListener('online', resumeSearch);
document.addEventListener('visibilitychange', resumeSearch);
window.addEventListener('pageshow', event => {
  refreshShelf();
  if (event.persisted) resumeSearch();
});
window.addEventListener('shelf-updated', refreshShelf);
