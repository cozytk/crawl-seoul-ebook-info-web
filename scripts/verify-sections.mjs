import assert from 'node:assert/strict';
import { chromium, webkit, expect } from '@playwright/test';

const baseURL = process.env.BASE_URL || 'http://localhost:3199';
const book = {title:'서재 접기 시험', author:'시험 저자', isbn:'9788937460449'};
const result = (id, physical = false) => ({
  providerId: id, providerName: id, ok: true, searchable: true, isPhysicalProvider: physical,
  checkedAt: new Date().toISOString(), searchURL: 'https://example.org/catalog',
  books: [{...book, titleMatch:{level:'exact'}, decision:{state:'borrow_now'},
    isMutualLoanAvailable:physical, detailURL:'https://example.org/'+id}]
});
const providers = [result('library-a'), result('library-b'), result('library-c',true)];
const ratings = [{platform:'kyobo', isbn:book.isbn, comparison_scope:'edition', rating:9.5, rating_scale:10, rating_count:47}];

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium && process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
  try {
    const page = await browser.newPage({baseURL,viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem('seoul-library:shelf')) localStorage.setItem('seoul-library:shelf','[]');
      const network = window.fetch;
      window.fetch = (input,options) => {
        if (!String(input).startsWith('/api/search/stream?')) return network(input,options);
        const stream = new ReadableStream({start(controller) {
          window.emitSectionFixture = ([type,data]) => {
            controller.enqueue(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n'));
            if (type==='done') controller.close();
          };
        }});
        return Promise.resolve(new Response(stream,{headers:{'Content-Type':'text/event-stream'}}));
      };
    });
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      const json = path === '/api/books/suggestions' ? {books:[book]}
        : path === '/api/ratings' ? {ratings}
        : path === '/api/search' ? {searchedAt:new Date().toISOString(), libraryResults:providers}
        : {};
      return route.fulfill({json});
    });
    await page.goto('/search');
    await page.locator('#q').fill(book.title);
    await page.locator('.book-options button').first().tap();
    await page.waitForFunction(() => typeof window.emitSectionFixture === 'function');
    const emit = (type,data) => page.evaluate(args => window.emitSectionFixture(args),[type,data]);
    await emit('provider',providers[0]);
    const direct = page.locator('.holding-route').filter({has:page.getByRole('button',{name:/바로 읽기/})});
    const mutual = page.locator('.holding-route').filter({has:page.getByRole('button',{name:/상호대차/})});
    const toggle = direct.locator('h4 button');
    await expect(toggle).toHaveText('바로 읽기1건');
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await emit('provider',providers[1]);
    await expect(toggle).toHaveText('바로 읽기2건');
    await expect(toggle).toBeFocused();
    await emit('provider',providers[2]);
    await emit('done',{searchedAt:new Date().toISOString()});
    await expect(mutual.locator('.availability-row')).toBeVisible();
    await expect(direct.locator('.availability-row').first()).toBeHidden();
    await toggle.press('Enter');
    await expect(direct.locator('.availability-row:visible')).toHaveCount(2);
    await mutual.locator('h4 button').tap();
    await expect(mutual.locator('.availability-row')).toBeHidden();
    for (const id of ['recommendation-heading','library-options-heading','results-title','ratings-heading']) {
      const control = page.locator('#'+id+' button');
      const body = page.locator('#'+await control.getAttribute('aria-controls'));
      await control.tap();
      await expect(body).toBeHidden();
      await expect(control).toBeVisible();
      await control.press('Enter');
      await expect(body).toBeVisible();
    }
    await expect(page.locator('#rating-grid .rated')).toContainText('평가 47개');
    await page.locator('#save-search-title').tap();
    await page.locator('#save-search-feedback a').tap();
    const lane = page.locator('[data-category=now]');
    const laneButton = lane.locator('.shelf-lane-heading button');
    await expect(laneButton).toContainText('1권');
    const card = lane.locator('.shelf-book');
    const ratingToggle = card.locator('.shelf-rating-summary button');
    await ratingToggle.tap();
    await expect(card.locator('.shelf-rating-list')).toBeHidden();
    await laneButton.press('Enter');
    await expect(card).toBeHidden();
    await page.locator('[data-view=available]').tap();
    await expect(laneButton).toHaveAttribute('aria-expanded','false');
    await laneButton.tap();
    await expect(ratingToggle).toHaveAttribute('aria-expanded','false');
    await ratingToggle.tap();
    await expect(card.locator('.shelf-rating-row')).toContainText('(47)');
    await expect(card.locator('.shelf-rating-row')).toHaveAttribute('aria-label',/평가 47개/);
    await expect(card.locator('.shelf-rating-row')).toBeVisible();
    assert.deepEqual(errors,[]);
    console.log(engine.name(), '390px: streamed route counts, keyboard focus, independent heading and shelf rating toggles passed.');
  } finally { await browser.close(); }
}
