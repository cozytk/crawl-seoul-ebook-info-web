import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, webkit, devices, expect } from '@playwright/test';

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3199';
const mode = process.argv[2] || 'new';
const legacyDir = process.env.SYNC_TEST_DIR;
const proxyURL = process.env.BROWSER_PROXY && new URL(process.env.BROWSER_PROXY);
const proxy = proxyURL && {server:proxyURL.origin, username:decodeURIComponent(proxyURL.username), password:decodeURIComponent(proxyURL.password)};
const names = { mac:'맥 테스트 서재', phone:'아이폰 테스트 서재', shared:'같이 담은 테스트 책', added:'연결 후 담은 책', offline:'오프라인에서 담은 책' };
const browsers = [];
const errors = [];

async function device(engine, profile, id) {
  const browser = await engine.launch({ ...(engine === chromium && {executablePath:process.env.CHROMIUM_PATH}), proxy });
  browsers.push(browser);
  const context = await browser.newContext({ ...devices[profile], baseURL, ignoreHTTPSErrors:Boolean(process.env.BROWSER_PROXY_TEST_CA),
    ...(engine === chromium && {userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'}),
    ...(['upgrade','reopen'].includes(mode) && {storageState:JSON.parse(await readFile(legacyDir+'/'+id+'.json','utf8'))}) });
  // Only fresh synthetic profiles are used. Library lookup and background watch
  // creation are outside this test. The sync API and app assets are served live.
  await context.addInitScript(() => {
    if (localStorage.getItem('seoul-library:shelf') === null) localStorage.setItem('seoul-library:shelf','[]');
  });
  await context.route('**/api/watches**', route => route.fulfill({json:{}}));
  await context.route('**/api/search?*', route => route.fulfill({json:{searchedAt:new Date().toISOString(),libraryResults:[]}}));
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => {
    if (new URL(request.url()).pathname === '/api/history-sync') console.log(id, 'sync transport', request.failure()?.errorText);
  });
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/api/history-sync' && response.status() >= 400)
      console.log(id, 'sync HTTP', response.status());
  });
  await page.goto('/');
  return page;
}
async function add(page, books) {
  const panel = page.locator('#shelf-bulk');
  if (!await panel.evaluate(el => el.open)) await panel.locator('summary').click();
  await page.locator('#shelf-titles').fill(books.join('\n'));
  await page.locator('#shelf-bulk-form button').click();
}
const awardUrl = 'https://www.aladin.co.kr/humanities-award/2026.aspx';
const macList = '맥 추천 목록';
const phoneList = '아이폰 추천 목록';
const revisedList = '수정한 추천 목록';
const listURL = title => 'https://example.org/books/' + encodeURIComponent(title);

