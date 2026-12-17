import { emptyJournal, validate } from './journal-model.js';

// One transactional snapshot. Never share a key, object or event with history sync.
export function openJournal() {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open('bookway-private-journal',1);
    request.onupgradeneeded = () => request.result.createObjectStore('journal');
    request.onerror = request.onblocked = () => reject(Error('이 브라우저에서 독서 기록을 열 수 없어요.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export function snapshot(db, next, revision) {
  return new Promise((resolve,reject) => {
    const tx = db.transaction('journal',next ? 'readwrite' : 'readonly');
    const store = tx.objectStore('journal');
    let result, failure;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || Error('저장 공간을 확인해 주세요. 변경을 저장하지 못했어요.'));
    const read = store.get('current');
    read.onsuccess = () => {
      try {
        result = read.result ?? { revision:0, file:emptyJournal() };
        if (!next) return void validate(result.file);
        if (revision !== result.revision) throw Error('다른 탭에서 기록이 바뀌었어요. 작성한 내용을 복사하고 새로고침해 주세요.');
        result = { file:validate(next), revision:revision+1 };
        store.put(result,'current');
      } catch (e) {
        failure = e;
        tx.abort();
      }
    };
  });
}
