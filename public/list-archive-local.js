import { changeList, listEntry, listId, mergeArchive, validArchive, visibleLists } from './list-archive-model.js';
import { shelfOwner } from './shelf-local.js';

export const archivePrefix = 'seoul-library:list-archive:v1:';
const storageKey = owner => archivePrefix + (owner || 'local');

export function loadArchive(owner = shelfOwner()) {
  const data = JSON.parse(localStorage.getItem(storageKey(owner)) || '[]');
  if (!validArchive(data)) throw Error('저장된 추천 리스트를 읽지 못했어요.');
  return data;
}

function write(owner, rows) {
  const key = storageKey(owner);
  const encoded = JSON.stringify(rows);
  if (localStorage.getItem(key) !== encoded) localStorage.setItem(key,encoded);
}

export function outgoingArchive(target) {
  // Only the first group may import the unlinked device's lists.
  return shelfOwner() ? loadArchive(target) : mergeArchive(loadArchive(null),loadArchive(target));
}

export function acceptArchive(target, incoming) {
  if (incoming !== undefined && !validArchive(incoming)) throw Error('서버의 추천 리스트를 읽지 못했어요.');
  const next = mergeArchive(outgoingArchive(target), incoming || []);
  if (next.length) write(target,next);
}

export async function saveList(owner, before, values) {
  const item = values && listEntry(values.title,values.url);
  let id = before?.id || await listId(item.url);
  if (shelfOwner() !== owner) throw Error('연결된 책장이 바뀌었어요. 추천 리스트를 다시 열어 주세요.');
  const rows = loadArchive(owner);
  // An address may have been edited away from its initial URL. Adding the
  // initial URL again in that case creates a separate item with a fresh identity.
  if (!before && visibleLists(rows).some(row => row.id === id && row.item.url !== item.url)) {
    id = await listId(crypto.randomUUID());
  }
  if (shelfOwner() !== owner) throw Error('연결된 책장이 바뀌었어요. 추천 리스트를 다시 열어 주세요.');
  const next = changeList(loadArchive(owner),id,item,before);
  try { write(owner,next); } catch { throw Error('이 기기에 저장하지 못했어요. 브라우저의 저장 공간을 확인해 주세요.'); }
  window.dispatchEvent(new Event('shelf-edited'));
  return id;
}
