// Opt-in smoke test using public catalogue searches. No saved books or watch jobs.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, webkit, expect } from '@playwright/test';

const baseURL = process.env.BASE_URL || 'http://localhost:3199';
const engine = process.env.ENGINE === 'webkit' ? webkit : chromium;
const browser = await engine.launch();
const title = '인체 수리 매뉴얼';
mkdirSync('test-results', { recursive: true });
try {
  const page = await browser.newPage({ baseURL, viewport: { width: 402, height: 681 },
    isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('seoul-library:shelf', '[]'));
  await page.route('**/api/ratings?*', route => route.fulfill({ json: { ratings: [] } }));
  await page.goto('/search');
  // Reproduce a returning browser with a recent result from the old parser.
  const legacy = await page.evaluate(async title => {
    const { readSearchCache } = await import('/search-cache.js');
    await readSearchCache(title);
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('seoul-library:search-results', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('results', 'readwrite');
        tx.objectStore('results').put({ key: title, catalogVersion: 2, hasBookMetadata: true,
          searchedAt: new Date().toISOString(), libraryResults: [
            { providerId: 'junggu', ok: true, searchable: true,
              books: [{ title, author: '메리 로치어크로스2026-11-04' }] }
          ] });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    return readSearchCache(title, true);
  }, title);
  assert.equal(legacy, null);
  await page.locator('#q').fill(title);
  const choice = page.locator('.book-options button').filter({ hasText: '메리 로치' }).first();
  await expect(choice).toBeVisible({ timeout: 12000 });
  await choice.tap();
  await expect(page.locator('#detail-title')).toHaveText(title);
  const url = new URL(page.url());
  assert.equal(url.searchParams.get('author'), '메리 로치');
  assert.equal(url.searchParams.get('isbn'), '9791167743374');
  await expect(page.locator('#book-results')).toHaveAttribute('aria-busy', 'false', { timeout: 80000 });
  await page.locator('#format-filters [data-format="ebook"]').tap();
  for (const id of ['dongdaemun', 'junggu']) {
    await page.locator('#provider-filter').selectOption(id);
    const row = page.locator(`.availability-row[data-entry-key^="${id}:"][data-format="ebook"]`).first();
    await expect(row).toBeVisible();
    await expect(row.locator('.location-detail').first()).toContainText(/저자 메리 로치(?: ·|$)/);
    const detail = new URL(await row.locator('.book-link').getAttribute('href'));
    assert.equal(detail.searchParams.get('cttsDvsnCode'), '001');
    if (id === 'junggu') {
      assert.equal(detail.hostname, 'ebook.junggulib.or.kr');
      assert.equal(detail.searchParams.get('brcd'), '4801167743375');
    }
    console.log(id, await row.innerText());
  }
  // The loan state can change. Check the current status filter and restore its URL.
  const result = page.locator('.availability-row[data-entry-key^="junggu:"]').first();
  await page.locator('#status-filter').selectOption(await result.getAttribute('data-state'));
  await page.reload();
  await expect(result).toBeVisible({ timeout: 80000 });
  await expect(page.locator('#provider-filter')).toHaveValue('junggu');
  await expect(page.locator('#format-filters [data-format="ebook"]')).toHaveAttribute('aria-pressed', 'true');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/junggu-${engine.name()}.png` });
  assert.deepEqual(errors, []);
  console.log(engine.name(), await page.locator('#progress-label').innerText(), page.url());
} finally {
  await browser.close();
}
