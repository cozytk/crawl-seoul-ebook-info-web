export const titleKey = title => (title || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');

export function bookAuthorNames(value = '') {
  return value.split(/\s*[,;；/|·&]\s*/).map(credit => {
    const name = credit.trim().replace(/^(?:저자|지은이)\s*[:：]?\s+/, '');
    const role = name.match(/\s+(?:지음|글쓴이|저자(?:\(글\))?|공저|글|저|옮김|그림|번역|역)(?=\s|$)/);
    if (role && /옮김|그림|번역|역/.test(role[0])) return '';
    return (role ? name.slice(0, role.index) : name).replace(/\s*\([^()]+\)\s*$/, '').trim();
  }).filter(Boolean);
}

export const authorKey = value => [...new Set(bookAuthorNames(value).map(titleKey))].sort().join(',');

export function normalizeIsbn(value) {
  const isbn = typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
  return /^97[89]\d{10}$/.test(isbn) ? isbn : '';
}

export function normalizeBookSelection(value) {
  if (typeof value?.title !== 'string' || typeof value.author !== 'string') return null;
  const title = value.title.trim();
  const author = value.author.trim();
  if (!/[\p{L}\p{N}]/u.test(title) || title.length > 80 || !/[\p{L}\p{N}]/u.test(authorKey(author)) || author.length > 160 || /[\u0000-\u001f\u007f]/.test(title + author)) return null;
  const isbn = normalizeIsbn(value.isbn);
  return { title, author, ...(isbn && { isbn }) };
}

export function matchesBookTitle(title, candidate) {
  if (!candidate) return false;
  if (titleKey(title) === titleKey(candidate)) return true;
  const edition = candidate.replace(/^\s*(?:\[전자책\]|\(큰글자도서\))\s*/i, '')
    .replace(/\s*[([](?:개정판|큰글자책|큰글자도서)[)\]]\s*/g, ' ');
  if (titleKey(title) === titleKey(edition)) return true;
  const [main, subtitle] = edition.split(/[:：=]/);
  return Boolean(subtitle && !/^\s*(?:제?\s*\d+(?:\s*[권편부]|\s*$)|[상중하](?:\s|$))/.test(subtitle) &&
    titleKey(title) === titleKey(main));
}

function plainCatalogueTitle(title) {
  return title.replace(/^\[[^\]\d]{1,20}\]\s*/, '').replace(/([가-힣])\s*\([A-Za-z][A-Za-z '\-]*\)(?=\s*[:：=]|\s*$)/, '$1');
}

export function bookIdentity(selection, book) {
  if (selection.isbn && selection.isbn === normalizeIsbn(book.isbn)) return 'match';
  const title = plainCatalogueTitle(selection.title);
  const candidate = plainCatalogueTitle(book.title || '');
  if (!matchesBookTitle(title, candidate) && !matchesBookTitle(candidate, title)) return 'different';
  // Older browser results include structured author text for some catalogues.
  const actual = authorKey(book.author || book.rawStatusText?.match(/^저자\s+(.+?)(?= \/ (?:출판사|분류|밀리 |소장|구독 |SAM |크레마클럽)|$)/)?.[1]);
  if (!actual) return 'unknown';
  const names = actual.split(',');
  return authorKey(selection.author).split(',').every(name => names.includes(name)) ? 'match' : 'different';
}
