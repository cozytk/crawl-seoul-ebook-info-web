import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium, webkit, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
const requests = [];
// A second, local origin records only the Referer header. Opening a list must
// make a real user-initiated navigation without referring the private shelf.
const target = createServer((req,res) => {
  if (req.url === '/reading') requests.push(req.headers.referer);
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
  res.end('<!doctype html><title>시험 리스트</title>');
});
target.listen(0,'127.0.0.1');
await once(target,'listening');
const address = 'http://127.0.0.1:' + target.address().port + '/reading';
try {
  for (const engine of [chromium,webkit]) {
    const browser = await engine.launch(engine === chromium && process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
    try {
      for (const width of [320,390]) {
        const context = await browser.newContext({baseURL,viewport:{width,height:width===320?568:844},isMobile:true,hasTouch:true});
        try {
          await context.addInitScript(() => { if (!localStorage.getItem('seoul-library:shelf')) localStorage.setItem('seoul-library:shelf','[]'); });
          await context.route('**/api/watches**',r => r.fulfill({json:{}}));
          const page = await context.newPage();
          const dialog = page.locator('#list-archive');
          const audit = async () => {
            const result = await new AxeBuilder({page}).include('#list-archive').withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
            assert.deepEqual(result.violations.map(v => [v.id,v.nodes.map(n=>n.target)]),[]);
            assert.ok(await dialog.evaluate(el=> el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
          };
          await page.goto('/');
          await page.locator('#archive-open').tap();
          await expect(dialog).toBeVisible();
          await expect(dialog.locator('a')).toHaveAttribute('href','https://www.aladin.co.kr/humanities-award/2026.aspx');
          await audit();
          await page.locator('#archive-add').tap();
          await expect(page.locator('#archive-title')).toBeFocused();
          await audit();
          await page.locator('#archive-title').fill('시험 리스트');
          await page.locator('#archive-url').fill(address);
          await page.locator('#archive-save').tap();
          await expect(dialog.getByRole('button',{name:'시험 리스트 수정'})).toBeFocused();
          const before = requests.length;
          const [opened] = await Promise.all([context.waitForEvent('page'),dialog.getByRole('link',{name:'시험 리스트 (새 창)'}).tap()]);
          await opened.waitForLoadState();
          assert.equal(opened.url(),address);
          assert.equal(await opened.evaluate(()=>window.opener === null && document.referrer === ''),true);
          assert.deepEqual(requests.slice(before),[undefined]);
          await opened.close();
          await page.keyboard.press('Escape');
          await expect(dialog).not.toBeVisible();
          await expect(page.locator('#archive-open')).toBeFocused();
          console.log(engine.name(),width,'archive and form axe passed; new tab has no opener or referrer; dialog focus restored.');
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  }
} finally { target.close(); }
