import { icon } from './controls.js';
import { jacket } from './book-display.js';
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
  dismiss.append(icon('close'));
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
    options.setAttribute('aria-busy', 'false');
    panel.hidden = true;
  }

  function render(books) {
    options.replaceChildren();
    options.scrollTop = 0;
    status.textContent = books.length ? '도서 후보 ' + books.length + '권 · 저자와 출판사를 확인하세요.' : '일치하는 도서 후보가 없어요.';
    for (const book of books) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      const cover = jacket(book.publisher || book.title, book.coverImageURL, 'book-cover book-option-cover');
      const info = document.createElement('span');
      info.className = 'book-option-info';
      const title = document.createElement('strong');
      const credit = document.createElement('span');
      credit.className = 'book-option-credit';
      title.textContent = book.title;
      const sameCredit = book.isbn && books.some(other => other !== book && other.title === book.title &&
        other.author === book.author && other.publisher === book.publisher);
      credit.append(book.author);
      if (book.publisher) {
        const publisher = document.createElement('b');
        publisher.textContent = book.publisher;
        if (book.author) credit.append(' · ');
        credit.append(publisher);
      }
      if (sameCredit) {
        const edition = document.createElement('small');
        edition.textContent = 'ISBN ' + book.isbn;
        credit.append(edition);
      }
      button.type = 'button';
      info.append(title, credit);
      const action = document.createElement('span');
      action.className = 'pick-action';
      action.textContent = input.id === 'shelf-title' ? '담기' : '검색';
      action.append(icon(input.id === 'shelf-title' ? 'add' : 'next'));
      button.append(cover, info, action);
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
    options.setAttribute('aria-busy', 'true');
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
      if (request === controller) {
        request = null;
        options.setAttribute('aria-busy', 'false');
      }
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
