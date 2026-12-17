import { normalizeBookSelection } from './book-identity.js';
import { shelfBook, shelfBookKey } from './shelf-books.js';
import { loadShelf, shelfOwner } from './shelf-local.js';

const transferKey = 'bookway:write';
const lifetime = 120000;

// Pass only a one-use, per-tab token in the fragment. Titles, ISBNs and
// private journal data never become URL parameters or request headers.
export function connectJournal(link, getSelection) {
  link.addEventListener('click',event => {
    const choice = getSelection();
    if (!choice) {
      link.href = '/journal.html';
      return;
    }
    try {
      const token = crypto.randomUUID();
      const item = choice.shelf !== undefined
        ? { shelf:shelfBook(choice.shelf), owner:shelfOwner(), key:shelfBookKey(choice.shelf) }
        : { search:normalizeBookSelection(choice.search) };
      if (!item.shelf && !item.search) throw Error();
      sessionStorage.setItem(transferKey,JSON.stringify({ ...item, token, time:Date.now() }));
      link.href = '/journal.html#write-'+token;
    } catch {
      event.preventDefault();
      alert('선택한 책을 열 수 없어요. 이 브라우저의 저장 권한을 확인해 주세요.');
    }
  });
}

export function consumeJournalSelection(hash) {
  try {
    // Support shelf tabs still open from the previous deployment.
    if (hash === '#shelf') {
      const raw = sessionStorage.getItem('bookway:selection');
      sessionStorage.removeItem('bookway:selection');
      const match = loadShelf().find(b => JSON.stringify(b) === raw);
      return match ? { shelf:match } : null;
    }
    const request = JSON.parse(sessionStorage.getItem(transferKey));
    if (!request || hash !== '#write-'+request.token) return null;
    sessionStorage.removeItem(transferKey);
    const age = Date.now()-request.time;
    if (!Number.isFinite(age) || age < 0 || age > lifetime) return null;
    if (request.search) {
      const search = normalizeBookSelection(request.search);
      return search ? { search } : null;
    }
    if (shelfOwner() !== request.owner) return null;
    const match = loadShelf().find(value => {
      const book = shelfBook(value);
      return shelfBookKey(value) === request.key && book.title === request.shelf.title &&
        book.author === request.shelf.author && book.isbn === request.shelf.isbn;
    });
    return match ? { shelf:match } : null;
  } catch { return null; }
}
