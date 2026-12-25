import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const live = process.argv.includes('--live');
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
const proxyURL = process.env.BROWSER_PROXY && new URL(process.env.BROWSER_PROXY);
const proxy = proxyURL && {server:proxyURL.origin,username:decodeURIComponent(proxyURL.username),password:decodeURIComponent(proxyURL.password)};
const first = {title:'데미안',author:'헤르만 헤세',publisher:'민음사',isbn:'9788937460449'};
const second = {...first,publisher:'회귀 시험 판본',isbn:'9780000000019'};
const ratings = [
  {platform:'aladin',comparison_scope:'edition',isbn:first.isbn,rating:8.8,rating_scale:10,text_review_count:242},
  {platform:'kyobo',comparison_scope:'edition',isbn:first.isbn,rating:9.7,rating_scale:10},
  {platform:'goodreads',comparison_scope:'work',rating:4.14,rating_scale:5,rating_count:150745},
  {platform:'amazon',comparison_scope:'original_product',rating:4.6,rating_scale:5,rating_count:3334},
  {platform:'librarything',comparison_scope:'work',rating:3.92,rating_scale:5,text_review_count:129}
];
await mkdir('test-results',{recursive:true});
for (const engine of live ? [webkit] : [chromium,webkit]) {
  const browser = await engine.launch({proxy,...(engine===chromium && {executablePath:process.env.CHROMIUM_PATH})});
  try {
    const context = await browser.newContext({baseURL,isMobile:true,hasTouch:true,viewport:{width:390,height:844},ignoreHTTPSErrors:process.env.BROWSER_PROXY_TEST_CA==='1'});
    // This isolated profile has no user's books, sync code, or existing watch.
    await context.addInitScript(()=>{if (!localStorage.getItem('seoul-library:shelf')) localStorage.setItem('seoul-library:shelf','[]');});
    await context.route('**/api/watches**',r=>r.fulfill({json:{}}));
    const page=await context.newPage();
    page.setDefaultTimeout(30000);
    if (!live) {
      await context.route('**/api/books/suggestions?*',r=>r.fulfill({json:{books:[first,second]}}));
      await context.route('**/api/ratings?*',r=>r.fulfill({json:{ratings:new URL(r.request().url()).searchParams.get('q')===first.isbn ? ratings : [],statuses:{watcha:'identity_mismatch'}}}));
      const search={searchedAt:new Date().toISOString(),libraryResults:[]};
      await context.route('**/api/search/stream?*',r=>r.fulfill({contentType:'text/event-stream',body:'event: done\ndata: '+JSON.stringify(search)+'\n\n'}));
    }
    // Shelf availability and watch jobs are independent of the local rating lookup.
    await context.route('**/api/search?*', r => {
      if (live && new URL(r.request().frame().url()).pathname === '/search') return r.continue();
      return r.fulfill({json:{searchedAt:new Date().toISOString(),libraryResults:[]}});
    });
    let requests=0;
    page.on('request',r=>{const u=new URL(r.url()); if(u.pathname==='/api/ratings' && u.searchParams.get('q')===first.isbn)requests++;});
    await page.goto('/');
    await expect(page.locator('#shelf-empty')).toBeVisible();
    assert.equal(requests,0);
    await page.locator('#tools-toggle').tap();
    await page.locator('a[href="/search"]:visible').first().tap();
    await page.locator('#q').fill(first.title);
    await page.locator('.book-options button').filter({hasText:first.publisher}).first().tap();
    await expect(page.locator('#rating-grid .rated').first()).toBeVisible({timeout:65000});
    await expect(page.locator('#rating-retry')).toBeVisible({timeout:65000});
    assert.equal(new URL(page.url()).searchParams.get('isbn'),first.isbn);
    const sourceScores = await page.locator('#rating-grid .rated').evaluateAll(rows => rows.map(row => ({
      source: row.querySelector('strong').textContent,
      score: row.querySelector('.rating-score').textContent,
      counts: row.querySelector('.rating-count').textContent
    })));
    if (live) {
      await expect(page.locator('#book-results')).toHaveAttribute('aria-busy','false',{timeout:75000});
      for (const control of [page.locator('.holding-route h4 button').first(), page.locator('#ratings-heading button')]) {
        const content = page.locator('#'+await control.getAttribute('aria-controls'));
        await control.tap();
        await expect(content).toBeHidden();
        await expect(control).toBeVisible();
        await control.press('Enter');
        await expect(content).toBeVisible();
      }
      await page.locator('#coverage-status').click();
      const sources = await page.locator('.source-row').evaluateAll(rows => rows.map(row => [
        row.querySelector('a').textContent,row.querySelector('.source-state').textContent
      ]));
      assert.ok(sources.length >= 42);
      console.log('Production catalogue summary:',JSON.stringify(sources));
      await page.locator('#close-sources').click();
    }
    await page.locator('#save-search-title').tap();
    await page.locator('#save-search-feedback a').tap();
    const countAtReturn=requests;
    const card=page.locator('.shelf-book[data-book-key="isbn:'+first.isbn+'"]:visible').first();
    for (let visit=0;visit<2;visit++){
      if (visit) await page.reload();
      await expect(card.locator('.shelf-rating-row')).toHaveCount(sourceScores.length);
      assert.equal(await page.locator('#saved-ratings').evaluate(el=>el.open),false);
      assert.equal(requests,countAtReturn);
    }
    assert.equal(countAtReturn,1);
    const lines = await card.locator('.shelf-rating-row').evaluateAll(rows => rows.map(row => ({
      label:row.getAttribute('aria-label'),score:row.querySelector('.shelf-rating-score').textContent
    })));
    for (const line of lines) {
      const result = sourceScores.find(r=>line.label.startsWith(r.source+' · '));
      assert.ok(result,'source was visible on search');
      const [rating,scale]=result.score.split('/').map(Number);
      assert.equal(line.score,(rating*10/scale).toLocaleString('ko-KR',{maximumFractionDigits:1}));
      assert.ok(line.label.includes('원점수 '+rating+' / '+scale));
      if (['Goodreads','LibraryThing'].includes(result.source)) assert.match(line.label,/작품 전체/);
      else if (result.source==='Amazon') assert.match(line.label,/원서 상품/);
    }
    if (!live) {
      await expect(card.locator('[data-platform=goodreads]')).toHaveText('8.3(150,745)');
      await expect(card.locator('[data-platform=librarything]')).toHaveAttribute('aria-label',/리뷰 129개/);
      await expect(card.locator('[data-platform=kyobo]')).toHaveAttribute('aria-label',/평가 수 미제공/);
    }
    const geometry=await card.locator('.shelf-rating-row').evaluateAll(rows=>rows.every(row=>{
      const [source,score,count]=[...row.children].map(n=>n.getBoundingClientRect());
      return source.right<=score.left+1 && score.bottom<=count.top+1 && count.right<=innerWidth && source.left>=0 && row.scrollWidth<=row.clientWidth+1;
    }));
    assert.ok(geometry,'each source icon and score fit above the count without overlap');
    const audit=await new AxeBuilder({page}).include('.shelf-rating-summary').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
    assert.deepEqual(audit.violations.map(v=>v.id),[]);
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({path:'test-results/shelf-rating-card-'+engine.name()+(live?'-live':'')+'.png'});
    await page.locator('#find-toggle').tap();
    await page.locator('#shelf-title').fill(first.title);
    const alternatives=page.locator('#book-picker .book-options button').filter({has:page.getByText(first.title,{exact:true})}).filter({hasNotText:first.publisher});
    await alternatives.first().tap();
    const other=page.locator('.shelf-book[data-title="데미안"]:visible').filter({hasNot:page.locator('[href*="'+first.isbn+'"]')}).first();
    await expect(other).toBeVisible();
    assert.notEqual(await other.getAttribute('data-book-key'),'isbn:'+first.isbn);
    await expect(other.locator('.shelf-rating-row')).toHaveCount(0);
    assert.equal(requests,countAtReturn);
    const beforeSelection = requests;
    await card.locator('.score-link').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/isbn=9788937460449.*#reader-ratings/);
    await expect(page.locator('#rating-grid .rated').first()).toBeVisible();
    assert.equal(requests,beforeSelection);
    console.log(engine.name(),live?'production':'fixture',sourceScores.length,'scores on 390px shelf after return and reload; fresh scores reused; different edition empty; keyboard link passed.');
  } finally {await browser.close();}
}
