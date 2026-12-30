// The picker, catalogue cover links and shelf must agree about the selected edition.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';

const origin = process.env.BASE_URL || 'http://localhost:3199';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
});
try {
  const page = await browser.newPage({ viewport: { width: 375, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem('seoul-library:shelf')) localStorage.setItem('seoul-library:shelf', JSON.stringify(['테오']));
  });
  // Keep availability deterministic, and never create a remote watch in this test.
  const result = { libraryResults: [{ providerId: 'millie', providerName: '밀리의서재', ok: true, searchable: true, books: [] }], searchedAt: new Date().toISOString() };
  await page.route('**/api/search?*', route => route.fulfill({ json: result }));
  await page.route('**/api/search/stream?*', route => route.fulfill({ contentType: 'text/event-stream',
    body: 'event: done\ndata: ' + JSON.stringify(result) + '\n\n' }));
  await page.route('**/api/watches', route => route.fulfill({ json: { id: 'local-verification', status: 'running' } }));
  await page.route('**/api/ratings?*', route => route.fulfill({ json: {
    ratings: [{ platform: 'kyobo', rating: 9, rating_scale: 10 }], statuses: { yes24: 'timeout' }
  } }));
  await page.goto(origin + '/');
  await expect(page.locator('.shelf-book')).toHaveCount(1);
  await page.locator('#find-toggle').click();
  await page.locator('#recent-toggle').click();
  const cover = page.locator('#book-exhibit a').first();
  await expect(cover).toHaveAccessibleName('테오');
  await cover.click();
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get('author'), '앨런 레비');
  assert.equal(params.get('isbn'), '9791175772892');
  await expect(page.locator('#rating-grid .rating-card:visible')).toHaveCount(8);
  await page.locator('#rating-missing').click();
  await expect(page.locator('#rating-grid .rating-card:visible')).toHaveCount(1);
  await page.locator('#rating-missing').click();
  await expect(page.locator('#rating-grid .rating-card:visible')).toHaveCount(8);
  await expect(page.locator('#rating-grid')).toContainText('응답 지연');

  await page.goto(origin + '/search?' + new URLSearchParams({ q: '바이브', author: '애덤 그랜트', isbn: '9788947503396' }));
  await page.locator('#save-search-title').click();
  await expect(page.locator('#save-search-feedback')).toContainText('담았어요');
  await page.locator('#save-search-feedback a').click();
  // Wait for the shelf module to install the mobile controls after navigation.
  await expect(page.locator('.shelf-book')).toHaveCount(2);
  await page.locator('#find-toggle').click();
  await page.locator('#recent-toggle').click();
  await expect(page.locator('#book-exhibit a').first()).toHaveAccessibleName('바이브');
  // 합성 소장 정보의 보조 필터는 좁은 화면에서 상태 메뉴에 있다.
  await page.locator('#reading-trigger').click();
  await expect(page.locator('[data-view="all"]')).toHaveAccessibleName('전체 2권');
  await page.locator('[data-view="sam"]').click();
  await page.locator('#reading-dialog form button').click();
  await expect(page.locator('#filter-empty')).toBeVisible();
  await page.locator('#show-all-books').click();
  await expect(page.locator('#reading-trigger')).toBeFocused();
  await expect(page.locator('.shelf-book')).toHaveCount(2);
  assert.deepEqual(errors, []);
  console.log('Catalogue editions, rating disclosure, shelf registration and filter focus verified.');
} finally { await browser.close(); }
