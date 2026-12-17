import assert from 'node:assert/strict';
import { mkdir,readFile } from 'node:fs/promises';
import { chromium,webkit,expect } from '@playwright/test';
import { emptyJournal,validate } from '../public/journal-model.js';

// Isolated browsers only. All API requests are mocked and all data is synthetic.
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
assert.ok(['127.0.0.1','localhost','crawl-seoul-ebook-info-web-six.vercel.app',
  'crawl-seoul-ebook-info-web.vercel.app'].includes(new URL(baseURL).hostname));
await mkdir('test-results',{recursive:true});
const marker = 'SYNTHETIC_JOURNAL_73';
const target = { title:'합성 도서와 여러 판본',author:'가상 저자',isbn:'9781234567897' };
const variant = { ...target,isbn:'9781234567880' };
const newEdition = { ...variant,isbn:'9781234567873' };
const raw = 'M7[Demo/test99.xhtml/6]!/120:4,/120:11!';
const row = { id:'e1',quote:marker+' original',memo:'',kind:'position',location:raw,date:'2025-04-06',source:'millie' };
const original = { id:'b1',title:target.title,author:target.author,edition:target.isbn,review:false,
  source:'millie',status:'reading',start:'2025-03-03',end:'',entries:[row,
    { ...row,id:'e2',quote:'합성 구절 2',location:'4장 작은 절' },
    { ...row,id:'e3',quote:'합성 구절 3',kind:'page',location:'33' }] };
