// Isolated shelf using the app's bundled catalogue jackets. Scores, note and
// provider replies are synthetic. Set PHASE=before to measure the old layout.
import { chromium, webkit, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const baseURL=process.env.BASE_URL||'http://127.0.0.1:3199';
const run=process.env.PHASE||'after';
const books=[
 {title:'사회를 사고하는 법',author:'오사와 마사치',isbn:'9791193482193'},
 {title:'인체 수리 매뉴얼',author:'메리 로치',isbn:'9791167743374'},
 {title:'늙음의 레슨',author:'우치다 다쓰루',isbn:'9791167701657'},
 {title:'경계로 지은 집',author:'김인정',isbn:'9791172135119'},
 {title:'오직 행동만이 삶을 바꾼다',author:'개리 비숍',isbn:'9788925567631'}
];
const sources=['kyobo','yes24','aladin','sarak','watcha','goodreads','amazon','librarything'];
const scores=[9.7,9.3,8.8,8.7,4.1,4,4.2,3.5];
const counts=[{rating_count:41},{text_review_count:41,short_review_count:5},{text_review_count:36,short_review_count:1},{rating_count:92},{rating_count:317},{rating_count:3951},{rating_count:78570},{text_review_count:19}];
const ratings=Object.fromEntries(books.map(({isbn,title},n)=>[isbn,{title,version:2,time:Date.now(),data:{ratings:sources.map((platform,i)=>({
  isbn,platform,rating:scores[i]-n/10,rating_scale:i<4?10:5,comparison_scope:i===6?'original_product':i>=5?'work':'edition',...counts[i]
}))}}]));
const note='독서 모임에서 사회를 바라보는 관점에 관해 이야기하기';
const dir='test-results/dense-'+run;
await mkdir(dir,{recursive:true});
for (const engine of [webkit,chromium]) {
 if (process.env.ENGINE && engine.name()!==process.env.ENGINE) continue;
 const browser=await engine.launch({...engine===chromium&&{executablePath:process.env.CHROMIUM_PATH}});
 try {for(const width of [390,402,320,1440]){
 if(engine===webkit&&width>760)continue;
 const height=width===320?640:width===390?844:width===402?874:960;
 const context=await browser.newContext({baseURL,locale:'ko-KR',viewport:{width,height},hasTouch:width<760,isMobile:width<760,colorScheme:width===320?'dark':'light',reducedMotion:'reduce'});
 let availability=0,ratingRequests=0;const errors=[];
 await context.addInitScript(({books,ratings,note})=>{
  if(localStorage.getItem('seoul-library:shelf'))return;
  const rows=books.map((book,order)=>({book,key:'isbn:'+book.isbn,order,member:0,edit:0}));
  localStorage.setItem('seoul-library:shelf',JSON.stringify(books));
  localStorage.setItem('seoul-library:shelf-replica:v1:local',JSON.stringify({books:rows,filters:{},reasons:[{key:rows[0].key,member:0,rev:1,generation:0,text:note}]}));
  localStorage.setItem('seoul-library:ratings:v1',JSON.stringify(ratings));
 },{books,ratings,note});
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin!==baseURL)return r.abort();
  if(u.pathname==='/api/ratings')ratingRequests++;
  if(u.pathname==='/api/search'){
   availability++;
   const book=books.find(b=>b.title===u.searchParams.get('q'));
   const libraryResults=[{providerId:'millie',providerName:'밀리의서재',isExternalProvider:true,ok:true,searchable:true,books:[{...book,decision:{state:'borrow_now'},detailURL:'https://example.org/book'}]}];
   if(book===books[0])libraryResults.push({providerId:'offline',providerName:'미응답',ok:false,searchable:false,books:[],failureKind:'timeout'});
   return r.fulfill({json:{searchedAt:new Date().toISOString(),libraryResults}});
  }
  if(u.pathname.startsWith('/api/'))return r.fulfill({json:{}});
  return r.continue();
 });
 const p=await context.newPage(), $=s=>p.locator(s);
 p.on('pageerror',e=>errors.push(e.name));p.setDefaultTimeout(18000);
 const rows=$('.shelf-now .shelf-book'), first=rows.first();
 await p.goto('/',{waitUntil:'domcontentloaded'});
 await expect(rows).toHaveCount(5,{timeout:18000});await expect($('#shelf-refresh')).toBeEnabled();
 await expect(first.locator('.book-reason')).toHaveText(note);
 await expect(first.locator('.shelf-rating-row')).toHaveCount(8);
 await p.evaluate(()=>document.fonts.ready);await p.waitForTimeout(330);
 const photo=async key=>p.screenshot({path:dir+'/'+engine.name()+'-'+width+'-'+key+'.png',animations:'disabled'});
 const measure=async key=>{
  const values=await rows.evaluateAll(els=>{
   const nav=document.querySelector('.reading-groups');
   const bottom=getComputedStyle(nav).position==='fixed'?nav.getBoundingClientRect().top:innerHeight;
   const top=Math.max(0,document.querySelector('.shelf-results-heading').getBoundingClientRect().bottom);
   const box=el=>el.getBoundingClientRect(),positions=els.map(box);
   const scores=els.map(e=>box(e.querySelector('.shelf-rating-row')).top);
   const round=Math.round;
   return {full:positions.filter(r=>r.top>=top-1&&r.bottom<=bottom+1).length,height:round(positions[0].height),first:round(positions[0].top),secondRating:round(scores[1]),thirdEnd:round(positions[2].bottom),bottom:round(bottom),lines:new Set(Array.from(els[0].querySelectorAll('.shelf-rating-row'),el=>round(box(el).top))).size,overflow:document.documentElement.scrollWidth>innerWidth||els.some(e=>e.scrollWidth>e.clientWidth+1)};
  });
  console.log(engine.name(),width,key,JSON.stringify(values));
  await photo(key);
  return values;
 };
 await p.evaluate(()=>window.scrollTo(0,0));
 const home=await measure('home');
 await $('.shelf-results-heading').evaluate(el=>window.scrollTo(0,el.getBoundingClientRect().top+scrollY));await p.waitForTimeout(90);
 const list=await measure('list');
 if(run!=='before'){
  assert.ok(!home.overflow&&!list.overflow);
  if(width===390||width===402)assert.ok(home.full>=4 && list.full>=4 && home.lines===2);
  if(width===320)assert.ok(home.full>=2 && list.full>=2 && home.lines===2);
  await expect(first.locator('.shelf-rating-row')).toHaveText(['9.7(41)','9.3글 46','8.8글 37','8.7(92)','8.2(317)','8(3,951)','8.4(78,570)','7글 19']);
  const initial=availability;
  await $('#toggle-all-ratings').click();await expect($('.shelf-rating-list:visible')).toHaveCount(0);
  await expect(first.locator('.book-reason')).toBeVisible();await photo('closed');
  await $('#toggle-all-ratings').click();await expect($('.shelf-rating-list:visible')).toHaveCount(5);
  await first.locator('[data-action=toggle-ratings]').click();
  await expect(first.locator('.shelf-rating-list')).toBeHidden();
  await expect(rows.nth(1).locator('.shelf-rating-list')).toBeVisible();
  await first.locator('[data-action=toggle-ratings]').click();
  await expect(first.locator('.book-access')).toContainText('일부 미확인');
  await expect(first.locator('.shelf-primary-action')).toHaveAttribute('href','https://example.org/book');
  await expect(first.locator('.score-link')).toHaveAttribute('aria-label',/Goodreads.*작품 전체.*원점수 4 \/ 5/);
  await expect(first.locator('.score-link')).toHaveAttribute('href',/isbn=9791193482193.*#reader-ratings/);
  const check=async()=>{const {violations}=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
   assert.deepEqual(violations.map(v=>[v.id,v.nodes.slice(0,3).map(n=>n.target)]),[]);};
  if(width===390)await check();
  await first.locator('summary').click();
  await expect(first.locator('[data-action=retry]')).toBeVisible();
  await expect(first.locator('time')).toBeVisible();
  await expect(first.locator('[data-action=status-paused]')).toBeVisible();
  await photo('actions');
  if(width===390)await check();
  await first.locator('[data-action=edit-reason]').click();
  await expect($('#reason-input')).toHaveValue(note);
  await $('#reason-cancel').click();
  await first.locator('summary').click();
  assert.equal(availability,initial);
  await first.locator('[data-action=retry]').click();
  await expect.poll(()=>availability).toBe(initial+1);
  await expect($('#shelf-refresh')).toBeEnabled();
  await expect(first.locator('.book-reason')).toHaveText(note);
  await expect(first.locator('.shelf-rating-row')).toHaveCount(8);
  console.log(engine.name(),width,'PASS. Rating requests 0, extra searches 0, explicit retries 1.');
 }
 assert.deepEqual([ratingRequests,errors],[0,[]]);
 await context.close();
 }}finally{await browser.close()}
}
