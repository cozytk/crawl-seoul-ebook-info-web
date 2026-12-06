import { normalizeBookSelection } from './book-identity.js';

export function mountBookPicker({ input, form, panel, chooseBook, useQuery, queryLabel }) {
  const status = document.createElement('p');
  status.className = 'book-picker-status';
  status.setAttribute('role', 'status');
  const options = document.createElement('ul');
  options.className = 'book-options';
  options.setAttribute('aria-label', '도서 후보');
  const fallback = document.createElement('button');
  fallback.className = 'text-button book-picker-fallback';
  fallback.type = 'button';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'icon-button';
  dismiss.textContent = '×';
  dismiss.setAttribute('aria-label', '도서 후보 닫기');
  dismiss.addEventListener('click', () => { close(); input.focus(); });
  panel.append(fallback, dismiss, status, options);
  input.setAttribute('aria-controls', panel.id);

  const known = new Map();
  let activeQuery = '';
  let timer;
  let request;
  let composing = false;

  function close() {
    clearTimeout(timer);
    request?.abort();
    request = null;
    activeQuery = '';
    panel.hidden = true;
  }

  function render(books) {
    options.replaceChildren();
    options.scrollTop = 0;
    status.textContent = books.length ? '표지와 저자를 확인해 판본을 골라 주세요.' : '일치하는 도서 후보가 없어요.';
    for (const book of books) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      const cover = document.createElement('span');
      cover.className = 'book-cover book-option-cover';
      cover.setAttribute('aria-hidden', 'true');
      if (book.coverImageURL) {
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.referrerPolicy = 'no-referrer';
        image.addEventListener('error', () => image.remove(), { once: true });
        image.src = book.coverImageURL;
        cover.append(image);
      }
      const info = document.createElement('span');
      info.className = 'book-option-info';
      const title = document.createElement('strong');
      const credit = document.createElement('span');
      credit.className = 'book-option-credit';
      title.textContent = book.title;
      const sameCredit = book.isbn && books.some(other => other !== book && other.title === book.title &&
        other.author === book.author && other.publisher === book.publisher);
      credit.textContent = [book.author, book.publisher, sameCredit && 'ISBN ' + book.isbn].filter(Boolean).join(' · ');
      button.type = 'button';
      info.append(title, credit);
      button.append(cover, info);
      button.addEventListener('click', () => {
        close();
        chooseBook(book);
      });
      li.append(button);
      options.append(li);
    }
  }

  async function lookup(query) {
    close();
    activeQuery = query;
    fallback.textContent = `‘${query}’ ${queryLabel}`;
    options.replaceChildren();
    options.scrollTop = 0;
    panel.hidden = false;
    if (known.has(query)) {
      render(known.get(query));
      return;
    }
    status.textContent = '도서 후보를 찾는 중…';
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(`/api/books/suggestions?${new URLSearchParams({ q: query })}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6500)])
      });
      if (!response.ok) throw new Error('도서 후보 조회 실패');
      const data = await response.json();
      const books = data.books.flatMap(book => {
        const selection = normalizeBookSelection(book);
        return selection ? [{ ...selection, publisher: book.publisher, coverImageURL: book.coverImageURL }] : [];
      });
      if (controller.signal.aborted) return;
      known.set(query, books);
      if (known.size > 30) known.delete(known.keys().next().value);
      render(books);
    } catch {
      if (!controller.signal.aborted) status.textContent = '도서 후보를 불러오지 못했어요. 입력한 제목으로 계속할 수 있어요.';
    } finally {
      if (request === controller) request = null;
    }
  }

  function schedule() {
    close();
    const query = input.value.trim();
    if (!composing && query.length >= 2 && /[\p{L}\p{N}]/u.test(query)) timer = setTimeout(() => lookup(query), 280);
  }

  input.addEventListener('input', schedule);
  input.addEventListener('compositionstart', () => { composing = true; close(); });
  input.addEventListener('compositionend', () => { composing = false; schedule(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const query = input.value.trim();
    if (composing || !query) return;
    if (query !== activeQuery || panel.hidden) {
      void lookup(query);
      if (matchMedia('(pointer: coarse)').matches) input.blur();
    }
    (options.querySelector('button') || fallback).focus();
  });
  fallback.addEventListener('click', () => {
    const query = activeQuery;
    close();
    useQuery(query);
  });
  for (const control of [input, panel]) {
    control.addEventListener('keydown', event => {
      if (panel.hidden || event.isComposing || composing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        input.focus();
      }
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const stops = [input, fallback, ...options.querySelectorAll('button')];
      const index = stops.indexOf(document.activeElement);
      const next = stops[index + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    });
  }

  if (input.value) schedule();
  return { close };
}
