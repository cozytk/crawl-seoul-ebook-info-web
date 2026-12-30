// Isolated local origin. Never use a real account, watch, library or rating API.
import { chromium, webkit, expect } from '@playwright/test';
import assert from 'node:assert/strict';
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
assert.ok(['127.0.0.1','localhost'].includes(new URL(baseURL).hostname));
const original = {title:'낙관하지 않는 희망',author:'테리 이글턴',isbn:'9791186430187'};
const another = {title:'데미안',author:'헤르만 헤세',isbn:'9788937460449'};
const store = 'seoul-library:ratings:v1';
const shelf = 'seoul-library:shelf';
const platforms = ['kyobo','yes24','aladin','sarak','watcha','goodreads','amazon','librarything'];
const mock = (isbn,score) => ({
  ratings:[{platform:'kyobo',rating:score,rating_scale:10,rating_count:4,isbn,comparison_scope:'edition'}],
  statuses:Object.fromEntries(platforms.map(id => [id,id==='kyobo' ? 'done' : 'not_found']))
});
for (const engine of [chromium,webkit]) {
  if (process.env.ENGINE && engine.name() !== process.env.ENGINE) continue;
  const browser = await engine.launch(engine === chromium && process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
  try {
    const context = await browser.newContext({baseURL,viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
    const errors = [], calls = [];
    let active = 0, peak = 0;
    await context.addInitScript(({shelf}) => {
      Object.defineProperty(navigator,'standalone',{value:true});
      if (!localStorage.getItem(shelf)) localStorage.setItem(shelf,'[]');
    },{shelf});
    await context.route('**/*',async route=>{
      const url = new URL(route.request().url());
      if (url.origin !== baseURL) return route.abort();
      if (url.pathname === '/api/config/providers' || !url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname === '/api/ratings') {
        const isbn = url.searchParams.get('q');
        calls.push(isbn);
        peak = Math.max(peak,++active);
        await new Promise(resolve=>setTimeout(resolve,150));
        --active;
        return route.fulfill({json:mock(isbn,url.searchParams.has('fresh') ? 9 : 8)});
      }
      if (url.pathname === '/api/books/suggestions') return route.fulfill({json:{books:[original]}});
      if (url.pathname.startsWith('/api/search')) {
        const result = {searchedAt:new Date().toISOString(),libraryResults:[]};
        return url.pathname.endsWith('/stream')
          ? route.fulfill({contentType:'text/event-stream',body:'event: done\ndata: '+JSON.stringify(result)+'\n\n'})
          : route.fulfill({json:result});
      }
      if (url.pathname === '/api/history-sync') errors.push('unexpected sync request');
      return route.fulfill({json:{}});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('/search');
    await page.locator('#q').fill(original.title);
    await page.locator('.book-options button').first().tap();
    await expect(page.locator('#rating-grid .rated')).toHaveCount(1);
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined}));
    await page.locator('#share-search').tap();
    const shared = new URL(await page.locator('#share-url').inputValue());
    assert.equal(shared.searchParams.get('isbn'),original.isbn);
    assert.equal(shared.hash,'');
    await page.locator('#close-share').tap();
    await page.locator('#save-search-title').tap();
    await expect(page.locator('#save-search-title')).toHaveText('담음');
    await page.locator('.header-actions [href="/"]').tap();
    const score = title => page.locator('.shelf-book[data-title="'+title+'"] .shelf-rating-row .shelf-rating-score');
    await expect(score(original.title)).toHaveText('8');
    await page.locator('.shelf-book .score-link').first().tap();
    await expect(page).toHaveURL(/#reader-ratings$/);
    await expect(page.locator('#ratings-heading')).toBeInViewport();
    await page.locator('#rating-retry').tap();
    await expect(page.locator('#rating-grid .rating-ten')).toContainText('9');
    await page.goBack();
    await expect(score(original.title)).toHaveText('9');
    await page.reload();
    await expect(score(original.title)).toHaveText('9');
    assert.deepEqual(calls,[original.isbn,original.isbn]);
    // Use the production merge entry point for membership from a second replica.
    await context.setOffline(true);
    await page.evaluate(async ({original,another})=>{
      const {acceptShelf} = await import('/shelf-local.js');
      const {seedShelf} = await import('/shelf-replica.js');
      acceptShelf('fixture',seedShelf([another,original]));
    },{original,another});
    await expect(page.locator('.shelf-book:visible')).toHaveCount(2);
    await page.waitForTimeout(650);
    assert.equal(calls.length,2);
    await context.setOffline(false);
    await expect(score(another.title)).toHaveText('8');
    await expect(score(original.title)).toHaveText('9');
    // Another tab may finish in the same millisecond as the last snapshot.
    const tab = await context.newPage();
    await tab.goto('/search');
    await tab.evaluate(({store,original})=>{
      const records = JSON.parse(localStorage.getItem(store));
      records[original.isbn].data.ratings[0].rating = 9.5;
      localStorage.setItem(store,JSON.stringify(records));
    },{store,original});
    await tab.close();
    await page.bringToFront();
    await expect(score(original.title)).toHaveText('9.5');
    await page.evaluate(()=>{
      for (let i=0;i<8;i++) {
        window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('shelf-updated'));
      }
    });
    await page.waitForTimeout(850);
    assert.deepEqual(calls,[original.isbn,original.isbn,another.isbn]);
    await expect(score(original.title)).toHaveText('9.5');
    // Resume a stale standalone session without destroying unsaved input.
    await page.route(baseURL+'/',async route=>{
      const response = await route.fetch();
      await route.fulfill({response,body:(await response.text()).replace(/\/shelf\.js\?v=\d+/,'/shelf.js?v=next')});
    });
    await page.evaluate(()=>{
      const now = Date.now();
      Date.now = () => now + 901000;
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    await expect(page.locator('.release-update')).toBeVisible({timeout:12000});
    await expect(score(original.title)).toHaveText('9.5');
    // A long shelf with an outdated cache should only query visible rows.
    await page.close();
    const longPage = await context.newPage();
    await longPage.goto('/search');
    await longPage.evaluate(({shelf,store,original})=>{
      localStorage.clear();
      const batch = Array.from({length:20},(_,i)=>({...original,title:'테스트 '+i,isbn:String(9791186430100+i)}));
      localStorage.setItem(shelf,JSON.stringify(batch));
      localStorage.setItem(store,JSON.stringify({[batch[0].isbn]:{version:2,lookupRevision:4,time:Date.now(),data:{ratings:[]}}}));
    },{shelf,store,original});
    await longPage.goto('/');
    await expect(longPage.locator('.shelf-rating-row').first()).toBeVisible({timeout:15000});
    await longPage.waitForTimeout(1800);
    assert.ok(peak<=2,'at most two simultaneous lookups');
    assert.ok(calls.length>=5 && calls.length<15,'only visible books');
    assert.equal(new Set(calls.slice(3)).size,calls.length-3);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),'PASS save, deep link, retry, reload, offline sync, online, tab storage, resume, release prompt, stale version, visible only',calls.length,'peak',peak);

  } finally { await browser.close(); }
}
