import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOverdriveSearchPage } from '../lib/overdrive-catalog.js';

const url = 'https://seoullib.overdrive.com/search?query=reading';
const sample = (id, extra) => ({ id, title: 'Reading', type: { id: 'ebook' }, ...extra });
const html = (titles, heading) => `${heading}<script>
window.OverDrive.mediaItems = {"3":{"id":"3","title":"Featured, not a hit"}};
window.OverDrive.titleCollection = ${JSON.stringify(titles)};
</script>`;

test('OverDrive parses the ordered catalog, explicit availability, and pagination', () => {
  const response = parseOverdriveSearchPage(html([
    sample('1', { isAvailable: true, ownedCopies: 2, availableCopies: 1, holdsCount: 0, formats: [{ identifiers: [{ type: 'ISBN', value: '9781781100264' }] }] }),
    sample('2', { isAvailable: false, isHoldable: true, type: { id: 'audiobook' } })
  ], '<h1 class="search-text">Showing 1-2 of 1,002 results for Reading</h1>'), url);
  assert.equal(response.totalResults, 1002);
  assert.equal(response.recordCount, 2);
  assert.equal(response.hasMore, true);
  assert.deepEqual(response.books.map(b => [b.detailURL, b.contentKind, b.decision.state]), [
    ['https://seoullib.overdrive.com/media/1', 'ebook', 'borrow_now'],
    ['https://seoullib.overdrive.com/media/2', 'audiobook', 'reserve']
  ]);
  assert.equal(response.books[0].isbn, '9781781100264');
});

test('OverDrive parses localized result counts used by the public app', () => {
  const response = parseOverdriveSearchPage(html([
    sample('1', { isAvailable: true, isRestricted: true })
  ], '<h1 class="search-text">\u201cReading\u201d\uc5d0 \ud574\ub2f9\ud558\ub294 1\uc758 1-1 \uacb0\uacfc \ud45c\uc2dc</h1>'), url);
  assert.equal(response.totalResults, 1);
  assert.equal(response.hasMore, false);
  assert.equal(response.books[0].decision.state, 'unknown');
});

test('OverDrive distinguishes a real empty result from login and malformed pages', () => {
  assert.deepEqual(parseOverdriveSearchPage(html([], '<h1 id="noresults">No matches</h1>'), url), {
    books: [], totalResults: 0, recordCount: 0, hasMore: false
  });
  assert.throws(() => parseOverdriveSearchPage(html([], '<h1>Sign in</h1>'), url));
  assert.throws(() => parseOverdriveSearchPage(html([], '<h1 class="search-text">Showing 1-1 of 1 result</h1>'), url));
});
