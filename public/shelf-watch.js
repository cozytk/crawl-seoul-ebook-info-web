import { isReadingActive, loadShelf, needsDailyCheck, shelfBook, shelfBookKey, shelfWorkKey, SHELF_CHECK_INTERVAL } from './shelf-model.js';

const prefix = 'seoul-library:watch:';
export const WATCH_POLL_MS = 120_000;
const nameOf = book => prefix + shelfBookKey(book);
// Older versions keyed one watch per title and author. Move its registration
// before polling or pruning so an existing edition keeps the same watch.
export function migrateWatchKeys(books) {
  for (const book of books) {
    const name = nameOf(book);
    const old = prefix + shelfWorkKey(book);
    if (old === name || books.some(item => nameOf(item) === old)) continue;
    try {
      const value = localStorage.getItem(old);
      if (!value) continue;
      const saved = localStorage.getItem(name);
      if (saved !== null && saved !== value) continue;
      localStorage.setItem(name,value);
      localStorage.removeItem(old);
    } catch { /* Leave the original registration available for another attempt. */ }
  }
}
function read(name) {
  try { return JSON.parse(localStorage.getItem(name)) || {}; } catch { return {}; }
}
function locked(name, task) {
  return navigator.locks ? navigator.locks.request(name, task) : task();
}
async function request(method, id, body) {
  const response = await fetch('/api/watches', {
    method, keepalive: method !== 'GET', cache: 'no-store', signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json', ...(id && { Authorization: 'Bearer ' + id }) },
    ...(body && { body: JSON.stringify(body) })
  });
  if (response.status === 404 && id) return { status: 'missing' };
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error('watch');
  return response.json();
}
export function watchState(book) { return read(nameOf(book)); }
export function newerSnapshot(local, remote) {
  return remote?.searchedAt && (!local?.searchedAt || remote.searchedAt > local.searchedAt) ? remote : local;
}
export async function syncWatch(book, local) {
  const name = nameOf(book);
  try {
    return await locked(name, async () => {
      const current = loadShelf().find(item => shelfBookKey(item) === shelfBookKey(book));
      if (!current) return;
      const state = read(name);
      const write = () => localStorage.setItem(name, JSON.stringify(state));
      const release = () => {
        delete state.id;
        delete state.nextCheckAt;
        delete state.polled;
        delete state.key;
        write();
      };
      if (!isReadingActive(current)) {
        if (state.id) await request('DELETE', state.id);
        if (state.id || state.error) {
          delete state.error;
          release();
        }
        return state;
      }
      if (state.id && (!state.polled || Date.now() - state.polled >= WATCH_POLL_MS ||
        (state.polled < Date.parse(state.nextCheckAt) && Date.now() >= Date.parse(state.nextCheckAt)))) {
        const remote = await request('GET', state.id);
        state.latest = newerSnapshot(state.latest, remote.snapshot);
        if (!['pending', 'running'].includes(remote.status)) release();
        else {
          if (remote.snapshot?.searchedAt) {
            state.nextCheckAt = new Date(Date.parse(remote.snapshot.searchedAt) + SHELF_CHECK_INTERVAL).toISOString();
          }
          state.polled = Date.now();
        }
      }
      const result = newerSnapshot(local, state.latest);
      if (!needsDailyCheck(result) && state.id) {
        await request('DELETE', state.id);
        release();
      } else if (needsDailyCheck(result) && !state.id) {
        state.key ||= crypto.randomUUID();
        write();
        // Status changes are local to the bookshelf and don't change book identity.
        const { title, author, isbn } = shelfBook(current);
        const selection = author ? { title, author, isbn } : title;
        const { id, nextCheckAt } = await request('POST', null, { book: selection, key: state.key, lastCheckedAt: result?.searchedAt });
        if (!id) throw Error('watch');
        state.id = id;
        state.nextCheckAt = nextCheckAt;
        state.polled = Date.now();
      }
      delete state.error;
      write();
      return state;
    });
  } catch {
    const state = read(name);
    try { localStorage.setItem(name, JSON.stringify({ ...state, error: true })); } catch { /* Local-only session */ }
  }
}
export async function pruneWatches() {
  const kept = new Set(loadShelf().map(nameOf));
  let keys;
  try { keys = Object.keys(localStorage); } catch { return; }
  const names = keys.filter(key => key.startsWith(prefix) && !kept.has(key));
  await Promise.all(names.map(name => locked(name, async () => {
    if (loadShelf().some(book => nameOf(book) === name)) return;
    const state = read(name);
    if (state.id) await request('DELETE', state.id);
    localStorage.removeItem(name);
  }).catch(() => {})));
}
