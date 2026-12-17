import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
const books = [
  { title:'데미안', author:'헤르만 헤세', isbn:'9788937460449' },
  { title:'낙관하지 않는 희망', author:'테리 이글턴', isbn:'9791186430187' }
];
const sources = ['kyobo','yes24','aladin','sarak','watcha','goodreads','amazon','librarything'];
const ratings = Object.fromEntries(books.map(({isbn,title}) => [isbn,{
  title, version:2, time:Date.now(), data:{ratings:sources.map((platform,i)=>({
    isbn, platform, rating:i<5?8.3:4.12, rating_scale:i<5?10:5,
    comparison_scope:i<5?'edition':i===6?'original_product':'work',
    ...(i===0?{}:i===1?{text_review_count:588,short_review_count:726}:i===7?{text_review_count:129}:{rating_count:i===2?0:150000})
  }))}}]));
const marker = '<strong>책모임</strong>';
await mkdir('test-results',{recursive:true});
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine===chromium && process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:{});
  try {
    for (const width of [390,320,1440]) {
      if (engine===webkit && width===1440) continue;
      const context=await browser.newContext({baseURL,viewport:{width,height:width===320?610:844},
        hasTouch:width<700,isMobile:width<700,reducedMotion:'reduce',colorScheme:width===320?'dark':'light'});
      await context.addInitScript(({books,ratings})=>{
        if (!localStorage.getItem('seoul-library:shelf')) {
          localStorage.setItem('seoul-library:shelf',JSON.stringify(books));
          localStorage.setItem('seoul-library:ratings:v1',JSON.stringify(ratings));
        }
      },{books,ratings});
      let ratingRequests=0, availabilityRequests=0, leaks=0, releaseIcons;
      const iconsReady=new Promise(resolve=>{releaseIcons=resolve;});
      const errors=[];
      await context.route('**/*',async r=>{
        const req=r.request(), u=new URL(req.url());
        if (decodeURIComponent(req.url()).includes(marker) || req.postData()?.includes(marker)) leaks++;
        if (u.origin!==baseURL) return r.abort();
        if (u.pathname==='/api/ratings') ratingRequests++;
        if (u.pathname.startsWith('/rating-icons/')) await iconsReady;
        if (u.pathname==='/api/search') {
          availabilityRequests++;
          const libraryResults = width === 390 ? ['millie','kyobo-sam'].map(providerId=>({
            providerId,providerName:providerId,ok:true,searchable:true,isExternalProvider:true,
            books:[{...books[0],decision:{state:'borrow_now'},detailURL:'https://example.org/book'}]
          })) : [];
          return r.fulfill({json:{searchedAt:new Date().toISOString(),libraryResults}});
        }
        if (u.pathname.startsWith('/api/')) return r.fulfill({json:{}});
        return r.continue();
      });
      const page=await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror',e=>errors.push(e.name));
      const $=s=>page.locator(s);
      const first=$('.shelf-book[data-book-key="isbn:9788937460449"]:visible').first();
      const second=$('.shelf-book[data-book-key="isbn:9791186430187"]:visible').first();
      const entry=first.locator('[data-action=reason]');
      const all=$('#toggle-all-ratings'), list=first.locator('.shelf-rating-list');
      const field=$('#reason-input'), save=$('#reason-save');
      const screenshot=async label=>{
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' overflow');
        await page.screenshot({path:'test-results/reasons-'+engine.name()+'-'+width+'-'+label+'.png'});
      };
      const audit=async name=>{
        if(width>=700)return;
        const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
        assert.deepEqual(violations.map(v=>[v.id,v.nodes.slice(0,3).map(n=>n.target)]),[],name);
      };
      const saveText=async value=>{await field.fill(value);await save.click();await expect($('#reason-editor')).toBeHidden();};
      await page.goto('/',{waitUntil:'domcontentloaded'});
      await expect($('#shelf-refresh')).toBeEnabled();
      await expect(entry).toHaveText('담은 이유 적기');
      await expect(list).toBeVisible();
      await expect(list.locator('img')).toHaveCount(8);
      const sizes=()=>list.locator('.shelf-rating-row').evaluateAll(rows=>rows.map(r=>[r.offsetHeight,r.offsetWidth]));
      const placeholder=await sizes();
      releaseIcons();
      await expect.poll(()=>list.locator('img').evaluateAll(imgs=>imgs.every(i=>i.naturalWidth>0 && new URL(i.src).origin===location.origin))).toBeTruthy();
      assert.deepEqual(await sizes(),placeholder,'favicon loading shifted row sizes');
      await expect(list.locator('[data-platform=aladin]')).toHaveText('8.3(0)');
      await expect(list.locator('[data-platform=kyobo]')).toHaveAttribute('aria-label',/평가 수 미제공/);
      await expect(list.locator('[data-platform=librarything]')).toHaveAttribute('aria-label',/리뷰 129개/);
      await first.locator('summary').click();
      await expect(entry).toBeVisible();
      await entry.focus();
      await page.keyboard.press('Enter');
      await expect(field).toBeFocused();
      await field.fill('   ');
      await expect(save).toBeDisabled();
      await field.fill('한'.repeat(205));
      assert.equal((await field.inputValue()).length,200);
      await field.fill('독서 모임에서 이야기할 책');
      await field.dispatchEvent('compositionstart');
      await field.press('Control+Enter');
      await expect(field).toBeVisible();
      await field.dispatchEvent('compositionend');
      await screenshot('editor');await audit('reason editor');
      await saveText(' '+marker+'\n두 번째 줄\n긴 내용도 편집에서 확인  ');
      await expect(entry.locator('strong')).toHaveCount(0);
      await expect(entry).toContainText(marker);
      await expect(entry).toBeFocused();
      await expect(second.locator('[data-action=reason]')).toHaveText('담은 이유 적기');
      await page.reload();
      await expect($('#shelf-refresh')).toBeEnabled();
      await expect(entry).toContainText(marker);
      await entry.click();
      await expect(field).toHaveValue(marker+'\n두 번째 줄\n긴 내용도 편집에서 확인');
      await saveText('서로 다른 선택을 한 두 인물을 독서 모임에서 이야기하고 싶어서.');
      await expect(list).toBeVisible();
      await first.evaluate(el=>window.scrollBy(0,el.getBoundingClientRect().top-80));
      await screenshot('open');
      await audit('shelf with note and scores');
      const rows=await list.locator('.shelf-rating-row').evaluateAll(values=>values.map(row=>{
        const [a,b,c]=[...row.children].map(x=>x.getBoundingClientRect());
        return [a.right<=b.left+1 && b.right<=c.left+1 && c.right<=innerWidth && row.scrollWidth<=row.clientWidth+1,row.offsetHeight];
      }));
      assert.ok(rows.every(([ok])=>ok),'ratings overlap');
      const before=availabilityRequests;
      const toggle=first.locator('[data-action=toggle-ratings]');
      await toggle.click();
      await expect(list).toBeHidden();
      if (width===390) {
        // 합성 응답에 유료 옵션이 있어도 한 권은 한 번만 표시한다.
        await expect($('.shelf-sam .shelf-rating-list')).toHaveCount(0);
        await $('[data-view=sam]').click();
        await expect($('.shelf-sam .shelf-rating-list')).toHaveCount(1);
        await expect($('.shelf-sam .shelf-rating-list')).toBeHidden();
        await $('[data-view=available]').click();
        await expect(all).toHaveText('평점 모두 펼치기');
        await $('[data-view=all]').click();
      }
      await expect(all).toHaveText('평점 모두 접기');
      await all.focus();await page.keyboard.press('Space');
      await expect(all).toHaveText('평점 모두 펼치기');
      await expect($('.shelf-rating-list:visible')).toHaveCount(0);
      await expect(entry).toBeVisible();
      await screenshot('closed');
      await toggle.click();await expect(list).toBeVisible();
      await expect(second.locator('.shelf-rating-list')).toBeHidden();
      await expect(all).toHaveText('평점 모두 접기');
      await all.click();
      await entry.click();await saveText('읽고 또 읽기');
      await expect(list).toBeHidden();
      await all.click();
      await expect($('.shelf-rating-list:visible')).toHaveCount(2);
      assert.equal(before,availabilityRequests,'toggling issued an availability request');
      await entry.click();await $('#reason-delete').click();await $('#reason-keep').click();
      await page.keyboard.press('Escape');
      await expect(entry).toHaveText('읽고 또 읽기');
      await entry.click();await $('#reason-delete').click();await $('#reason-erase').click();
      await expect(entry).toHaveText('담은 이유 적기');
      await page.reload();await expect(entry).toHaveText('담은 이유 적기');
      await $('#shelf-bulk summary').click();
      await $('#shelf-titles').fill('새 책');
      await $('#shelf-bulk-form button').click();
      const added=$('.shelf-book[data-title="새 책"]:visible').first();
      await added.locator('summary').click();
      await added.locator('.add-reason').click();
      await saveText('신간 추천');
      await page.reload();
      await expect(added.locator('.book-reason')).toHaveText('신간 추천');
      await expect(entry).toHaveText('담은 이유 적기');
      await added.locator('summary').click();
      await added.locator('[data-action=remove]').click();
      await $('#shelf-undo').click();
      await expect(added.locator('.book-reason')).toHaveText('신간 추천');
      assert.deepEqual([leaks,ratingRequests,errors],[0,0,[]]);
      console.log(engine.name(),width,'PASS; legacy/new book, note CRUD, IME, undo, keyboard, all 8 local favicons, no leaks/rating calls, mixed disclosures; heights',rows.map(r=>r[1]).join(','));
      await context.close();
    }
  } finally {await browser.close();}
}
