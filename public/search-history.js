import { acceptArchive, outgoingArchive } from './list-archive-local.js';
import { createHistoryDialog } from './history-dialog.js';
import { acceptShelf, CODE_KEY, OWNER_KEY, outgoingShelf, shelfGroupId, shelfOwner } from './shelf-local.js';
import { emptyHistory, mergeHistory, SYNC_CODE_PATTERN } from './history-model.js';

const HISTORY_KEY = 'seoul-library:history:v1';
const DEVICE_KEY = 'seoul-library:history-device:v1';
const LEGACY_KEY = 'seoul-library:recent';
const INTERVAL = 30_000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function read(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* Keep the current tab usable when site data is disabled. */ }
}

function readHistory() {
  try {
    const saved = read(HISTORY_KEY);
    if (saved) return mergeHistory(JSON.parse(saved));
    const legacy = JSON.parse(read(LEGACY_KEY) || '[]');
    return Array.isArray(legacy)
      ? mergeHistory({ entries: legacy.slice(0, 4).map((book, index) => ({ book, at: 4 - index })) })
      : emptyHistory();
  } catch { return emptyHistory(); }
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return 'sls1-' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

async function exchange(code, state, device) {
  const response = await fetch('/api/history-sync', {
    method: state ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + code, 'X-History-Device': device, ...(state && { 'Content-Type': 'application/json' }) },
    ...(state && { body: JSON.stringify(state) }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    const error = new Error(response.status === 413 ? '책장이 동기화 용량을 초과했어요. 이 기기의 책장은 그대로 보관돼요.' : response.status === 404
      ? '연결 코드를 찾을 수 없어요. 연결된 기기에서 동기화한 뒤 코드를 다시 확인해 주세요.'
      : '서버에 연결하지 못했어요. 기록은 이 기기에 보관했어요.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export function mountSearchHistory(onChange) {
  const dialog = createHistoryDialog(onChange.shelf);
  const status = dialog.querySelector('#history-status');
  const actions = dialog.querySelector('#history-connected');
  const setup = dialog.querySelector('#history-setup');
  const form = dialog.querySelector('#history-connect');
  const input = dialog.querySelector('#history-code');
  const secret = dialog.querySelector('#history-secret');
  let code = read(CODE_KEY);
  let state = readHistory();
  let stateOwner = read(OWNER_KEY);
  const device = read(DEVICE_KEY) || newCode().slice(5);
  store(DEVICE_KEY, device);
  let pending;
  let rerun;
  let busy = false;
  let message = '';

  function persist(next) {
    const serialized = JSON.stringify(next);
    const changed = serialized !== JSON.stringify(state);
    state = next;
    if (serialized !== read(HISTORY_KEY)) store(HISTORY_KEY, serialized);
    if (changed) render();
  }

  function historyFor(target) {
    const owner = shelfOwner();
    if (!owner || owner === target) return owner === stateOwner ? mergeHistory(state, readHistory()) : readHistory();
    const saved = read(HISTORY_KEY + ':' + target);
    return saved ? mergeHistory(JSON.parse(saved)) : emptyHistory();
  }

  function accept(target, remote, sent) {
    const oldOwner = shelfOwner();
    const history = mergeHistory(historyFor(target), remote);
    if (oldOwner && oldOwner !== target) localStorage.setItem(HISTORY_KEY + ':' + oldOwner, JSON.stringify(readHistory()));
    acceptArchive(target, remote.archive);
    acceptShelf(target, remote.shelf, sent);
    window.dispatchEvent(new Event('list-archive-updated'));
    stateOwner = target;
    persist(history);
  }

  function render() {
    actions.hidden = !code;
    setup.hidden = Boolean(code);
    for (const control of dialog.querySelectorAll('[data-connect-control]')) control.disabled = busy;
    if (status.textContent !== message) status.textContent = message;
    dialog.querySelector('#history-clear-all').disabled = !state.entries.length || busy;
    const list = dialog.querySelector('#history-items');
    const signature = JSON.stringify(state.entries);
    if (list.dataset.signature !== signature) {
      list.replaceChildren(...state.entries.map(({ book }) => {
        const node = document.createElement('li');
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'text-button';
        choice.textContent = typeof book === 'string' ? book : book.title + ' · ' + book.author;
        choice.addEventListener('click', () => { dialog.close(); onChange.open(book); });
        node.append(choice);
        return node;
      }));
      list.dataset.signature = signature;
      onChange.update(state.entries.map(entry => entry.book));
    }
    dialog.querySelector('#history-empty').hidden = Boolean(state.entries.length);
  }

  function synchronize({ quiet = false, retry = false } = {}) {
    if (!code || busy) return;
    if (pending) {
      if (!quiet) {
        rerun = { retry: retry || rerun?.retry };
        message = '책장과 검색 기록 동기화 중…';
        render();
      }
      return;
    }
    const currentCode = code;
    const active = () => code === currentCode && read(CODE_KEY) === currentCode;
    if (!quiet) { message = '책장과 검색 기록 동기화 중…'; render(); }
    pending = (async () => {
      const target = await shelfGroupId(currentCode);
      if (!active()) return;
      let remote;
      // Older versions already had a code but only stored search history.
      // Inspect the group before deciding whether untouched starter books belong to it.
      if (shelfOwner() !== target) {
        try { remote = await exchange(currentCode, undefined, device); }
        catch (error) { if (error.status !== 404) throw error; }
      }
      for (const delay of retry ? [0, 700, 1700] : [0]) {
        if (delay) await wait(delay);
        if (!active()) return;
        const shelf = outgoingShelf(target, Boolean(remote?.shelf), remote?.shelf);
        const outgoing = { ...mergeHistory(historyFor(target), remote), shelf, archive:outgoingArchive(target) };
        try {
          remote = await exchange(currentCode, outgoing, device);
        } catch (error) {
          const transient = !error.status || error.status === 429 || error.status >= 500;
          if (!retry || !transient || delay === 1700) throw error;
          continue;
        }
        if (!active()) return;
        accept(target, remote, shelf);
        // A successful write is acknowledged immediately. A brief background
        // readback gives regional caches time to expose another device's write.
        if (retry) setTimeout(() => { if (active()) synchronize({ quiet: true }); }, 1700);
        break;
      }
      message = '책장과 검색 기록을 동기화했어요.';
    })().catch(error => {
      if (active()) message = error.status === 413 ? error.message : '동기화가 지연되고 있어요. 책장은 이 기기에 보관하고 다시 시도합니다.';
    }).finally(() => {
      pending = null;
      render();
      if (rerun) {
        const next = rerun;
        rerun = undefined;
        synchronize(next);
      }
    });
    return pending;
  }

  async function connect(value, create = false) {
    if (busy || code) return;
    if (!SYNC_CODE_PATTERN.test(value)) {
      message = '동기화 코드 전체를 붙여넣어 주세요.';
      render();
      return;
    }
    busy = true;
    message = '책장과 검색 기록을 가져오는 중…';
    render();
    try {
      const target = await shelfGroupId(value);
      let remote = emptyHistory();
      if (!create) {
        for (const delay of [0, 700, 1700]) {
          if (delay) await wait(delay);
          try { remote = await exchange(value, undefined, device); break; }
          catch (error) { if (error.status !== 404 || delay === 1700) throw error; }
        }
      }
      const shelf = outgoingShelf(target, Boolean(remote.shelf), remote.shelf);
      const outgoing = { ...mergeHistory(historyFor(target), remote), shelf, archive:outgoingArchive(target) };
      const updated = await exchange(value, outgoing, device);
      if (read(CODE_KEY) && read(CODE_KEY) !== value) throw Error('다른 탭에서 이미 다른 코드에 연결했어요.');
      accept(target, updated, shelf);
      localStorage.setItem(CODE_KEY, value);
      code = value;
      input.value = '';
      message = read(CODE_KEY) === code
        ? '이 기기를 연결했어요.'
        : '이 탭에서 연결했어요. 브라우저에서 사이트 저장을 허용하면 다음에도 연결이 유지돼요.';
      if (create) showCode();
    } catch (error) {
      message = error.message;
    } finally {
      busy = false;
      render();
    }
  }

  function showCode() {
    secret.value = code || '';
    secret.closest('label').hidden = !code;
  }

  async function copy(link = false) {
    if (!code) return;
    const url = new URL('/search', location.origin);
    url.hash = 'history-sync=' + code;
    const value = link ? url.href : code;
    try {
      await navigator.clipboard.writeText(value);
      message = link ? '연결 링크를 복사했어요.' : '연결 코드를 복사했어요.';
    } catch {
      showCode();
      secret.value = value;
      secret.focus();
      secret.select();
      message = '선택된 내용을 복사해 주세요.';
    }
    render();
  }

  const openHistory = () => {
    if (onChange.shelf) dialog.querySelector('#history-settings').open = true;
    dialog.showModal();
    synchronize({ quiet: true });
  };
  document.querySelector('#open-history').addEventListener('click', openHistory);
  if (location.hash === '#history') {
    history.replaceState(history.state, '', location.pathname + location.search);
    openHistory();
  }
  dialog.querySelector('#close-history').addEventListener('click', () => dialog.close());
  dialog.querySelector('#history-create').addEventListener('click', () => void connect(newCode(), true));
  dialog.querySelector('#history-copy').addEventListener('click', () => void copy());
  dialog.querySelector('#history-copy-link').addEventListener('click', () => void copy(true));
  dialog.querySelector('#history-refresh').addEventListener('click', () => synchronize({ retry: true }));
  dialog.querySelector('#history-disconnect').addEventListener('click', () => {
    code = null;
    store(CODE_KEY, null);
    showCode();
    message = '이 기기의 연결을 해제했어요. 이 기기에 저장한 기록은 남아 있어요.';
    render();
  });
  dialog.querySelector('#history-clear-all').addEventListener('click', () => {
    if (!window.confirm(code ? '연결된 모든 기기의 검색 기록을 지울까요?' : '이 기기의 검색 기록을 지울까요?')) return;
    const previous = mergeHistory(state, readHistory());
    persist({ clearedAt: Math.max(Date.now(), previous.clearedAt + 1, (previous.entries[0]?.at || 0) + 1), entries: [] });
    message = '검색 기록을 지웠어요.';
    render();
    synchronize();
  });
  form.addEventListener('submit', event => { event.preventDefault(); void connect(input.value.trim()); });

  render();
  const invite = new URLSearchParams(location.hash.slice(1)).get('history-sync');
  if (invite !== null) {
    dialog.querySelector('#history-settings').open = true;
    const url = new URL(location.href);
    url.hash = '';
    history.replaceState(history.state, '', url);
    dialog.showModal();
    if (code && invite !== code) {
      message = '이 기기는 이미 연결되어 있어요. 다른 책장을 연결하려면 이 기기의 연결부터 해제해 주세요.';
      render();
    } else if (code) synchronize();
    else void connect(invite);
  } else synchronize({ quiet: true });
  window.addEventListener('shelf-edited', () => synchronize());
  window.addEventListener('online', () => synchronize());
  window.addEventListener('pageshow', () => {
    code = read(CODE_KEY);
    stateOwner = shelfOwner();
    persist(readHistory());
    render();
    synchronize({ quiet:true });
  });
  window.addEventListener('storage', event => {
    if (event.key === HISTORY_KEY) {
      const owner = shelfOwner();
      const next = owner === stateOwner ? mergeHistory(state, readHistory()) : readHistory();
      stateOwner = owner;
      persist(next);
    } else if (event.key === CODE_KEY) {
      code = read(CODE_KEY);
      showCode();
      if (code) synchronize();
      else { message = '이 기기의 연결을 해제했어요.'; render(); }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) synchronize({ quiet: true });
  });
  setInterval(() => { if (!document.hidden) synchronize({ quiet: true }); }, INTERVAL);
  return {
    record(book) {
      const previous = mergeHistory(state, readHistory());
      persist(mergeHistory(previous, {
        entries: [{ book, at: Math.max(Date.now(), (previous.entries[0]?.at || 0) + 1, previous.clearedAt + 1) }]
      }));
      synchronize();
    }
  };
}
