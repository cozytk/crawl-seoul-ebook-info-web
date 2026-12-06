import assert from 'node:assert/strict';
import { readRatingResponse } from '../public/ratings.js';
import { mkdirSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';

const baseURL = process.env.BASE_URL || 'http://localhost:3199';
const proxyURL = process.env.BROWSER_PROXY && new URL(process.env.BROWSER_PROXY);
const proxy = proxyURL && { server: proxyURL.origin, username: decodeURIComponent(proxyURL.username), password: decodeURIComponent(proxyURL.password) };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, proxy });
const books = [
  ['낙관하지 않는 희망', '우물이있는집', '9791186430187'],
  ['어둠 속의 희망', '창비', '9788936474423'],
  ['데미안', '민음사', '9788937460449']
];
mkdirSync('test-results', { recursive: true });
try {
  const context = await browser.newContext({ baseURL, viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true,
    ignoreHTTPSErrors: process.env.BROWSER_PROXY_TEST_CA === '1' });
  // Start with an empty, isolated shelf so inspecting public data creates no watch jobs.
  await context.addInitScript(() => { if (localStorage.getItem('seoul-library:shelf') === null) localStorage.setItem('seoul-library:shelf','[]'); });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  let requests = 0;
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/ratings') requests++; });
  await page.goto('/search');
  for (const [title, publisher, isbn] of books) {
    await page.locator('#q').fill(title);
    const choice = page.locator('.book-options button').filter({hasText:publisher});
    await expect(choice.first()).toBeVisible();
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/ratings' && new URL(r.url()).searchParams.get('q') === isbn, {timeout:70000});
    await choice.first().tap();
    const wire = await response;
    const data = await readRatingResponse(new Response(await wire.body(), {headers:wire.headers()}), () => {});
    assert.ok(Array.isArray(data.ratings), title);
    await expect(page.locator('#detail-title')).toHaveText(title);
    await expect(page.locator('#rating-retry')).toBeVisible({timeout:65000});
    const domestic = data.ratings.filter(r => r.comparison_scope === 'edition');
    assert.ok(domestic.length, title + ': no verified domestic editions');
    assert.ok(domestic.every(r => r.isbn === isbn));
    console.log(isbn, JSON.stringify(data.statuses), JSON.stringify(data.ratings.map(r => [r.platform,r.rating,r.rating_scale,r.rating_count,r.text_review_count])));
    await page.locator('.detail-nav a[href="#reader-ratings"]').tap();
    await page.screenshot({path:'test-results/live-'+isbn+'.png'});
    await page.locator('.header-actions [href="/"]').tap();
    const onReturn = requests;
    await page.locator('#saved-ratings > summary').tap();
    const record = page.locator('#saved-ratings details').filter({hasText:title}).first();
    await record.locator('summary').tap();
    await expect(record.locator('.rated').first()).toBeVisible();
    await expect(record).toContainText('ISBN '+isbn);
    assert.equal(await record.locator('.rated').count(), data.ratings.filter(r=>Number.isFinite(r.rating)).length);
    assert.equal(requests, onReturn, 'returning home triggered a rating crawl');
    if (title === '어둠 속의 희망') await page.screenshot({path:'test-results/live-saved-ratings.png'});
    await page.locator('.header-actions [href="/search"]').tap();
  }
} finally { await browser.close(); }
