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
    await action(mac,names.mac,'status-read');
    await sync(mac); await sync(phone);
    await see(phone,expected([names.mac,'읽음'], names.phone,names.shared,names.added));
    // Hold only this device's sync transport offline while editing from both sides.
    await phone.route('**/api/history-sync',r=>r.abort());
    await add(phone,[names.offline]);
    await action(mac,names.phone,'remove');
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
      await add(phone,['분리된 테스트 책장']);
      await sync(phone); await sync(mac); await see(mac,final);
      await dialog(phone); await phone.locator('#history-disconnect').click();
      await join(phone,code); await close(phone);
      await see(phone,final);
    }
    assert.deepEqual(errors,[]);
    console.log(mode, 'Mac Chromium and iPhone WebKit converged: 4 identical books, reading status and filters, after offline edit, deletion and reload.');
  }
} finally { for (const browser of browsers) await browser.close(); }
