import assert from 'node:assert/strict';
import { chromium, webkit, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
const sources = ['alpha','beta'].map(id => ({id,name:id+' 도서관',baseURL:'https://example.org/'+id}));
const makeBook = (title, isbn = '9788937460449') => ({ title, isbn, author:'테스트 작가', publisher:'검증 출판사' });
const result = (title,id,mode='ok') => ({
  providerId:id,providerName:id+' 도서관',searchable:mode!=='fail',ok:mode!=='fail',
  partialResults:mode==='partial',checkedAt:new Date().toISOString(),searchURL:'https://example.org/'+id,
  books:['none','fail'].includes(mode) ? [] : [{...makeBook(title),titleMatch:{level:'exact'},detailURL:'https://example.org/'+id,
    decision:{state:id==='alpha'?'borrow_now':'reserve',reason:'reservation_action_available'}}]
});
for (const engine of [chromium,webkit]) {
  const browser = await engine.launch(engine===chromium && process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:{});
  try {
    const context = await browser.newContext({baseURL,viewport:{width:390,height:844},isMobile:true,hasTouch:true,
      colorScheme:'dark',reducedMotion:'reduce'});
    const page = await context.newPage();
    const errors = [];
    const $ = s=>page.locator(s);
    page.on('pageerror', e=>errors.push(e.message));
    await context.route('**/*', r => {
      const url=new URL(r.request().url());
      if(url.origin!==new URL(baseURL).origin) return r.abort();
      if(!url.pathname.startsWith('/api/')) return r.continue();
      const q=url.searchParams.get('q');
      if(url.pathname==='/api/config/providers')return r.fulfill({json:{libraryProviders:sources}});
      if(url.pathname==='/api/books/suggestions')return r.fulfill({json:{books:[makeBook(q)]}});
      return r.fulfill({json:{}});
    });
    await page.addInitScript(()=>{
      localStorage.setItem('seoul-library:shelf','[]');
      const fetchOriginal=window.fetch;
      // Deliberately ignore AbortSignal for these two endpoints: a late response
      // from a cancelled transport must still not replace the current edition.
      window.streams=[];window.scores=[];
      window.fetch=(s,options)=>{
        if(String(s).startsWith('/api/ratings?'))return new Promise(resolve=>window.scores.push(score=>resolve(
          new Response(JSON.stringify({ratings:[{platform:'kyobo',isbn:'9788937460449',rating:score,rating_scale:10,
            rating_count:73,comparison_scope:'edition'}]}),{headers:{'Content-Type':'application/json'}}))));
        if(!String(s).startsWith('/api/search/stream?'))return fetchOriginal(s,options);
        const params=Object.fromEntries(new URL(s,location.href).searchParams);
        const body=new ReadableStream({start(out){
          const emit=(tag,row)=>out.enqueue(new TextEncoder().encode('event: '+tag+'\r\ndata: '+JSON.stringify(row)+'\r\n\r\n'));
          window.streams.push({params,emit,close:()=>out.close()});
          options.signal.addEventListener('abort',()=>{
            if(options.signal.reason?.name==='OfflineError')out.error(options.signal.reason);
          });
          emit('start',{totalProviders:params.providers?.split(',').length||2,searchedAt:new Date().toISOString()});
        }});
        return Promise.resolve(new Response(body,{headers:{'Content-Type':'text/event-stream'}}));
      };
    });
    const count=async n=>page.waitForFunction(n=>streams.length===n,n,{timeout:4500});
    const emit=async (i,tag,data)=>page.evaluate(([i,tag,data])=>streams[i].emit(tag,data),[i,tag,data]);
    const finish=async (i,done=true)=>page.evaluate(([i,done])=>{
      if(done)streams[i].emit('done',{searchedAt:new Date().toISOString()});
      streams[i].close();
    },[i,done]);
    const idle=()=>expect($('#book-results')).toHaveAttribute('aria-busy','false');
    const choose=async title=>{
      await $('#q').fill(title);await $('#q').press('Enter');
      await $('.book-options button').first().click();
    };
    const audit=async label=>{
      const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
      assert.deepEqual(result.violations.map(v=>[v.id,v.nodes.slice(0,5).map(n=>n.target)]),[],label);
    };
    await page.goto('/');
    await expect($('#shelf-empty')).toBeVisible();
    await audit('dark empty shelf');
    await $('#open-history').click();await audit('dark sync');await page.keyboard.press('Escape');
    await page.goto('/search');
    await expect($('#source-count')).toHaveText('2');
    await audit('dark search');
    await $('#q').evaluate(input=>{
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      input.value='테스';input.dispatchEvent(new Event('input'));
      input.form.requestSubmit();
    });
    await page.waitForTimeout(340);
    await expect($('#book-picker')).toBeHidden();
    await $('#q').evaluate(input=>input.dispatchEvent(new CompositionEvent('compositionend')));
    await $('#q').fill('초기');await $('#q').press('Enter');await $('.book-options button').first().waitFor();
    await $('#q').focus();await $('#q').press('ArrowDown');await expect($('.book-picker-fallback')).toBeFocused();
    await page.keyboard.press('Escape');await expect($('#q')).toBeFocused();
    await choose('첫번째'); await count(1);
    await expect($('#result-meta')).not.toContainText('0개');
    await expect($('#announcement')).toHaveAttribute('aria-live','polite');
    await choose('첫번째'); await page.waitForTimeout(150);
    assert.deepEqual(await page.evaluate(()=>[streams.length,scores.length]),[1,1]);
    await choose('두번째');await count(2);
    await emit(1,'provider',result('두번째','alpha'));
    await expect($('#recommendation a')).toBeVisible();
    await expect($('#cancel-search')).toBeVisible();
    const before=await $('#cancel-search').boundingBox();
    await page.evaluate(()=>{scores[1](9.4);scores[0](2.1);});
    await emit(0,'provider',result('첫번째','beta'));
    await expect($('#rating-grid')).toContainText('9.4');
    await expect($('#detail-title')).toHaveText('두번째');
    await expect($('#book-results')).not.toContainText('첫번째');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await expect($('#cancel-search')).toBeVisible();
    assert.equal((await $('#cancel-search').boundingBox()).y,before.y);
    await finish(1);await idle();
    await expect($('#search-warning')).toContainText('응답이 도착하지');
    await expect($('#progress-label')).not.toContainText('완료');
    await $('#coverage-status').click();
    await expect($('.source-row')).toHaveCount(2);
    await $('#filter-issues').focus();
    await page.keyboard.press('Space');
    await expect($('#filter-issues')).toHaveAttribute('aria-pressed','true');
    await expect($('.source-row')).toHaveCount(1);
    await expect($('.source-row')).toContainText('beta 도서관');
    await audit('dark missing provider');
    await page.getByRole('button',{name:'beta 도서관 다시 확인'}).click();
    await count(3);
    assert.equal(await page.evaluate(()=>streams[2].params.providers),'beta');
    await emit(2,'provider',result('두번째','beta'));await finish(2);await idle();
    await expect($('#search-warning')).toBeHidden();
    await expect($('.availability-row')).toHaveCount(2);
    await $('#results-title button').click();
    await $('#route-index [data-route=reserve]').click();
    await expect($('.holding-route[data-route=reserve] button').first()).toBeFocused();
    await expect($('.holding-route[data-route=reserve] a').first()).toHaveAttribute('href','https://example.org/beta');
    await expect($('.holding-route[data-route=reserve] a').first()).toHaveAttribute('rel',/noopener/);
    await $('#q').scrollIntoViewIfNeeded();
    await audit('dark result');
    await $('#rating-retry').focus();
    await page.keyboard.press('Enter');
    await expect($('#ratings-heading button')).toBeFocused();
    await expect($('#rating-grid')).toHaveAttribute('aria-busy','true');
    await expect($('#rating-grid')).toContainText('9.4');
    await page.evaluate(()=>scores.at(-1)(9.5));
    await expect($('#rating-grid')).toHaveAttribute('aria-busy','false');
    await expect($('#rating-grid')).toContainText('9.5');
    await count(3);
    await $('#coverage-status').click();await audit('dark sources');
    await expect($('#filter-issues')).toBeHidden();
    await expect($('.source-row')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect($('#coverage-status')).toBeFocused();
    await $('#refresh-search').click();await count(4);
    await $('#cancel-search').click();await expect($('#progress-label')).toContainText('중지');
    await page.evaluate(()=>{dispatchEvent(new Event('online'));dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))});
    await expect($('.availability-row')).toHaveCount(2);await count(4);

    await choose('빈결과');await count(5);
    for(const id of ['alpha','beta'])await emit(4,'provider',result('빈결과',id,'none'));
    await finish(4);await idle();
    await expect($('.empty-state')).toContainText('찾지 못했어요');
    await $('#refresh-search').click();await count(6);
    await emit(5,'provider',result('빈결과','alpha','fail'));await emit(5,'provider',result('빈결과','beta','none'));
    await finish(5);await idle();await expect($('.empty-state')).toContainText('확정할 수 없어요');
    await $('#refresh-search').click();await count(7);
    await emit(6,'provider',result('빈결과','beta','partial'));await finish(6,false);await idle();
    await expect($('#search-warning')).toContainText('중간에 끊겼습니다');
    await expect($('.availability-row')).toHaveCount(1);
    await page.goBack();await expect($('#detail-title')).toHaveText('두번째');await idle();
    await page.goForward();await expect($('#detail-title')).toHaveText('빈결과');await idle();
    await choose('오프라인');await count(8);
    await emit(7,'provider',result('오프라인','alpha'));await expect($('.availability-row')).toHaveCount(1);
    await page.evaluate(()=>dispatchEvent(new Event('offline')));await idle();
    await expect($('#connection')).toContainText('오프라인');
    await expect($('#search-warning')).toContainText('연결되면');
    await page.evaluate(()=>{dispatchEvent(new Event('online'));dispatchEvent(new Event('online'))});
    await expect($('#connection')).toBeEmpty();
    await count(9);assert.equal(await page.evaluate(()=>streams[8].params.providers),'beta');
    await emit(8,'provider',result('오프라인','beta'));await finish(8);await idle();
    await $('#status-filter').selectOption('reserve');
    const url=page.url();
    await page.reload();await idle();await expect($('#cache-note')).toBeVisible();
    assert.equal(page.url(),url);await expect($('#status-filter')).toHaveValue('reserve');await count(0);
    await page.evaluate(()=>{
      const now=Date.now();Date.now=()=>now+121000;
      dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await count(1);
    await expect($('#book-results')).toHaveAttribute('aria-busy','true');
    assert.equal(await page.evaluate(()=>streams[0].params.providers),'alpha,beta');
    await page.goto('/search?q=새검색');
    await count(1);await expect($('#q')).toHaveValue('새검색');
    await page.reload();await count(1);await expect($('#q')).toHaveValue('새검색');
    await page.evaluate(()=>streams[0].close());await idle();
    await $('#coverage-status').click();
    await page.getByRole('button',{name:'alpha 도서관 다시 확인'}).click();await count(2);
    await emit(1,'provider',result('새검색','alpha'));await finish(1);await idle();
    await expect($('#search-warning')).toContainText('응답하지 않은');
    await expect($('#progress-label')).not.toContainText('완료');
    if(engine===chromium) {
      const cdp=await context.newCDPSession(page);
      await Promise.all([page.waitForEvent('domcontentloaded'),cdp.send('Page.reload',{ignoreCache:true})]);await count(1);await expect($('#q')).toHaveValue('새검색');
    }
    assert.deepEqual(errors,[]);
    console.log(engine.name(),'PASS • picker keys, duplicate query, out-of-order lending/ratings, incomplete done, retry, reservation jump, abort, zero/error, interruption, history, offline events, reload and TTL. Dark axe passed.');
  } finally {await browser.close();}
}