async function archive(page) {
  if (!await page.locator('#list-archive').isVisible()) await page.locator('#archive-open').click();
  return page.locator('#archive-list');
}
async function saveLink(page, title, previous) {
  const list = await archive(page);
  if (previous) await list.locator('li').filter({has:page.getByRole('link',{name:previous+' (새 창)',exact:true})}).getByRole('button',{name:'수정'}).click();
  else await page.locator('#archive-add').click();
  await page.locator('#archive-title').fill(title);
  await page.locator('#archive-url').fill(listURL(title));
  await page.locator('#archive-save').click();
  await expect(list.getByRole('link',{name:title+' (새 창)',exact:true})).toHaveAttribute('href',listURL(title));
  await page.locator('#archive-close').click();
}
async function removeLink(page, href) {
  const list = await archive(page);
  const item = list.locator('li').filter({has:page.locator('a[href="'+href+'"]')});
  await item.getByRole('button',{name:'수정'}).click();
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#archive-delete').click();
  await expect(item).toHaveCount(0);
  await page.locator('#archive-close').click();
}
async function checkLinks(page, titles, award) {
  const list = await archive(page);
  await expect(list.locator('a')).toHaveCount(titles.length + Number(award));
  await expect(list.locator('a[href="'+awardUrl+'"]')).toHaveCount(Number(award));
  for (const title of titles) await expect(list.getByRole('link',{name:title+' (새 창)',exact:true})).toHaveAttribute('href',listURL(title));
  await page.locator('#archive-close').click();
}
async function dialog(page) {
  if (!await page.locator('#history-dialog').isVisible()) {
    if (await page.locator('#open-history').count()) await page.locator('#open-history').click();
    else await page.locator('.header-actions a[href="/search#history"]').click();
  }
  const settings = page.locator('#history-settings');
  if (!await settings.evaluate(el=>el.open)) await settings.locator('summary').click();
}
async function close(page) {
  if (await page.locator('#history-dialog').isVisible()) await page.locator('#close-history').click();
}
async function create(page) {
  await dialog(page);
  await page.locator('#history-create').click();
  await expect(page.locator('#history-connected')).toBeVisible({timeout:30000});
  const code = await page.locator('#history-secret').inputValue();
  assert.ok(/^sls1-[A-Za-z0-9_-]{32}$/.test(code), 'fresh test code was generated');
  return code;
}
async function join(page, code) {
  await dialog(page);
  await page.locator('#history-code').fill(code);
  await page.locator('#history-connect button').click();
  await expect(page.locator('#history-connected')).toBeVisible({timeout:30000});
}
async function sync(page) {
  await dialog(page);
  await page.locator('#history-refresh').click();
  await expect(page.locator('#history-status')).toContainText('동기화했어요',{timeout:30000});
  await close(page);
}
const visible = page=>page.locator('.shelf-book:visible').evaluateAll(rows=>rows.map(r=>[r.dataset.title,r.querySelector('summary').textContent]).sort());
const expected = (...entries)=>entries.map(v=>Array.isArray(v)?v:[v,'읽을 예정']).sort();
async function see(page, entries) {
  await expect.poll(()=>visible(page),{timeout:20000}).toEqual(entries);
}
const noteFor = (page, name) => page.locator('.shelf-book[data-title="'+name+'"]:visible [data-action=reason]').first();
async function reason(page, name, text) {
  if (!await noteFor(page,name).isVisible()) await page.locator('.shelf-book[data-title="'+name+'"]:visible summary').first().click();
  await noteFor(page,name).click();
  if (text) {
    await page.locator('#reason-input').fill(text);
    await page.locator('#reason-save').click();
    await expect(noteFor(page,name)).toHaveText(text);
  } else {
    await page.locator('#reason-delete').click();
    await page.locator('#reason-erase').click();
    await expect(noteFor(page,name)).toHaveText('담은 이유 적기');
  }
}
async function action(page, title, operation) {
  const row = page.locator('.shelf-book:visible').filter({has:page.getByText(title,{exact:true})}).first();
  await row.locator('summary').click();
  await row.locator('[data-action="'+operation+'"]').click();
}

