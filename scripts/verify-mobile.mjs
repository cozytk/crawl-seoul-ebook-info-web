import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, webkit, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const baseURL = process.env.BASE_URL || 'http://localhost:3199';
const config = await (await fetch(baseURL + '/api/config/providers')).json();
const providers = [...config.libraryProviders, ...config.externalProviders, ...config.physicalProviders];
const edition = { title: '모바일 책장 테스트', author: '김서재' };
const checkedAt = new Date().toISOString();
const result = title => ({
  searchedAt: checkedAt,
  libraryResults: providers.map(p => ({
    providerId: p.id, providerName: p.name, ok: true, searchable: true, checkedAt,
    isExternalProvider: Boolean(p.externalProvider),
    books: !['millie','seoul'].includes(p.id) ? [] : [{
      ...edition, author: title === edition.title ? edition.author : '', title,
      titleMatch: { level: 'exact' }, titleMatchScore: 1000, isExactTitleMatch: true,
      decision: { state: p.id === 'millie' ? 'borrow_now' : 'reserve', reason: 'reservation_action_available' },
      contentKind: title === edition.title && p.id === 'millie' ? 'audiobook' : 'ebook',
      detailURL: 'https://example.org/' + p.id
    }]
  }))
});
mkdirSync('test-results', { recursive: true });
for (const engine of [chromium, webkit]) {
  if (process.env.ENGINE && engine.name() !== process.env.ENGINE) continue;
  const browser = await engine.launch(engine === chromium && process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    for (const [width, height] of [[402,681], [320,568], [390,844], [402,874], [768,1024], [1440,900]]) {
      const mobile = width <= 760;
      const context = await browser.newContext({ baseURL, viewport: { width, height }, hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const $ = selector => page.locator(selector);
      const press = async locator => {
        if (typeof locator === 'string') locator = $(locator);
        if (mobile) await locator.tap(); else await locator.click();
      };
      const audit = async name => {
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(w => document.documentElement.scrollWidth <= w, width), name + ': overflow');
        if (width !== 402 || height !== 681) return;
        await page.screenshot({ path: 'test-results/' + engine.name() + '-' + name + '.png' });
        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
        assert.deepEqual(violations.map(v => [v.id, v.nodes.slice(0,3).map(n => n.target)]), [], name);
      };
      // Exercise a timer firing just before the wall-clock retry deadline.
      let ratingRequests = 0;
      let throttle = width === 402 && height === 681;
      if (throttle) await page.addInitScript(() => {
        const schedule = window.setTimeout.bind(window);
        window.setTimeout = (fn, ms, ...args) =>
          schedule(fn, fn?.name === 'pump' && ms > 900 ? ms - 150 : ms, ...args);
      });
      // Keep this suite independent of real memberships, watch jobs and external services.
      await page.route('**/api/**', route => {
        const url = new URL(route.request().url());
        const title = url.searchParams.get('q');
        const json = value => route.fulfill({ json: value });
        switch (url.pathname) {
          case '/api/config/providers': return json(config);
          case '/api/books/suggestions': return json({ books: [edition] });
          case '/api/search':
            if (throttle) {
              throttle = false;
              return route.fulfill({ status: 429, headers: { 'retry-after': '1' } });
            }
            return json(result(title));
          case '/api/search/stream': return route.fulfill({ contentType: 'text/event-stream', body: 'event: done\ndata: ' + JSON.stringify(result(title)) + '\n\n' });
          case '/api/ratings':
            if (title !== edition.title) return json({ ratings:[], statuses:{kyobo:'not_found'} });
            ratingRequests++; return json({ ratings: [{ platform: 'kyobo', book_title: title, author: edition.author, rating: 9, rating_scale: 10 }] });
          default: return json({});
        }
      });
      await page.goto('/');
      await expect($('#shelf-refresh')).toBeEnabled({timeout:18000});
      if (width === 402) await expect($('.shelf-book:visible').first().locator('summary')).toBeInViewport({ ratio: 1 });
      await audit('shelf');
      if (mobile) {
        await press('#find-toggle');
        await press('#recent-toggle');
        await expect($('#book-exhibit')).toBeVisible();
        await press('#recent-toggle');
        await press('#reading-trigger');
        await audit('filter');
      }
      await press('#select-all');
      await expect($('#reading-filter :checked')).toHaveCount(7);
      await press('#select-planned');
      if (mobile) await press('#reading-dialog form button');
      await press('#shelf-bulk summary');
      await $('#shelf-titles').fill('긴제목'.repeat(26) + '\n일괄 등록');
      await press('#shelf-bulk-form button');
      await expect($('#shelf-count')).toHaveText('12권');
      await press('#shelf-feedback button');
      const row = $('.shelf-book[data-title="일괄 등록"]:visible').first();
      await press(row.locator('summary'));
      if (mobile) {
        await expect(row.locator('.status-sheet')).toBeVisible();
        await expect(row.locator('button[aria-pressed=true]')).toBeFocused();
        await audit('status sheet');
        await page.keyboard.press('Escape');
        await expect(row.locator('summary')).toBeFocused();
        await press(row.locator('summary'));
      }
      await press(row.locator('[data-action=status-read]'));
      await expect(row).toHaveCount(0);
      await press('#view-changed');
      await expect(row.locator('summary')).toHaveText('읽음');
      await press(row.locator('summary'));
      await press(row.locator('[data-action=remove]'));
      await press('#shelf-undo');
      await expect(row.locator('summary')).toHaveText('읽음');
      if (mobile) await press('#tools-toggle');
      await press('.header-actions a[href="/search"]');
      await expect($('#q')).toBeVisible();
      await audit('search');
      await $('#q').fill(edition.title);
      await expect($('.book-options button')).toBeVisible();
      await audit('picker');
      await press('.book-options button');
      await expect($('#recommendation a')).toContainText('듣기');
      if (width === 402) await expect($('#recommendation a')).toBeInViewport({ ratio: 1 });
      await expect($('#library-options a')).toHaveAttribute('href', 'https://example.org/seoul');
      await expect($('#library-options a')).toContainText('예약 가능');
      await audit('detail');
      await press('#save-search-title');
      await expect($('#save-search-title')).toHaveText('담음');
      await press('.detail-nav a[href="#reader-ratings"]');
      await expect($('#ratings-heading')).toBeInViewport();
      await expect($('.rating-card:visible')).toHaveCount(8);
      await press('#rating-missing');
      await expect($('.rating-card:visible')).toHaveCount(1);
      await press('#rating-missing');
      await expect($('.rating-card:visible')).toHaveCount(8);
      await press('.detail-nav a[href="#results-title"]');
      await press('[data-format=audio]:is(button)');
      await expect($('#library-options')).toBeHidden();
      await expect($('#book-results .availability')).toContainText('듣기');
      await audit('holdings');
      await press('.detail-nav a[href="#q"]');
      await press('#open-history');
      await expect($('#history-items')).toContainText(edition.title);
      await audit('history');
      await press('#history-settings > summary');
      await expect($('#history-create')).toBeVisible();
      await audit('sync');
      await press('#close-history');
      const beforeHome = ratingRequests;
      await press('.header-actions a[href="/"]');
      await expect($('.shelf-book:visible').filter({hasText: edition.title})).toHaveCount(1);
      await expect($('#reading-filter :checked')).toHaveCount(1);
      await press('#saved-ratings > summary');
      await press($('#saved-ratings details summary').filter({hasText:edition.title}));
      await expect($('#saved-ratings .rated')).toContainText('9 / 10');
      assert.equal(ratingRequests, beforeHome, '홈에서 평점을 재조회함');
      await press('#saved-ratings > summary');
      if (width === 402 && height === 681) {
        await press('#reading-trigger');
        await press('#select-all');
        await page.setViewportSize({ width: 874, height: 402 });
        await expect($('#reading-dialog')).not.toBeVisible();
        await expect($('.shelf-index input:checked')).toHaveCount(7);
        await page.setViewportSize({ width, height });
        await expect($('#reading-trigger')).toHaveText('모든 상태');
        await press('#find-toggle');
        await $('#shelf-title').fill('지우기 확인');
        await press('#clear-shelf');
        await expect($('#shelf-title')).toBeFocused();
        await expect($('#shelf-title')).toHaveValue('');
        await expect($('#book-picker')).toBeHidden();
        await $('#shelf-title').fill('새로 등록할 책');
        await expect($('.book-picker-fallback')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect($('#book-picker')).toBeHidden();
        await press('#shelf-add [type=submit]');
        await press('.book-picker-fallback');
        await press('#shelf-feedback button');
        const added = $('.shelf-book[data-title="새로 등록할 책"]:visible');
        await expect(added).toBeInViewport();
        await press(added.locator('.shelf-cover-link'));
        await expect($('#detail-title')).toHaveText('새로 등록할 책',{timeout:12000});
      }
      assert.deepEqual(errors, []);
      console.log(engine.name(), width, height, 'passed');
      await context.close();
    }
  } finally { await browser.close(); }
}
