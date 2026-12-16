import { READING_STATES, readingStatus, registerTitles, shelfBook, shelfBookKey, shelfWorkKey, updateReadingStatus } from './shelf-books.js';

export const REASON_LIMIT = 200;
export const MAX_SHELF_RECORDS = 4000;
export const emptyShelf = () => ({ books: [], filters: {} });
const integer = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER - 1;
const cmp = (a, b) => a < b ? -1 : Number(a > b);
const supportedViews = ['all', 'available', 'waiting', 'sam'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function validFilter(key, value) {
  return key === 'view' ? supportedViews.includes(value) : key === 'reading' &&
    Array.isArray(value) && value.length <= Object.keys(READING_STATES).length && value.every(v => Object.hasOwn(READING_STATES, v));
}

export function validShelf(state) {
  if (!Array.isArray(state?.books) || state.books.length > MAX_SHELF_RECORDS || !state.filters || typeof state.filters !== 'object' || Array.isArray(state.filters)) return false;
  const keys = new Set();
  for (const row of state.books) {
    if (typeof row?.key !== 'string' || !row.key.length || row.key.length > 1200 || keys.has(row.key) ||
        !integer(row.member) || !integer(row.edit) || !integer(row.order) || row.edit < row.member) return false;
    if (Object.keys(row).some(key => !['key','member','edit','order','book'].includes(key))) return false;
    keys.add(row.key);
    if (row.book !== null) {
      const [book] = registerTitles([], [row.book]).titles;
      if (!book || shelfBookKey(book) !== row.key || !same(book, row.book)) return false;
    }
  }
  if (state.reasons !== undefined) {
    if (!Array.isArray(state.reasons) || state.reasons.length > keys.size) return false;
    const live = new Map(state.books.filter(row => row.book).map(row => [row.key, row.member]));
    for (const reason of state.reasons) {
      if (!reason || !live.has(reason.key) || live.get(reason.key) !== reason.member ||
          !integer(reason.generation) || !integer(reason.rev) || Object.keys(reason).length !== 5 ||
          typeof reason.text !== 'string' || reason.text.length > REASON_LIMIT ||
          reason.text !== reason.text.trim() || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(reason.text)) return false;
      live.delete(reason.key);
    }
  }
  return Object.entries(state.filters).every(([key, data]) => integer(data?.rev) && Object.keys(data).length === 2 && validFilter(key, data.value));
}

// Membership changes only on add/remove. An edit of an old membership can
// never overwrite its deletion, even after editing another book many times.
function compareRow(a, b) {
  return cmp(a.member, b.member) || cmp(a.book === null, b.book === null) || cmp(a.edit, b.edit) ||
    cmp(a.book && readingStatus(a.book) !== 'planned', b.book && readingStatus(b.book) !== 'planned') ||
    cmp(JSON.stringify(a.book), JSON.stringify(b.book)) || cmp(b.order, a.order);
}

// Private annotations never become part of a book sent to search, ratings, or watches.
// Deletion wins within a generation. Only an explicit rewrite after deletion starts the next.
function newerReason(a, b) {
  if (!a || !b) return a || b;
  return (cmp(a.generation, b.generation) || cmp(!a.text, !b.text) ||
    cmp(a.rev, b.rev) || cmp(a.text, b.text)) > 0 ? a : b;
}

export function mergeShelves(...sources) {
  const books = new Map();
  const filters = {};
  for (const state of sources.filter(Boolean)) {
    for (const row of state.books) {
      const old = books.get(row.key);
      if (!old || compareRow(row, old) > 0) books.set(row.key, row);
    }
    for (const [key, data] of Object.entries(state.filters)) {
      const old = filters[key];
      if (!old || (cmp(data.rev, old.rev) || cmp(JSON.stringify(data.value), JSON.stringify(old.value))) > 0) filters[key] = data;
    }
  }
  const reasons = new Map();
  for (const source of sources) {
    for (const reason of source?.reasons || []) {
      const row = books.get(reason.key);
      if (!row?.book || row.member !== reason.member) continue;
      reasons.set(row.key, newerReason(reason, reasons.get(row.key)));
    }
  }
  const state = { books: [...books.values()].sort((a,b) => cmp(a.key,b.key)), filters };
  if (reasons.size) state.reasons = [...reasons.values()].sort((a,b) => cmp(a.key,b.key));
  return state;
}

export function seedShelf(titles, filters = {}) {
  return mergeShelves({ books: registerTitles([], titles).titles.map((book, order) => ({
    key: shelfBookKey(book), member: 0, edit: 0, order, book
  })), filters });
}

function visibleRows(state) {
  const reasons = new Map((state.reasons || []).map(r => [r.key,r]));
  const live = state.books.filter(row => row.book !== null);
  const rows = new Map(live.map(row => [row.key,row]));
  const matches = new Map();
  // A less-specific legacy entry can contribute its status only if a single
  // visible book matches it. Never collapse two distinct ISBNs.
  function aliases(row) {
    const title = shelfBookKey(shelfBook(row.book).title);
    return [...new Set([shelfWorkKey(row.book), title])].filter(key => key !== row.key);
  }
  for (const row of live) {
    for (const key of aliases(row)) matches.set(key, true);
  }
  const leaves = live.filter(row => !matches.has(row.key));
  const counts = new Map();
  for (const row of leaves) {
    for (const key of aliases(row)) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const visible = leaves.map(row => {
    let chosen = row;
    let reason = reasons.get(row.key);
    const legacyNotes = [];
    let order = row.order;
    for (const key of aliases(row)) {
      const alias = rows.get(key);
      if (!alias || counts.get(key) !== 1) continue;
      order = Math.min(order,alias.order);
      const legacy = reasons.get(key);
      if (legacy?.text) legacyNotes.push(legacy);
      reason = newerReason(reason, legacy);
      if (alias.edit > chosen.edit || (alias.edit === chosen.edit &&
          readingStatus(chosen.book) === 'planned' && readingStatus(alias.book) !== 'planned')) chosen = alias;
    }
    return { ...row, order, reason, legacyNotes, book: updateReadingStatus(row.book,readingStatus(chosen.book)) };
  });
  return visible.sort((a,b) => a.order - b.order || cmp(a.key,b.key));
}

export function shelfTitles(state) {
  return visibleRows(state).map(row => row.book);
}

function noteSnapshot({key, member, reason}) {
  return { key, member, generation:reason?.generation ?? 0, rev:reason?.rev ?? 0, text:reason?.text ?? '' };
}

export function shelfReasons(state) {
  return new Map(visibleRows(state).map(row => [row.key, noteSnapshot(row)]));
}

export function editReason(state, before, value) {
  const row = visibleRows(state).find(row => row.key === before?.key);
  const current = row && noteSnapshot(row);
  if (!current || !same(current,before)) throw Error('책이나 메모가 바뀌었어요. 다시 열어 확인해 주세요.');
  const text = value.replace(/\r\n?/g,'\n').trim();
  if (text === current.text) return state;
  // A first link can combine a title-only note with the selected edition.
  // Erase those obsolete copies too, so a second edition cannot uncover them.
  const retired = row.legacyNotes.map(old => ({ ...old, rev:old.rev + 1, text:'' }));
  const rewrite = text && ((!current.text && current.rev > 0) || retired.length > 0);
  const generation = current.generation + (rewrite ? 1 : 0);
  const reason = { ...current, generation, rev:current.rev + 1, text };
  const next = mergeShelves(state,{books:[], filters:{}, reasons:[reason,...retired]});
  if (!validShelf(next)) throw Error('메모는 200자 이내의 일반 텍스트로 입력해 주세요.');
  return next;
}

function nextRevision(state) {
  return 1 + Math.max(0, ...state.books.map(r => r.edit), ...Object.values(state.filters).map(f => f.rev));
}

export function editShelf(state, before, after) {
  const prev = new Map(before.map(b => [shelfBookKey(b),b]));
  const next = new Map(after.map(b => [shelfBookKey(b),b]));
  const records = new Map(state.books.map(r => [r.key,r]));
  const reasons = [...(state.reasons || [])];
  const rev = nextRevision(state);
  let order = Math.max(-1, ...state.books.map(r => r.order));
  function remove(key) {
    if (next.has(key)) return;
    const old = records.get(key);
    records.set(key, { key, member:rev, edit:rev, order:old?.order ?? 0, book:null });
  }
  for (const [key, book] of prev) {
    if (next.has(key)) continue;
    remove(key);
    // A later migration of a title-only legacy row must not resurrect this book.
    if (shelfBook(book).author) remove(shelfBookKey(shelfBook(book).title));
    if (key !== shelfWorkKey(book)) remove(shelfWorkKey(book));
  }
  for (const [key, book] of next) {
    const old = records.get(key);
    if (same(prev.get(key), book)) continue;
    if (prev.has(key) && old?.book === null) continue;
    const member = old?.book ? old.member : rev;
    const plainKey = shelfBookKey(shelfBook(book).title);
    const upgraded = [shelfWorkKey(book), plainKey].find(alias => prev.has(alias) && !next.has(alias));
    const position = old?.order ?? records.get(upgraded)?.order ?? ++order;
    if (upgraded) {
      const reason = reasons.find(r => r.key === upgraded);
      if (reason) reasons.push({ ...reason, key, member });
    }
    records.set(key, { key, member, edit:rev, order:position, book });
  }
  return mergeShelves({books:[...records.values()], filters:state.filters, reasons});
}

export function editFilter(state, key, value) {
  if (!validFilter(key,value) || same(state.filters[key]?.value,value)) return state;
  return { ...state, filters:{ ...state.filters, [key]:{rev:nextRevision(state), value} } };
}
