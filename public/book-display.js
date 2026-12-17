import { authorKey } from './book-identity.js';
import { shelfBook } from './shelf-model.js';

// Display metadata for the starter shelf, verified against exact-title Kyobo catalogue entries.
// Registration and lending checks continue to use the reader's original selection.
const starterCovers = {
  "사회를 사고하는 법": {"author": "오사와 마사치", "isbn": "9791193482193"},
  "테오": {"author": "앨런 레비", "isbn": "9791175772892"},
  "인체 수리 매뉴얼": {"author": "메리 로치", "isbn": "9791167743374"},
  "늙음의 레슨": {"author": "우치다 다쓰루", "isbn": "9791167701657"},
  "아마추어의 반란": {"author": "캐런 월런드", "isbn": "9788932325132"},
  "오직 행동만이 삶을 바꾼다": {"author": "개리 비숍", "isbn": "9788925567631"},
  "경계로 지은 집": {"author": "김인정", "isbn": "9791172135119"},
  "시추에이티드": {"author": "앤절라 더크워스", "isbn": "9791162545157"},
  "과학적으로 옳다는 착각": {"author": "지바 사토시", "isbn": "9791175780446"},
  "사랑에 빠진 철학자들": {"author": "도야 히로시", "isbn": "9791175774797"}
};

function starterEdition(book, sourceAuthor) {
  const entry = Object.hasOwn(starterCovers, book.title) ? starterCovers[book.title] : null;
  const author = book.author || sourceAuthor;
  if (!entry || (book.isbn && book.isbn !== entry.isbn) || (author && authorKey(author) !== authorKey(entry.author))) return null;
  return entry;
}

export function displayAuthor(value, sourceAuthor) {
  const book = shelfBook(value);
  return book.author || sourceAuthor || starterEdition(book)?.author || '';
}

export function displayEdition(value, sourceBook) {
  const book = shelfBook(value);
  return starterEdition(book, sourceBook?.author) || book;
}

export function bookURL(value, sourceBook) {
  const book = shelfBook(value);
  const { title } = book;
  // A click on a verified jacket opens that edition. The saved record is untouched.
  const { author, isbn } = displayEdition(value,sourceBook);
  return '/search?' + new URLSearchParams({ q: title, ...(author && { author }), ...(isbn && { isbn }) });
}

export function coverURL(value, sourceBook) {
  const book = shelfBook(value);
  const starter = starterEdition(book, sourceBook?.author);
  if (starter) return '/covers/' + starter.isbn + '.jpg';
  if (/^97[89]\d{10}$/.test(book.isbn || '')) return 'https://contents.kyobobook.co.kr/sih/fit-in/200x0/pdt/' + book.isbn + '.jpg';
  const source = sourceBook?.coverImageURL;
  return /^https?:\/\//i.test(source || '') ? source : '';
}

export function jacket(title, url, className) {
  const holder = document.createElement('span');
  holder.className = 'jacket ' + className;
  holder.setAttribute('aria-hidden', 'true');
  const lettering = document.createElement('span');
  lettering.className = 'jacket-lettering';
  lettering.textContent = title;
  holder.append(lettering);
  if (url) {
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.loading = className === 'display-cover' ? 'eager' : 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => image.classList.add('ready'), {once:true});
    image.onerror = () => image.remove();
    image.src = url;
    holder.append(image);
  }
  return holder;
}

export function displayBooks(gallery, titles, sourceFor = () => null) {
  const books = titles.slice(-4).reverse().map(value => {
    const source = sourceFor(value);
    return { title: shelfBook(value).title, href: bookURL(value, source), url: coverURL(value, source) };
  });
  const signature = JSON.stringify(books);
  if (signature === gallery.dataset.books) return;
  gallery.dataset.books = signature;
  gallery.hidden = !books.length;
  const links = books.map(book => {
    const link = document.createElement('a');
    link.href = book.href;
    link.title = book.title;
    link.setAttribute('aria-label', book.title);
    link.append(jacket(book.title, book.url, 'display-cover'));
    const caption = document.createElement('span');
    caption.className = 'display-caption';
    caption.textContent = book.title;
    link.append(caption);
    return link;
  });
  gallery.querySelector('.book-display').replaceChildren(...links);
}
