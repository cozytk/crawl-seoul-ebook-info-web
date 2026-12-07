// Each list keeps its identity while its title or URL is edited. A deletion wins
// over edits to that membership, including offline edits made after many revisions.
export const defaultList = {
  id: '457b4fcea8b1dac08774f6c7ff45a2b073cb05e88906556d1d86d8951f95fa2b',
  generation: 0, rev: 0,
  item: { title: '알라딘 2030 인문 대상 (2026)', url: 'https://www.aladin.co.kr/humanities-award/2026.aspx' }
};

const maximumRecords = 2000;
const integer = value => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER - 1;
const compare = (a,b) => a === b ? 0 : a < b ? -1 : 1;

export function listEntry(title, address) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 160 || /[\u0000-\u001f\u007f]/.test(title))
    throw Error('제목을 160자 이내로 입력해 주세요.');
  if (typeof address === 'string' && /^https?:\/\//i.test(address.trim()) && !/[\u0000-\u001f\u007f]/.test(address)) {
    try {
      const url = new URL(address.trim());
      if (url.hostname && !url.username && !url.password && url.href.length <= 2048)
        return { title:title.trim(), url:url.href };
    } catch { /* The field shows the same validation message for malformed links. */ }
  }
  throw Error('사용자 이름·비밀번호가 없는 http 또는 https 주소를 입력해 주세요.');
}

export function validArchive(rows) {
  if (!Array.isArray(rows) || rows.length > maximumRecords) return false;
  const ids = new Set();
  return rows.every(row => {
    if (typeof row?.id !== 'string' || !/^[a-f0-9]{64}$/.test(row.id) || ids.has(row.id) ||
        !integer(row.generation) || !integer(row.rev) ||
        Object.keys(row).some(k => !['id','generation','rev','item'].includes(k))) return false;
    ids.add(row.id);
    if (row.item === null) return true;
    try {
      const {title,url} = listEntry(row.item.title,row.item.url);
      return title === row.item.title && url === row.item.url && Object.keys(row.item).length === 2;
    } catch { return false; }
  });
}

function compareRows(a,b) {
  return compare(a.generation,b.generation) || compare(a.item === null,b.item === null) ||
    compare(a.rev,b.rev) || compare(a.item?.title,b.item?.title) || compare(a.item?.url,b.item?.url);
}

export function mergeArchive(...states) {
  const byId = new Map();
  for (const state of states) {
    for (const row of state) {
      const old = byId.get(row.id);
      if (!old || compareRows(row,old) > 0) byId.set(row.id,row);
    }
  }
  if (byId.size > maximumRecords) throw new RangeError('추천 리스트 저장 용량을 초과했어요.');
  return [...byId.values()].sort((a,b) => compare(a.id,b.id));
}

export function visibleLists(rows) {
  const all = rows.some(row => row.id === defaultList.id) ? rows : [defaultList,...rows];
  return all.filter(row => row.item).sort((a,b) =>
    Number(b.id === defaultList.id) - Number(a.id === defaultList.id) ||
    a.item.title.localeCompare(b.item.title,'ko') || compare(a.id,b.id));
}

export async function listId(address) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(address));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join('');
}

export function changeList(rows, id, item, before = null) {
  const current = rows.find(row => row.id === id) || (id === defaultList.id ? defaultList : null);
  if (before && (!current || compareRows(current,before) !== 0))
    throw Error('다른 기기에서 변경된 리스트예요. 현재 목록을 확인해 주세요.');
  if (!before && current?.item) throw Error('이미 저장된 리스트예요.');
  if (!item && !before) throw Error('삭제할 리스트를 다시 선택해 주세요.');
  if (item && visibleLists(rows).some(row => row.id !== id && row.item.url === item.url))
    throw Error('이미 저장된 주소예요.');
  const gen = current?.generation ?? 0;
  const generation = !before && current ? gen + 1 : gen;
  const next = mergeArchive(rows,[{id, generation, rev:(current?.rev ?? 0) + 1, item}]);
  if (!validArchive(next)) throw Error('추천 리스트를 저장하지 못했어요.');
  return next;
}
