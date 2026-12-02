import { loadShelf, shelfBookKey } from './shelf-model.js';

const prefix = 'seoul-library:watch:';
const due = result => !result || !['now', 'mutual'].includes(result.category);
const nameOf = book => prefix + shelfBookKey(book);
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
      if (!loadShelf().some(item => shelfBookKey(item) === shelfBookKey(book))) return;
      let state = read(name);
      if (!state.key) state.key = crypto.randomUUID();
      const write = () => localStorage.setItem(name, JSON.stringify(state));
      write();
      if (state.id && (!state.polled || Date.now() - state.polled > 300000)) {
        const remote = await request('GET', state.id);
        state.latest = newerSnapshot(state.latest, remote.snapshot);
        if (!['pending', 'running'].includes(remote.status)) {
          delete state.id;
          state.key = crypto.randomUUID();
        }
        state.polled = Date.now();
      }
      const result = newerSnapshot(local, state.latest);
      if (!due(result) && state.id) {
        await request('DELETE', state.id);
        delete state.id;
        state.key = crypto.randomUUID();
      } else if (due(result) && !state.id) {
        write();
        const alreadyChecked = Boolean(result?.searchedAt && Date.now() - Date.parse(result.searchedAt) < 86400000);
        const { id } = await request('POST', null, { book, key: state.key, alreadyChecked });
        if (!id) throw Error('watch');
        state.id = id;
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