try {
  const mac = await device(chromium,'Desktop Chrome','mac');
  const phone = await device(webkit,'iPhone 13','phone');
  let code;
  if (!['upgrade','reopen'].includes(mode)) {
    await add(mac,[names.mac,names.shared]);
    await add(phone,[names.phone,names.shared]);
    if (mode === 'new') {
      await checkLinks(phone,[],true);
      await saveLink(mac,macList);
      await saveLink(phone,phoneList);
      await reason(mac,names.shared,'다시 읽고 싶은 책');
      await reason(phone,names.phone,'발표 준비');
    }
    code = await create(mac);
    await join(phone,code);
    if (mode === 'baseline') {
      await mac.goto('/'); await phone.goto('/');
      await see(mac,expected(names.mac,names.shared));
      await see(phone,expected(names.phone,names.shared));
      if (legacyDir) {
        await mkdir(legacyDir,{recursive:true,mode:0o700});
        for (const [p,id] of [[mac,'mac'],[phone,'phone']])
          await writeFile(legacyDir+'/'+id+'.json',JSON.stringify(await p.context().storageState()),{mode:0o600});
      }
      console.log('Reproduced: the same existing code leaves two different shelf lists.');
    }
  }
  if (mode === 'reopen') {
    // Reopen the pre-deployment profiles after the completed upgrade scenario.
    // Their two old local lists must adopt all subsequent edits and deletions.
    const final = expected([names.mac,'읽음'], names.shared, names.added, names.offline);
    await Promise.all([mac,phone].map(p=>expect.poll(()=>visible(p),{timeout:90000}).toEqual(final)));
    assert.deepEqual(errors,[]);
    console.log('Both pre-deployment profiles recovered the four current books automatically without reviving the deleted book.');
  } else if (mode !== 'baseline') {
    if (mode !== 'upgrade') { await sync(phone); await sync(mac); }
    const union = expected(names.mac,names.phone,names.shared);
    await Promise.all([mac,phone].map(p=>expect.poll(()=>visible(p),{timeout:90000}).toEqual(union)));
    console.log('Both UIs show the initial union exactly once.');
    await add(mac,[names.added]);
    await sync(mac); await sync(phone);
    await see(phone,expected(names.mac,names.phone,names.shared,names.added));
    await mac.locator('#select-all').click();
    if (mode === 'new') {
      await checkLinks(phone,[macList,phoneList],true);
      await expect(noteFor(phone,names.shared)).toHaveText('다시 읽고 싶은 책');
      await expect(noteFor(mac,names.phone)).toHaveText('발표 준비');
      await action(mac,names.mac,'status-paused');
      await sync(mac); await sync(phone);
      const held = phone.locator('[data-category=paused] .shelf-book:visible');
      await expect(held).toContainText(names.mac);
      await phone.reload();
      await expect(held).toContainText('보류');
      await phone.locator('#reading-trigger').click();
      await expect(phone.locator('#reading-filter [value=paused]')).toBeChecked();
      await phone.locator('#reading-dialog form button').click();
      await saveLink(phone,revisedList,phoneList);
      await sync(phone); await sync(mac);
      await checkLinks(mac,[macList,revisedList],true);
    }
    await action(mac,names.mac,'status-read');
    await sync(mac); await sync(phone);
    await see(phone,expected([names.mac,'읽음'], names.phone,names.shared,names.added));
    // Hold only this device's sync transport offline while editing from both sides.
    await phone.route('**/api/history-sync',r=>r.abort());
    await add(phone,[names.offline]);
    if (mode === 'new') {
      await reason(phone,names.mac,'오프라인에서 수정');
      await reason(phone,names.shared,'');
      await reason(phone,names.offline,'오늘 읽기');
    }
    await action(mac,names.phone,'remove');
    if (mode === 'new') {
      await action(mac,names.mac,'status-reading');
      await action(mac,names.mac,'status-read');
      await removeLink(mac,listURL(revisedList));
      await removeLink(mac,awardUrl);
    }
    await sync(mac);
    await phone.reload();
    await see(phone,expected([names.mac,'읽음'],names.phone,names.shared,names.added,names.offline));
    await phone.unroute('**/api/history-sync');
    await sync(phone); await sync(mac);
    const final = expected([names.mac,'읽음'], names.shared, names.added, names.offline);
    await see(mac,final); await see(phone,final);
    await Promise.all([mac.reload(),phone.reload()]);
    await see(mac,final); await see(phone,final);
    if (mode === 'new') {
      await checkLinks(mac,[macList],false);
      await checkLinks(phone,[macList],false);
      for (const device of [mac,phone]) {
        await expect(noteFor(device,names.mac)).toHaveText('오프라인에서 수정');
        await expect(noteFor(device,names.offline)).toHaveText('오늘 읽기');
        await expect(noteFor(device,names.shared)).toHaveText('담은 이유 적기');
      }
      console.log('Notes survived initial link, concurrent reading changes, offline addition, deletion and replay.');
      // A temporary failure of the first manual request must recover within
      // the same click. All following requests use the actual sync server.
      await dialog(mac);
      await mac.waitForLoadState('networkidle');
      let failedOnce = false;
      await mac.route('**/api/history-sync', route => {
        failedOnce = true;
        return route.fulfill({status:503,json:{}});
      }, {times:1});
      await sync(mac);
      assert.ok(failedOnce);
      // Move this profile to another self-created group, then return to the first.
      await dialog(phone); await phone.locator('#history-disconnect').click();
      await create(phone); await close(phone);
      await see(phone, []);
      await checkLinks(phone,[],true);
      await add(phone,['분리된 테스트 책장']);
      await expect(phone.locator('.book-reason')).toHaveCount(0);
      await sync(phone); await sync(mac); await see(mac,final);
      await dialog(phone); await phone.locator('#history-disconnect').click();
      await join(phone,code); await close(phone);
      await see(phone,final);
      await checkLinks(phone,[macList],false);
      await expect(noteFor(phone,names.mac)).toHaveText('오프라인에서 수정');
      await expect(noteFor(phone,names.shared)).toHaveText('담은 이유 적기');
      console.log('Archive edits, tombstones, code isolation and the paused shelf survived reconnect and reload.');
    }
    assert.deepEqual(errors,[]);
    console.log(mode, 'Mac Chromium and iPhone WebKit converged: 4 identical books, reading status and filters, after offline edit, deletion and reload.');
  }
} finally { for (const browser of browsers) await browser.close(); }
