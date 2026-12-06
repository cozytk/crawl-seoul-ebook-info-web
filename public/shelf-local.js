import { initialTitles, registerTitles, SHELF_KEY } from './shelf-books.js';
import { emptyShelf, seedShelf, editFilter, editShelf, mergeShelves, shelfTitles, validShelf } from './shelf-replica.js';

export const OWNER_KEY = 'seoul-library:shelf-owner:v1';
export const CODE_KEY = 'seoul-library:history-code:v1';
const FILTER_KEY = 'seoul-library:shelf-filters:v1';
export const scopeKey = group => 'seoul-library:shelf-replica:v1:' + group;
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
    const state = owner && ledger(owner);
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
export function outgoingShelf(group, hasRemoteShelf) {
  const state = ledger(group);
  if (state) return state;
  if (shelfOwner() && shelfOwner() !== group) return emptyShelf();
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
  let next = mergeShelves(remote, outgoingShelf(group,true));
  if (!owner && sent) {
    const current = legacyTitles();
    if (current) next = editShelf(next,shelfTitles(sent),current);
  }
  if (owner === group && JSON.stringify(previous) === JSON.stringify(next)) return;
  writeLedger(group, next);
  localStorage.setItem(OWNER_KEY,group);
  try { localStorage.setItem(SHELF_KEY,JSON.stringify(shelfTitles(next))); } catch { /* The ledger is already durable locally. */ }
  window.dispatchEvent(new Event('shelf-updated'));
}

export function saveShelf(titles, before = loadShelf()) {
  try {
    const owner = shelfOwner();
    if (owner) {
      const state = ledger(owner);
      if (!state) return false;
      const next = editShelf(state,before,titles);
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
