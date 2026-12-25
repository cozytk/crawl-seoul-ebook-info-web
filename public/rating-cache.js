export const sites = { kyobo: '교보문고', yes24: 'YES24', aladin: '알라딘', sarak: '사락', watcha: '왓챠피디아', goodreads: 'Goodreads', amazon: 'Amazon', librarything: 'LibraryThing' };

export const storage = 'seoul-library:ratings:v1';
const revision = 5;
const transient = new Set(['network_error', 'blocked', 'timeout', 'parse_error']);
export function ratingKey(title, book) {
  return book?.isbn || (book?.author ? JSON.stringify([title, book.author]) : title);
}
export function cache() {
  try {
    const all = JSON.parse(localStorage.getItem(storage));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch { return {}; }
}
function valid(row) {
  return Number.isFinite(row?.rating) && row.rating >= 0 && row.rating <= row.rating_scale &&
    Number.isFinite(row.rating_scale) && row.rating_scale > 0 && row.rating_count !== 0;
}
export function due(record, now = Date.now()) {
  if (record?.version !== 2 || !Array.isArray(record.data?.ratings)) return true;
  const { ratings, statuses = {}, pending } = record.data;
  const age = now - record.time;
  if (!Number.isFinite(age) || age < -60000 || pending || record.lookupRevision < revision) return true;
  const incomplete = Object.keys(sites).some(id => !statuses[id] && !ratings.some(r => r.platform === id));
  if (record.lookupRevision == null && incomplete) return true;
  const retry = incomplete || !ratings.some(valid) || ratings.some(r => r.previous) ||
    Object.values(statuses).some(state => transient.has(state));
  return age >= (retry ? 600000 : 86400000);
}
function fetched(row) {
  const stamp = row?.crawled_at;
  if (typeof stamp !== 'string') return 0;
  return Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(stamp) ? stamp : stamp+'Z') || 0;
}

// A delayed request cannot undo a completed lookup. A newer HTTP response
// can itself contain older cached evidence, so compare each source as well.
export function mergeRecord(old, next, started, title, book) {
  const prior = old?.version === 2 && Array.isArray(old.data?.ratings) ? old.data : null;
  const previousStart = old?.started ?? old?.time;
  if (prior && previousStart > started && previousStart <= Date.now()+60000) return old;
  const rows = new Map((prior?.ratings || []).map(row => [row.platform, row]));
  const statuses = {...prior?.statuses};
  for (const id of Object.keys(sites)) {
    const row = next.ratings.find(item => item?.platform === id);
    const foreign = ['goodreads','amazon','librarything'].includes(id);
    const bound = row?.selected_isbn || (!foreign && row?.isbn);
    const conflict = book?.isbn && bound && bound !== book.isbn;
    const candidate = conflict ? null : row;
    const status = conflict ? 'identity_mismatch' : next.statuses?.[id];
    if (!candidate && !status && next.pending) continue;
    const previous = rows.get(id);
    if (fetched(previous) && fetched(candidate) && fetched(previous) > fetched(candidate)) continue;
    statuses[id] = status || (candidate ? 'done' : 'unavailable');
    const verifiedZero = candidate?.rating_count === 0 && fetched(candidate) > fetched(previous) &&
      !transient.has(status) && (!book?.isbn || candidate.isbn === book.isbn || candidate.selected_isbn === book.isbn);
    if (valid(previous) && !valid(candidate) && !verifiedZero) rows.set(id, {...previous, previous:true});
    else if (candidate) rows.set(id, candidate);
  }
  return {
    title, author:book?.author, publisher:book?.publisher || old?.publisher, version:2,
    lookupRevision:revision, started, time:Date.now(),
    data:{...next, ratings:[...rows.values()], statuses}
  };
}

function locked(name, signal, run) {
  return navigator.locks?.request ? navigator.locks.request(name,{signal},run) : run();
}

export async function lookupRatings(query, book, {force=false, signal, progress} = {}) {
  const key = ratingKey(query,book);
  return locked('ratings:'+key,signal,async () => {
    const saved = cache()[key];
    if (!force && !due(saved)) return saved;
    const started = Date.now();
    const params = new URLSearchParams({ q:book?.isbn || query, ...(book?.author && !book.isbn && {author:book.author}),
      v:String(revision), stream:'1', ...((force || saved?.lookupRevision < revision) && {fresh:String(started)}) });
    const response = await fetch('/api/ratings?'+params,{signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])});
    if (!response.ok) throw Error('평점 응답 오류');
    // Only hold the shared write lock for a synchronous read/merge/write.
    // A navigation may interrupt the stream after any individual source.
    const persist = data => locked(storage,signal,() => {
      signal.throwIfAborted();
      const all = cache();
      const record = mergeRecord(all[key],data,started,query,book);
      if (record !== all[key]) {
        const entries = Object.entries(all).filter(([id]) => id !== key).slice(-99);
        entries.push([key,record]);
        try {
          localStorage.setItem(storage,JSON.stringify(Object.fromEntries(entries)));
          window.dispatchEvent(new CustomEvent('ratings-updated',{detail:key}));
        } catch { /* Private browsing or full storage. The detail view still gets the result. */ }
      }
      return record;
    });
    const data = await readRatingResponse(response,async batch => {
      const item = await persist(batch);
      progress?.(item.data);
    });
    if (!Array.isArray(data?.ratings)) throw Error('평점 응답 형식 오류');
    return persist(data);
  });
}

export async function readRatingResponse(response, onProgress) {
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const rows = new Map();
  const statuses = {};
  let buffer = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value,{stream:!done});
      let end;
      let changed = false;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0,end);
        buffer = buffer.slice(end+1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.done) return event.done;
        if (event.error) throw Error(event.error);
        if (!Object.hasOwn(sites,event.platform)) continue;
        statuses[event.platform] = event.status;
        if (event.row) rows.set(event.platform,event.row);
        changed = true;
      }
      if (changed) await onProgress({ratings:[...rows.values()], statuses:{...statuses}, pending:true});
      if (done) throw Error('평점 연결이 중간에 끊겼어요.');
    }
  } finally { reader.releaseLock(); }
}
