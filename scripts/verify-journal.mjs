import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium,webkit,expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { validate,emptyJournal } from '../public/journal-model.js';

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
assert.ok(['127.0.0.1','localhost'].includes(new URL(baseURL).hostname));
await mkdir('test-results',{recursive:true});
const marker = 'SYNTHETIC_ONLY_42';
const quote = marker+' <img src=x onerror=alert(1)>\n두 번째 줄';
const book = { title:'합성 판본',author:'시험 저자',isbn:'9781234567897' };
const file = raw => ({ name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(raw) });
for (const engine of [chromium,webkit]) {
  const browser = await engine.launch();
  try {
    for (const width of [390,320,1280]) {
      const context = await browser.newContext({baseURL,isMobile:width<700,hasTouch:width<700,
        viewport:{width,height:width===320?568:844},colorScheme:width===320?'dark':'light'});
      let leaks = 0, calls = 0;
      const errors = [];
      await context.route('**/*',r => {
        const req = r.request(), url = new URL(req.url());
        if (req.url().includes(marker) || req.postData()?.includes(marker)) leaks++;
        if (url.origin !== baseURL) return r.abort();
        if (url.pathname.startsWith('/api/')) {
          calls++;
          return r.fulfill({ json:{libraryResults:[],searchedAt:new Date().toISOString()} });
        }
        return r.continue();
      });
      await context.addInitScript(({book,quote,deny}) => {
        if (!localStorage.getItem('seoul-library:shelf')) localStorage.setItem('seoul-library:shelf',JSON.stringify([book]));
        Object.defineProperty(navigator,'clipboard',{ value:{ async readText() {
          if (deny) throw new DOMException('Denied');
          return quote;
        }}});
      },{book,quote,deny:width===320});
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      page.on('pageerror',e => errors.push(e.message));
      const $ = s => page.locator(s);
      const press = s => width<700 ? $(s).tap() : $(s).click();
      async function audit(tag) {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth+1)),tag+' overflow');
        if (width !== 390) return;
        await page.screenshot({path:'test-results/journal-'+engine.name()+'-'+tag+'.png'});
        const {violations} = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
        assert.deepEqual(violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),[],tag);
      }
      await page.goto('/');
      await expect($('#shelf-refresh')).toBeEnabled();
      await press('.header-tools .journal-link');
      await expect($('#quick')).toBeEnabled();
      await audit('empty');
      const before = calls;
      await press('#quick');
      await press('#paste');
      if (width===320) {
        await expect($('#paste-help')).toContainText('길게');
        await $('#quote').fill(quote);
      }
      await expect($('#quote')).toHaveValue(quote);
      await $('#which').selectOption('0');
      await $('#memo').fill(marker+' 메모');
      await $('#location').fill('28');
      if (!await $('#state').isVisible()) await press('#progress summary');
      await $('#state').selectOption('reading');
      await $('#start').fill('2026-01-20');
      await audit('write');
      await press('#save');
      await expect($('#selected')).toHaveText(book.title);
      await expect($('#metadata')).toContainText('읽는 중');
      await expect($('blockquote')).toHaveText(quote);
      await expect($('article img')).toHaveCount(0);
      await audit('saved');
      await page.reload();
      await $('#query').fill('없는 문구');
      await expect($('.book-row')).toHaveCount(0);
      await $('#query').fill(marker);
      await press('[data-filter="reading"]');
      await press('.book-row');
      await $('#within').fill('두 번째');
      await expect($('article')).toHaveCount(1);
      await press('.entry-actions button:first-child');
      await $('#memo').fill(marker+' 수정');
      await press('#save');
      await expect($('.memo')).toContainText('수정');
      await press('#edit-book');
      await $('#state').selectOption('read');
      await $('#end').fill('2026-01-19');
      await press('#save');
      await expect($('#draft-error')).toContainText('시작일');
      await $('#end').fill('2026-01-23');
      await press('#save');
      await expect($('#metadata')).toContainText('2026-01-23 완독');
      await press('#add-note');
      await $('#memo').fill('메모 단독');
      await $('#kind').selectOption('position');
      await $('#location').fill('3장');
      await press('#save');
      await expect($('article')).toHaveCount(2);
      await press('#files');
      const download = page.waitForEvent('download');
      await press('#backup');
      const raw = await readFile(await (await download).path(),'utf8');
      const data = validate(JSON.parse(raw));
      assert.equal(data.books[0].entries.length,2);
      await $('#file').setInputFiles(file('{'));
      await expect($('#file-info')).toContainText('JSON');
      await $('#file').setInputFiles(file(raw));
      await expect($('#file-info')).toContainText('중복 1개');
      await expect($('#apply')).toBeDisabled();
      const extra = {...data.books[0],id:'book-2',title:marker,source:'notion',status:'unknown',
        review:true,start:'',end:'',entries:[{...data.books[0].entries[0],id:'test-1',date:'',source:'notion'}]};
      const input = JSON.stringify({...emptyJournal(),books:[extra]});
      await $('#file').setInputFiles(file(input));
      await expect($('#file-info')).toContainText('추가 1개');
      await audit('preview');
      await press('#close-files');
      await press('#back');
      await press('[data-filter=""]');
      await expect($('.book-row')).toHaveCount(1);
      await press('#files');
      await $('#file').setInputFiles(file(input));
      await press('#apply');
      await expect($('.book-row')).toHaveCount(2);
      await press('[data-filter="review"]');
      await expect($('.book-row')).toHaveCount(1);
      await press('.book-row');
      await expect($('#metadata')).toContainText('미지정');
      page.once('dialog', d => d.accept());
      await press('.entry-actions button:last-child');
      await expect($('article')).toHaveCount(0);
      await press('#files');
      await $('#file').setInputFiles(file(input));
      await expect($('#file-info')).toContainText('제외 1개');
      await press('#close-files');
      assert.equal(calls,before,'journal API activity');
      assert.ok(await page.evaluate(m=>!JSON.stringify(localStorage).includes(m) && !JSON.stringify(sessionStorage).includes(m),marker));
      await page.goto('/');
      await expect($('[data-category=archived] .shelf-book:visible')).toHaveCount(1);
      await expect($('#shelf-refresh')).toBeDisabled();
      await expect($('.shelf-book:visible')).toHaveCount(1);
      await press('.shelf-book:visible summary');
      await press('[data-action=journal]:visible');
      await expect($('#selected')).toHaveText(book.title);
      await expect($('article')).toHaveCount(2);
      await expect($('#fixed-title')).toHaveText(book.title);
      await expect($('#fixed-author')).toHaveText(book.author);
      await expect($('#choose')).toBeHidden();
      await expect($('#editor')).not.toContainText(book.isbn);
      await audit('fixed');
      await press('#cancel-edit');
      await press('#back');
      await press('[data-filter=""]');
      await press('#quick');
      await $('#which').selectOption('new');
      await $('#title').fill(marker+' manual');
      if (!await $('#state').isVisible()) await press('#progress summary');
      await $('#state').selectOption('reading');
      await press('#save');
      await expect($('#metadata')).toContainText('읽는 중');
      await expect($('article')).toHaveCount(0);
      page.once('dialog',d=>d.accept());
      await press('#remove-book');
      await expect($('#catalog')).toBeVisible();
      if (width === 390) {
        // Exercise the native picker and a full-size import without any real records.
        const large = { ...emptyJournal(),books:Array.from({length:125},(_,i)=>({
          ...extra,id:'large-'+i,title:marker+'-large-'+i,entries:Array.from({length:18},(_,j)=>({
            ...extra.entries[0],id:'row-'+i+'-'+j,quote:marker+' 문장 '.repeat(60)+i+'-'+j
          }))
        })) };
        await press('#files');
        await $('#file').setInputFiles(file(JSON.stringify(large)));
        await expect($('#file-info')).toContainText('2250건');
        await press('#apply');
        await expect($('.book-row')).toHaveCount(127);
        await press('#quick');
        await $('#narrow').fill('-large-124');
        await expect($('#which optgroup option')).toHaveCount(1);
        await $('#which').selectOption({index:2});
        await $('#memo').fill('선택 검증');
        await press('#save');
        await expect($('#selected')).toHaveText(marker+'-large-124');
        await expect($('article')).toHaveCount(19);
        // A stale tab must not overwrite the first tab.
        const stale = await context.newPage();
        await stale.goto('/journal.html');
        await stale.locator('#quick').click();
        await stale.locator('#which').selectOption('0');
        await stale.locator('#memo').fill('다른 탭');
        await press('#add-note');
        await $('#memo').fill('먼저 저장');
        await press('#save');
        await expect($('article')).toHaveCount(20);
        await stale.locator('#save').click();
        await expect(stale.locator('#draft-error')).toContainText('다른 탭');
        await stale.close();
        await page.reload();
        await $('#query').fill('먼저 저장');
        await expect($('.book-row')).toHaveCount(1);
      }
      assert.equal(leaks,0);
      assert.deepEqual(errors,[]);
      await context.close();
      const clean = await browser.newContext({baseURL});
      const restore = await clean.newPage();
      await restore.goto('/journal.html');
      await restore.locator('#files').click();
      await restore.locator('#file').setInputFiles(file(raw));
      await restore.locator('#apply').click();
      await restore.locator('.book-row').click();
      await expect(restore.locator('article')).toHaveCount(2);
      await expect(restore.locator('blockquote')).toHaveText(quote);
      await clean.close();
      console.log(engine.name(),width,'journal PASS');
    }
  } finally { await browser.close(); }
}
