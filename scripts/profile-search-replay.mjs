import http from 'node:http';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from '@playwright/test';

const [fixture, revision] = process.argv.slice(2);
if (!fixture) throw Error('Usage: node scripts/profile-search-replay.mjs <captured .sse> [git revision]');
const frames=fs.readFileSync(fixture,'utf8').split('\n\n').filter(frame=>frame.startsWith('event:'));
const events=frames.map(frame=>({type:frame.split('\n')[0].slice(7),data:JSON.parse(frame.split('\ndata: ')[1])}));
const providers=events.filter(event=>event.type==='provider').map(event=>event.data);
if (events[0].data.query !== '데미안') throw Error('Use the Demian ISBN 9788937460449 capture.');
const finish=events.find(event=>event.type==='done').data;
const start=events[0].data;
const bytes=data=>Buffer.byteLength(JSON.stringify(data));
const directory=providers.map(p=>({id:p.providerId,name:p.providerName,physicalProvider:p.isPhysicalProvider,externalProvider:p.isExternalProvider,searchURL:p.searchURL}));
const config={libraryProviders:directory.filter(p=>!p.physicalProvider&&!p.externalProvider),physicalProviders:directory.filter(p=>p.physicalProvider),externalProviders:directory.filter(p=>p.externalProvider)};
const assets=new Map();
function asset(file){
 if(!assets.has(file)){
   let source=revision?execFileSync('git',['show',revision+':public/'+file],{encoding:'utf8'}):fs.readFileSync('public/'+file,'utf8');
   if(file==='app.js')source=source.replace('function render() {',
     'function render() { const t=performance.now(); try {return paintSearch()} finally {window.renderMs=(window.renderMs||0)+performance.now()-t;window.renders=(window.renders||0)+1;} }\nfunction paintSearch() {');
   assets.set(file,source);
 }
 return assets.get(file);
}
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
 if(url.pathname==='/api/config/providers')return json(config);
 if(url.pathname==='/api/ratings')return json({ratings:[],statuses:{}});
 if(url.pathname==='/api/search')return json({...finish,libraryResults:providers.filter(p=>url.searchParams.get('providers')?.split(',').includes(p.providerId)).map(p=>({...p,catalogueNotice:false}))});
 if(url.pathname==='/api/search/stream'){
   res.setHeader('Content-Type','text/event-stream');
   for(const event of events){
     if(url.searchParams.has('compact') && event.type==='flow')continue;
     const data=url.searchParams.has('compact')&&event.type==='done'?{searchedAt:finish.searchedAt,totalProviders:providers.length}:event.data;
     res.write('event: '+event.type+'\ndata: '+JSON.stringify(data)+'\n\n');
     await new Promise(resolve=>setTimeout(resolve,8));
   }
   res.end(); return;
 }
 const file=url.pathname==='/search'?'search-page.html':path.basename(url.pathname);
 if(!/^[\w.-]+\.(js|css|html)$/.test(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');
 try{res.end(asset(file));}catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try{
 const origin='http://127.0.0.1:'+server.address().port;
 for(let run=0;run<3;run++){
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true});
   await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
   await page.goto(origin+'/search?'+new URLSearchParams({q:start.query,author:'헤르만 헤세',isbn:'9788937460449'}),{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>document.querySelector('#book-results')?.getAttribute('aria-busy')==='false' && document.querySelector('#book-results .book-card'));
   console.log(JSON.stringify({revision:revision||'working',rows:providers.reduce((n,p)=>n+p.books.length,0),jsonBytes:bytes(providers),
     ...await page.evaluate(()=>({renderMs:window.renderMs,renders:window.renders,results:document.querySelector('#result-meta').textContent}))}));
   await page.close();
 }
}finally{await browser.close();server.close();}
