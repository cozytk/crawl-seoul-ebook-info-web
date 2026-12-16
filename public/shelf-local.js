import { initialTitles, registerTitles, shelfBookKey, SHELF_KEY } from './shelf-books.js';
import { emptyShelf, seedShelf, editFilter, editShelf, mergeShelves, shelfTitles, validShelf, shelfReasons, editReason } from './shelf-replica.js';

export const OWNER_KEY = 'seoul-library:shelf-owner:v1';
export const CODE_KEY = 'seoul-library:history-code:v1';
const FILTER_KEY = 'seoul-library:shelf-filters:v1';
// Until the first connection, commit annotations and membership in one local snapshot.
const LOCAL = 'local';
export const scopeKey = group => 'seoul-library:shelf-replica:v1:' + (group || LOCAL);
// The local archive name cannot be used as a connection credential.
export async function shelfGroupId(code) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('shelf-scope:' + code));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join('');
}
export function shelfOwner() {
  try { return localStorage.getItem(OWNER_KEY); } catch { return null; }
}
const read = key => JSON.parse(localStorage.getItem(key) || 'null');

function legacyTitles() {
  const items = read(SHELF_KEY);
  if (items !== null && !Array.isArray(items)) throw Error('책장 저장 형식을 확인해 주세요.');
  return items === null ? null : registerTitles([], items).titles;
}

function ledger(group) {
  const state = read(scopeKey(group));
  if (state !== null && !validShelf(state)) throw Error('이 기기에 저장된 책장을 읽지 못했어요.');
  return state;
}

export function loadShelf() {
  try {
    const owner = shelfOwner();
    const state = ledger(owner);
    if (state) return shelfTitles(state);
    return legacyTitles() ?? [...initialTitles];
  } catch { return [...initialTitles]; }
}

export function loadFilters() {
  try {
    const owner = shelfOwner();
    return (owner ? ledger(owner)?.filters : read(FILTER_KEY)) || {};
  } catch { return {}; }
}

// Read the previous group's ledger again only when its original code is used.
// An untouched starter shelf on a second device should adopt an existing group.
export function outgoingShelf(group, hasRemoteShelf, remote, sent) {
  const state = ledger(group);
  if (state) return state;
  if (shelfOwner() && shelfOwner() !== group) return emptyShelf();
  const local = ledger(null);
  if (local) {
    // A first link imports live books, never unrelated local membership deletions.
    const seeded = seedShelf(shelfTitles(local),loadFilters());
    // An existing group may have added this edition after setup (member > 0).
    // Bind a standalone note only to that live membership. Never import a local
    // deletion over a group note, or replace a group deletion with stale text.
    const linked = new Map(remote?.books?.map(row => [row.key,row]));
    const existing = remote ? shelfReasons(remote) : new Map();
    const pending = new Map(sent?.reasons?.map(note => [note.key,note]));
    const localNotes = shelfReasons(local);
    const notes = [];
    for (const row of seeded.books) {
      const note = localNotes.get(row.key);
      const previous = pending.get(row.key);
      const target = linked.get(row.key);
      if (!note?.rev || target?.book === null || (!previous && (!note.text || existing.get(row.key)?.rev))) continue;
      if (previous && target?.member !== previous.member) continue;
      if (target?.member) row.member = row.edit = target.member;
      notes.push({ ...note, member:row.member });
    }
    return mergeShelves({ ...seeded, reasons:notes });
  }
  return seedShelf(legacyTitles() ?? (hasRemoteShelf ? [] : initialTitles), loadFilters());
}

function writeLedger(group, state) {
  if (!validShelf(state)) throw Error('책장 크기나 저장 형식을 확인해 주세요. 기존 책장은 보관돼 있어요.');
  const key = scopeKey(group);
  const json = JSON.stringify(state);
  if (localStorage.getItem(key) !== json) localStorage.setItem(key,json);
}

export function acceptShelf(group, remote, sent) {
  if (!validShelf(remote)) throw Error('서버의 책장을 확인하지 못했어요. 이 기기의 책장은 보관돼 있어요.');
  const previous = ledger(group);
  const owner = shelfOwner();
  let next = mergeShelves(remote, outgoingShelf(group,true,remote,sent));
  if (!owner && sent) {
    const standalone = ledger(null);
    const current = standalone ? shelfTitles(standalone) : legacyTitles();
    if (current) next = editShelf(next,shelfTitles(sent),current);
  }
  if (owner === group && JSON.stringify(previous) === JSON.stringify(next)) return;
  writeLedger(group, next);
  localStorage.setItem(OWNER_KEY,group);
  if (!owner) try { localStorage.removeItem(scopeKey(null)); } catch { /* Already saved under the group. */ }
  try { localStorage.setItem(SHELF_KEY,JSON.stringify(shelfTitles(next))); } catch { /* The ledger is already durable locally. */ }
  window.dispatchEvent(new Event('shelf-updated'));
}

export function loadReasons() {
  const state = ledger(shelfOwner());
  return state?.reasons?.length ? shelfReasons(state) : new Map();
}

function snapshot() {
  const owner = shelfOwner();
  const current = ledger(owner);
  if (owner && !current) throw Error('연결된 책장을 다시 확인해 주세요.');
  return current || seedShelf(legacyTitles() ?? initialTitles);
}

export function reasonSnapshot(key) {
  const reason = shelfReasons(snapshot()).get(key);
  if (!reason) throw Error('책장에서 이 책을 찾지 못했어요.');
  return reason;
}

export function saveReason(owner, before, value) {
  if (owner !== shelfOwner()) throw Error('연결된 책장이 바뀌었어요. 다시 열어 주세요.');
  const next = editReason(snapshot(),before,value);
  try { writeLedger(owner,next); }
  catch { throw Error('이 기기에 메모를 저장하지 못했어요. 저장 공간을 확인해 주세요.'); }
  window.dispatchEvent(new Event('shelf-edited'));
  window.dispatchEvent(new Event('shelf-updated'));
}

export function saveShelf(titles, before = loadShelf(), restore) {
  try {
    const owner = shelfOwner();
    const state = ledger(owner);
    if (owner || state) {
      if (!state) return false;
      let next = editShelf(state,before,titles);
      if (restore?.text && !before.some(book => shelfBookKey(book) === restore.key)) {
        const added = shelfReasons(next).get(restore.key);
        if (added && !added.rev) next = editReason(next, added, restore.text);
      }
      writeLedger(owner,next);
      try { localStorage.setItem(SHELF_KEY,JSON.stringify(shelfTitles(next))); } catch { /* The replica is authoritative. */ }
    } else {
      localStorage.setItem(SHELF_KEY,JSON.stringify(titles));
    }
    window.dispatchEvent(new Event('shelf-edited'));
    return true;
  } catch { return false; }
}

export function saveFilter(key,value) {
  try {
    const owner = shelfOwner();
    if (owner) {
      const state = ledger(owner);
      if (!state) return;
      writeLedger(owner,editFilter(state,key,value));
    } else {
      const next = editFilter({...emptyShelf(),filters:loadFilters()},key,value);
      localStorage.setItem(FILTER_KEY,JSON.stringify(next.filters));
    }
    window.dispatchEvent(new Event('shelf-edited'));
  } catch { /* The visible filter still works in this tab. */ }
}
