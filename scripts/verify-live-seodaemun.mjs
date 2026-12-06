import { chromium, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
mkdirSync('test-results', { recursive: true });
const u = process.env.BROWSER_PROXY && new URL(process.env.BROWSER_PROXY);
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,proxy:u && {server:u.origin,username:decodeURIComponent(u.username),password:decodeURIComponent(u.password)}});
try {
 const page=await browser.newPage({baseURL:process.env.BASE_URL || 'http://localhost:3199',ignoreHTTPSErrors:process.env.BROWSER_PROXY_TEST_CA === '1',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 page.setDefaultTimeout(20000);
 await page.addInitScript(()=>{localStorage.setItem('seoul-library:shelf','[]')});
 await page.goto('/search');
 for(const [query,label] of [['공포','success'],['우주물개마카롱비단별사탕','zero']]){
   await page.locator('#q').fill(query);
   await page.locator('.book-picker-fallback').tap();
   await page.waitForFunction(()=>document.querySelector('#refresh-search')?.disabled===false && document.querySelector('#search-results')?.hidden===false,null,{timeout:80000});
   await page.locator('#coverage-status').tap();
   const source=page.locator('.source-row').filter({hasText:'서대문구립도서관'});
   await expect(source).toContainText(label==='success'?/[1-9]\d*개 이용 정보/:'결과 없음');
   await expect(source.locator('a').filter({hasText:'정회원 로그인'})).toHaveAttribute('href',/lib\.sdm\.or\.kr/);
   await expect(source).toContainText('소장형은 14일');
   await source.scrollIntoViewIfNeeded();
   console.log(label,await page.locator('#progress-label').textContent(),await source.locator('.source-state').textContent());
   await page.screenshot({path:'test-results/live-seodaemun-'+label+'.png'});
   await page.locator('#close-sources').tap();
   if(label==='success'){
     await page.locator('#provider-filter').selectOption('seodaemun');
     const listing=page.locator('.availability-row .book-link').first();
     await expect(listing).toHaveAttribute('href',/ebook\.sdm\.or\.kr/);
     const title = '0.6의 공포, 사라지는 한국';
     const book = page.locator('.book-card').filter({hasText:title}).first();
     const opened = page.waitForEvent('popup');
     await book.locator('.book-link').first().tap();
     const official = await opened;
     await expect(official.locator('body')).toContainText('0.6의 공포', {timeout:20000});
     console.log('official detail', new URL(official.url()).hostname, title);
     await official.close();
     await page.setViewportSize({width:320,height:568});
     await listing.scrollIntoViewIfNeeded();
     await page.screenshot({path:'test-results/live-seodaemun-320.png'});
     await page.setViewportSize({width:1440,height:900});
     await page.locator('#results-title').scrollIntoViewIfNeeded();
     await page.screenshot({path:'test-results/live-seodaemun-desktop.png'});
     await page.setViewportSize({width:390,height:844});
   }
   if(label==='zero' && !(await page.locator('#search-warning').isVisible())) await expect(page.locator('#book-results')).toContainText('이 검색어로 찾은 책이 없어요');
   await page.locator('.header-actions a[href="/search"]').tap();
 }
} finally {await browser.close()}
