import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webkit,chromium,expect } from '@playwright/test';
import { emptyJournal } from '../public/journal-model.js';

const baseURL=process.env.BASE_URL || 'http://127.0.0.1:3199';
assert.ok(['127.0.0.1','localhost','crawl-seoul-ebook-info-web-six.vercel.app',
  'crawl-seoul-ebook-info-web.vercel.app'].includes(new URL(baseURL).hostname));
const marker='SYNTHETIC_LOCAL_97';
const books=['planned','borrowed','planned','reserved','paused','read','reading','planned','stopped']
  .map((readingStatus,i)=>({title:'합성 도서 '+i,author:'가상 작가',isbn:'978123456789'+i,readingStatus}));
const titles=books.map((b,i)=>i===2 ? b.title : b);
const toJournal=(b,i,status)=>({id:'b'+i,title:b.title,author:b.author,edition:b.isbn,source:'local',
  review:false,status,start:'',end:'',entries:[{id:'e'+i,kind:'position',location:'4장',quote:marker,memo:'',date:'',source:'local'}]});
const file={ ...emptyJournal(),books:[toJournal(books[0],0,'reading'),toJournal(books[1],1,'read'),
  toJournal(books[3],3,'reading'),toJournal({...books[4],title:marker},4,'reading')] };
function data(i,mode,ms) {
  const checkedAt=new Date(ms).toISOString();
  const book={...books[i],decision:{state:'borrow_now'},isMutualLoanAvailable:mode==='mutual'};
  const p={providerId:'sample',providerName:'합성 도서관',ok:true,searchable:true,checkedAt,
    isPhysicalProvider:mode==='mutual',books:mode==='empty' ? [] : [book],cacheHit:mode==='cache'};
  const sources=mode==='partial' ? [p,{providerId:'failed',ok:false,searchable:false,books:[]}] : [p];
  return {searchedAt:new Date().toISOString(),libraryResults:sources,totalProviders:sources.length};
}
for (const engine of [webkit,chromium]) {
  const browser=await engine.launch();
  try {
    for (const width of [320,390]) {
      const context=await browser.newContext({baseURL,hasTouch:true,isMobile:true,serviceWorkers:'block',
        viewport:{width,height:width===320?640:844}});
      const errors=[], calls=[], extra=[];
      let mode='held',release,peak=0,active=0;
      const pending=()=>new Promise(resolve=>{release=resolve;});
      let pause=pending();
      const page=await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror',e=>errors.push(e.message));
      await context.route('**/*',async route=>{
        const req=route.request(), u=new URL(req.url());
        if (decodeURI(req.url()).includes(marker) || req.postData()?.includes(marker)) errors.push('private data leak');
        if (u.origin!==baseURL) return route.abort();
        if (u.pathname==='/api/search') {
          const i=books.findIndex(b=>b.title===u.searchParams.get('q'));
          calls.push([i,u.searchParams.get('scope'),u.searchParams.get('fresh')]);
          peak=Math.max(peak,++active);
          const answer=mode;
          if (answer==='held') await pause;
          active--;
          if (answer==='failed') return route.fulfill({status:503,body:'offline'});
          if (answer==='abort') return route.abort();
          const ms=answer==='cache' ? Date.now()-1200000 : Date.now();
          return route.fulfill({json:data(i,answer==='held' ? 'empty' : answer,ms)});
        }
        if (u.pathname.startsWith('/api/')) {
          extra.push(u.pathname);
          return route.fulfill({json:{id:'stub',status:'running',nextCheckAt:new Date(Date.now()+86400000).toISOString()}});
        }
        if (req.method()!=='GET') return route.abort();
        return route.continue();
      });
      const $=s=>page.locator(s);
      const tap=s=>$(s).tap();
      const row=i=>'.shelf-book[data-title="'+books[i].title+'"]:visible';
      const progress=$('#shelf-progress'),refresh=$('#shelf-refresh');
      const summary=()=>$('#last-check').getAttribute('data-time');
      const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('seoul-library:shelf')));
      await page.goto('/journal.html');
      await tap('#files');
      await $('#file').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file))});
      await tap('#apply');
      await expect($('.book-row')).toHaveCount(4);
      const start=Date.now();
      const past=[[0,'now',361],[2,'empty',31],[3,'mutual',15],[6,'now',350],[7,'empty',39]]
        .map(([i,m,age])=>[books[i].title,data(i,m,start-age*60000)]);
      await page.evaluate(async ({titles,past})=>{
        localStorage.setItem('seoul-library:shelf',JSON.stringify(titles));
        // Visible shelf rows refresh scores independently. Keep them fresh so
        // this test still catches extra API calls triggered by loan checks.
        const { storage, sites, mergeRecord } = await import('/rating-cache.js');
        const ratings = [{ platform:'kyobo', rating:8, rating_scale:10 }];
        const statuses = Object.fromEntries(Object.keys(sites).map(site=>[site,'done']));
        localStorage.setItem(storage,JSON.stringify(Object.fromEntries(titles.filter(book=>book.isbn)
          .map(book=>[book.isbn,mergeRecord(null,{ ratings,statuses },Date.now(),book.title,book)]))));
        const { writeSearchCache }=await import('/search-cache.js');
        await Promise.all(past.map(([title,d])=>writeSearchCache(title,d)));
      },{titles,past});
      await page.goto('/');
      await expect(progress).toContainText('5/5권');
      await expect(progress).toContainText('2권 확인 중');
      assert.deepEqual(calls,[[2,null,'1'],[7,null,'1']]);
      assert.equal(await summary(),past[2][1].libraryResults[0].checkedAt);
      await expect($(row(0)+' .book-access')).not.toContainText('확인 중');
      await expect($('.shelf-book:visible')).toHaveCount(9);
      await expect($('.header-actions .journal-link,#open-history:is(.header-actions *)')).toHaveCount(0);
      await tap('#tools-toggle');
      await expect($('.header-tools .journal-link')).toBeVisible();
      await expect($('#open-history')).toBeVisible();
      await tap('#tools-toggle');
      await expect($('.shelf-mutual .shelf-book:visible')).toHaveCount(1);
      release();
      await expect(refresh).toBeEnabled();
      assert.equal(peak,2);
      assert.deepEqual(calls.map(c=>c[0]),[2,7,0]);
      await expect(progress).toContainText('새 확인 3');
      const last=await summary();
      const before=calls.length;
      await page.reload();
      await expect(refresh).toBeEnabled();
      await expect(progress).toContainText('5/5권');
      await expect(progress).toContainText('저장 결과');
      assert.equal(await summary(),last);
      assert.equal(calls.length,before);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await tap('[data-group=current]');
      await tap('#check-toggle');
      await expect($('.shelf-book:visible')).toHaveCount(3);
      for(const i of [0,1,6]) await expect($(row(i))).toBeVisible();
      await expect(refresh).toHaveAccessibleName(/현재 필터 2권/);
      await tap('[data-group=wanted]');
      await expect($('.shelf-book:visible')).toHaveCount(3);
      for(const i of [2,3,7]) await expect($(row(i))).toBeVisible();
      await expect(refresh).toHaveAccessibleName(/현재 필터 3권/);
      if (width===390) {
        await tap('[data-view=available]');
        await expect($('.shelf-mutual .shelf-book:visible')).toHaveCount(0);
        await expect(refresh).toBeDisabled();
        await tap('[data-view=all]');
      }
      const extraBefore=extra.length;
      pause=pending();
      await refresh.evaluate(b=>{b.click();b.click();});
      await expect(progress).toContainText('2권 확인 중');
      await expect(progress).toContainText('3/3권');
      release();
      await expect(refresh).toBeEnabled();
      assert.deepEqual(calls.slice(before),[2,3,7].map(i=>[i,'loans','1']));
      const manualTime=await summary();
      const length=calls.length;
      for (const answer of ['partial','failed','abort','cache']) {
        mode=answer;
        await tap(row(2)+' summary');
        await tap('[data-action=retry]:visible');
        await expect(refresh).toBeEnabled();
        assert.equal(await summary(),manualTime);
        await expect($(row(2)+' .book-access')).toContainText('일치하는 책 없음');
        await expect(progress).toContainText(answer==='cache' ? '캐시' : '재시도');
      }
      assert.deepEqual(calls.slice(length),Array(4).fill([2,'loans','1']));
      assert.equal(extra.length,extraBefore);
      await context.setOffline(true);
      await expect(refresh).toBeDisabled();
      await expect(progress).toContainText('오프라인');
      assert.equal(await summary(),manualTime);
      await context.setOffline(false);
      await expect(refresh).toBeEnabled();
      mode='held';
      pause=pending();
      await refresh.tap();
      await expect(progress).toContainText('2권 확인 중');
      const hide=hidden=>page.evaluate(value=>{
        Object.defineProperty(document,'hidden',{value,configurable:true});
        document.dispatchEvent(new Event('visibilitychange'));
      },hidden);
      await hide(true);
      release();
      const interrupted=calls.length;
      await hide(false);
      await expect(refresh).toBeEnabled();
      await expect(progress).toContainText('재시도');
      assert.equal(calls.length,interrupted);
      assert.equal(await summary(),manualTime);
      await tap('[data-group=all]');
      await expect($('.shelf-book:visible')).toHaveCount(9);
      // After a longer background period both intervals expire. A previously
      // immediate copy must be last, behind the four waiting books.
      await hide(true);
      await page.evaluate(()=>{
        const clock=Date.now.bind(Date);
        Date.now=()=>clock()+31*60000;
      });
      mode='empty';
      await hide(false);
      await expect.poll(()=>calls.length).toBe(interrupted+5);
      await expect(refresh).toBeEnabled();
      assert.deepEqual(calls.slice(interrupted).map(c=>c[0]),[0,2,3,7,6]);
      assert.deepEqual(await state(),titles);
      assert.ok(extra.every(path=>path==='/api/watches'));
      await tap('#tools-toggle');
      await tap('.header-tools .journal-link');
      await expect($('.book-row')).toHaveCount(4);
      await tap('#files');
      const wait=page.waitForEvent('download');
      await tap('#backup');
      assert.deepEqual(JSON.parse(await readFile(await (await wait).path(),'utf8')),file);
      assert.deepEqual(errors,[]);
      await context.close();
      console.log(engine.name(),width,'shelf refresh PASS');
    }
  } finally { await browser.close(); }
}