const other = { ...original,id:'b2',edition:variant.isbn,entries:[],review:true };
const unrelated = { ...other,id:'b3',author:'가상 동명 도서 작가',edition:'' };
const initial = { ...emptyJournal(),books:[original,other,unrelated] };
for (const engine of [webkit,chromium]) {
  const browser = await engine.launch();
  try {
    for (const width of [390,320]) {
      const context = await browser.newContext({ baseURL,viewport:{width,height:width===320?568:844},
        serviceWorkers:'block',isMobile:true,hasTouch:true });
      const errors = [];
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',async d=>{ errors.push('unexpected dialog'); await d.dismiss(); });
      await context.route('**/*',route=>{
        const req = route.request();
        const url = new URL(req.url());
        if ([marker,raw].some(s=>decodeURI(req.url()).includes(s) || req.postData()?.includes(s))) errors.push('journal data request');
        if (url.origin!==baseURL) return route.abort();
        if (url.pathname.startsWith('/api/')) {
          if (page.url().includes('/journal.html')) errors.push('API call by journal');
          const json = value=>route.fulfill({json:value});
          const result = { libraryResults:[],searchedAt:new Date().toISOString() };
          switch (url.pathname) {
            case '/api/config/providers': return json({ libraryProviders:[],physicalProviders:[],externalProviders:[] });
            case '/api/books/suggestions': return json({books:[variant]});
            case '/api/search': return json(result);
            case '/api/search/stream': return route.fulfill({contentType:'text/event-stream',body:'event: done\ndata: '+JSON.stringify(result)+'\n\n'});
            case '/api/ratings': return json({ratings:[]});
            default: return json({});
          }
        }
        if (req.method()!=='GET') {
          errors.push('unexpected write');
          return route.abort();
        }
        return route.continue();
      });
      await context.addInitScript(book=>{
        if (!localStorage.getItem('seoul-library:shelf')) localStorage.setItem('seoul-library:shelf',JSON.stringify([book]));
      },target);
      const $ = selector=>page.locator(selector);
      const tap = selector=>$(selector).tap();
      async function pinned(book) {
        await expect($('#fixed-title')).toBeVisible();
        await expect($('#fixed-title')).toHaveText(book.title);
        await expect($('#fixed-author')).toHaveText(book.author || '저자 정보 없음');
        await expect($('#quote')).toBeFocused();
        for (const id of ['choose','narrow','which','identity']) await expect($('#'+id)).toBeHidden();
        assert.equal(await $('#which').evaluate(n=>n.required || !n.disabled),false);
        assert.ok(!/978\d{10}/.test(await $('#editor').innerText()));
        assert.ok(await page.evaluate(()=> {
          const editor=document.querySelector('#editor');
          return editor.scrollWidth<=editor.clientWidth+1 &&
            document.querySelector('#fixed-title').getBoundingClientRect().bottom<=
            document.querySelector('#fixed-author').getBoundingClientRect().top;
        }));
        assert.equal(new URL(page.url()).search+new URL(page.url()).hash,'');
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('bookway:write')),null);
      }
      async function save(memo) {
        await $('#memo').fill(marker+' '+memo);
        await tap('#save');
        await expect($('#editor')).toBeHidden();
        await expect($('#entries')).toContainText(memo);
      }
      async function backup() {
        await tap('#files');
        const waiting = page.waitForEvent('download');
        await tap('#backup');
        const data = validate(JSON.parse(await readFile(await (await waiting).path(),'utf8')));
        await tap('#close-files');
        return data.books;
      }
      await page.goto('/journal.html');
      await tap('#files');
      await $('#file').setInputFiles({ name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(initial)) });
      await tap('#apply');
      await expect($('.book-row')).toHaveCount(3);
      await tap('.book-row:has-text("'+target.isbn+'")');
      await expect($('article small')).toHaveText(['밀리 · 2025-04-06','밀리 · 2025-04-06 · 4장 작은 절','밀리 · 2025-04-06 · 33쪽']);
      await expect($('#detail')).not.toContainText(raw);
      await tap('article:first-child .entry-actions button:first-child');
      await pinned(target);
      await expect($('#location-fields')).toBeHidden();
      await expect($('#location')).toHaveValue('');
      await save('edited');
      await tap('#add-note');
      await pinned(target);
      await expect($('#location-fields')).toBeVisible();
      await $('#quote').fill(marker+' quote');
      await save('detail');
      await page.goto('/');
      await expect($('#shelf-refresh')).toBeEnabled();
      await tap('.shelf-book[data-book-key="isbn:'+target.isbn+'"]:visible summary');
      await tap('[data-action=journal]:visible');
      await pinned(target);
      await save('shelf');
      await page.goto('/search');
      await $('#q').fill(variant.title);
      await tap('.book-options button');
      await expect($('#write-search-entry')).toBeVisible();
      await tap('#write-search-entry');
      await pinned(variant);
      await save('variant');
      const books = await backup();
      assert.equal(books.length,3);
      const byID = id=>books.find(b=>b.id===id);
      assert.deepEqual(byID('b3'),unrelated);
      assert.deepEqual(byID('b2').entries.map(e=>e.memo),[marker+' variant']);
      assert.equal(byID('b1').entries.length,5);
      assert.equal(byID('b1').start,original.start);
      assert.deepEqual(byID('b1').entries.filter(e=>e.id.startsWith('e') && e.id.length===2),
        [{ ...row,memo:marker+' edited' },...original.entries.slice(1)]);
      assert.ok(['shelf','detail'].every(s=>byID('b1').entries.some(e=>e.memo===marker+' '+s)));
      await page.goto('/search?'+new URLSearchParams({q:newEdition.title,author:newEdition.author,isbn:newEdition.isbn}));
      await expect($('#write-search-entry')).toBeVisible();
      await tap('.header-actions .journal-link');
      await pinned(newEdition);
      await save('separate');
      const result = await backup();
      assert.equal(result.length,4);
      assert.equal(result[0].edition,newEdition.isbn);
      assert.ok(result[0].review);
      assert.deepEqual(result.slice(1),books);
      await page.goto('/search?q=synthetic');
      await expect($('#detail-title')).toHaveText('synthetic');
      await expect($('#write-search-entry')).toBeHidden();
      await tap('.header-actions .journal-link');
      await tap('#quick');
      await expect($('#which')).toBeVisible();
      await expect($('#fixed-book')).toBeHidden();
      await tap('#cancel-edit');
      for (const request of [
        { search:target,token:'t0',time:Date.now()-300000 },
        { search:target,token:'t1',time:Date.now() },
        { owner:'different-owner',shelf:target,key:'isbn:'+target.isbn,token:'t0',time:Date.now() },
        { owner:null,shelf:variant,key:'isbn:'+variant.isbn,token:'t0',time:Date.now() }
      ]) {
        await page.evaluate(r=>sessionStorage.setItem('bookway:write',JSON.stringify(r)),request);
        await page.goto('/journal.html?check#write-t0');
        await expect($('#notice')).toContainText('선택한 책을 확인할 수 없어요');
        await expect($('#editor')).toBeHidden();
      }
      assert.deepEqual(await backup(),result);
      assert.deepEqual(errors,[]);
      await context.close();
      console.log(engine.name(),width,'journal context PASS');
    }
  } finally { await browser.close(); }
}
