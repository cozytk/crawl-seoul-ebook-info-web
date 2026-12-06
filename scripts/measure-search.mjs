// Live end-to-end measurements. Each edition runs once with fresh browser storage
// and once on a return visit. The CDN and provider caches are left untouched.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from '@playwright/test';

const origin = process.env.BASE_URL || 'http://localhost:3199';
const out = process.env.PERF_DIR || 'test-results/performance';
const editions = [
  ['데미안', '민음사', '9788937460449'],
  ['낙관하지 않는 희망', '우물이있는집', '9791186430187'],
  ['어둠 속의 희망', '창비', '9788936474423']
];
await fs.mkdir(out, {recursive:true});
const proxyURL = process.env.BROWSER_PROXY && new URL(process.env.BROWSER_PROXY);
const proxy = proxyURL && {server:proxyURL.origin, username:decodeURIComponent(proxyURL.username), password:decodeURIComponent(proxyURL.password)};
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, proxy});

function instrument() {
  // DevTools may evict an incremental fetch body. Tee only the small ratings
  // response to record public scope/counts and final server timings.
  const fetchPage = window.fetch;
  window.fetch = async (...args) => {
    const response = await fetchPage(...args);
    if (new URL(response.url, location.href).pathname === '/api/ratings') {
      window.ratingWire = response.clone().text().catch(() => null);
    }
    return response;
  };
  document.addEventListener('click', event => {
    if (!event.target.closest('.book-options button')) return;
    const start = performance.now();
    performance.clearResourceTimings();
    const metrics = window.searchMeasurements = {};
    // Observe completed DOM updates. Sub-frame values are not photon timings.
    const observer = new MutationObserver(() => {
      if (!document.body.classList.contains('has-query')) return;
      const elapsed = +(performance.now()-start).toFixed(1);
      if (document.querySelector('#book-results .book-card')) metrics.holdingFirst ??= elapsed;
      if (!document.querySelector('#recommendation').hidden) metrics.loanFirst ??= elapsed;
      if (document.querySelector('#rating-grid .rated')) metrics.ratingFirst ??= elapsed;
      if (document.querySelector('#book-results').getAttribute('aria-busy') === 'false') metrics.loanDone ??= elapsed;
      if (!document.querySelector('#rating-retry').hidden) metrics.ratingDone ??= elapsed;
      if (metrics.loanDone != null && metrics.ratingDone != null) observer.disconnect();
    });
    observer.observe(document.body, {subtree:true, childList:true, attributes:true});
  }, true);
}

async function measure([title, publisher, isbn]) {
  const context = await browser.newContext({
    baseURL:origin, isMobile:true, hasTouch:true, viewport:{width:390,height:844},
    ignoreHTTPSErrors:process.env.BROWSER_PROXY_TEST_CA === '1'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  const pending = [];
  const network = [];
  page.on('response', response => {
    const {pathname,searchParams} = new URL(response.url());
    if (!['/api/ratings','/api/search/stream'].includes(pathname) || (response.status() >= 300 && response.status() < 400)) return;
    pending.push((async () => {
      const body = await response.body();
      const extension = pathname.endsWith('/stream') ? '.sse' : '.ratings';
      await fs.writeFile(out+'/'+isbn+extension, body);
      network.push({path:pathname, q:searchParams.get('q'), status:response.status(),
        edge:response.headers()['x-vercel-cache'], timing:response.request().timing(), bytes:body.length});
    })().catch(error => {
      network.push({path:pathname, status:response.status(), captureError:error.message});
    }));
  });
  await page.addInitScript(instrument);
  try {
    for (const sample of ['cold','warm']) {
      await page.goto('/search', {waitUntil:'domcontentloaded'});
      await page.locator('#q').fill(title);
      const choice = page.locator('.book-options button').filter({hasText:publisher}).first();
      await choice.tap();
      await page.waitForFunction(() => window.searchMeasurements?.loanDone != null &&
        window.searchMeasurements?.ratingDone != null, null, {timeout:120000});
      assert.equal(new URL(page.url()).searchParams.get('isbn'),isbn);
      const metrics = await page.evaluate(() => ({
        ...window.searchMeasurements,
        progress:document.querySelector('#progress-label').textContent,
        holdings:document.querySelector('#result-meta').textContent,
        ratings:document.querySelector('#rating-status').textContent,
        cached:!document.querySelector('#cache-note').hidden,
        net:performance.getEntriesByType('resource').filter(r=>r.name.includes('/api/search') || r.name.includes('/api/ratings'))
          .map(r=>({path:new URL(r.name).pathname, headers:r.responseStart-r.startTime, end:r.responseEnd-r.startTime, bytes:r.encodedBodySize}))
      }));
      await Promise.all(pending);
      const ratingWire = await page.evaluate(() => window.ratingWire);
      if (ratingWire) {
        const messages = ratingWire.trim().split('\n').map(line=>JSON.parse(line));
        const last = messages.at(-1);
        const data = last.done || last;
        assert.ok(Array.isArray(data.ratings), 'No complete ratings response');
        for (const row of data.ratings.filter(row=>Number.isFinite(row.rating))) {
          if (['goodreads','amazon','librarything'].includes(row.platform)) {
            assert.ok(['work','original_product'].includes(row.comparison_scope));
          } else {
            assert.equal(row.isbn,isbn);
            assert.equal(row.comparison_scope,'edition');
          }
        }
        await fs.writeFile(out+'/'+isbn+'.ratings',ratingWire);
      }
      const line = JSON.stringify({title,isbn,sample,...metrics});
      console.log(line);
      await fs.appendFile(out+'/summary.jsonl',line+'\n');
    }
    await Promise.all(pending);
    await fs.writeFile(out+'/'+isbn+'.net.json',JSON.stringify(network));
  } finally { await context.close(); }
}

try {
  for (const edition of editions) {
    if (!process.env.BOOK_ISBN || edition[2] === process.env.BOOK_ISBN) await measure(edition);
  }
} finally { await browser.close(); }
