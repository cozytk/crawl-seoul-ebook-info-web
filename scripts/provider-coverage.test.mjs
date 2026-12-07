import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogueDataError, providerFailureKind } from '../lib/provider-retry.js';
import { sourceIssues, sourceStatusLabel } from '../public/search-model.js';

process.env.VERCEL = '1';
const { searchProvider, externalProviders, libraryProviders } = await import('../server.js');
const millie = externalProviders.find(p => p.id === 'millie');

test('Millie reads a complete 198-item result in two distinct public pages', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const size = Number(url.searchParams.get('limitCount'));
    const page = Number(url.searchParams.get('startPage'));
    requests.push([page, size]);
    const offset = (page - 1) * size;
    const list = Array.from({length: Math.min(size, 198 - offset)}, (_, index) => ({
      book_id: String(offset + index + 1), content_name: '도서 ' + (offset + index + 1)
    }));
    return Response.json({RESP_DATA: {total: 198, list}});
  });
  const result = await searchProvider(millie, '도서');
  assert.deepEqual(requests, [[1,100],[2,100]]);
  assert.equal(result.totalResults,198);
  assert.equal(result.checkedResults,198);
  assert.equal(new Set(result.books.map(b => b.detailURL)).size,198);
  assert.equal(result.partialResults,false);
});

test('a configured page cap reports partial coverage without disclosing the query in logs', async t => {
  const log = t.mock.method(console, 'info', () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    const size = Number(url.searchParams.get('limitCount'));
    const page = Number(url.searchParams.get('startPage'));
    const list = Array.from({length:size}, (_, index) => ({book_id: page + '-' + index, content_name: '책 ' + index}));
    return Response.json({RESP_DATA:{total:501,list}});
  });
  const query = '테스트용 검색어';
  const result = await searchProvider(millie,query);
  assert.equal(result.ok,true);
  assert.equal(result.partialReason,'page_limit');
  assert.equal(result.checkedResults,200);
  assert.equal(result.totalResults,501);
  assert.equal(sourceStatusLabel(result),'일부 확인 · 페이지 한도');
  assert.equal(log.mock.callCount(),1);
  const logged = log.mock.calls[0].arguments;
  assert.equal(logged[1].kind,'page_limit');
  assert.ok(!JSON.stringify(logged).includes(query));
});

test('a slow Dongjak or Gwanak page can finish past eight seconds without restarting', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const reads = [];
  t.mock.method(globalThis, 'fetch', (url, {signal}) => new Promise(resolve => {
    reads.push({signal, resolve, url:String(url)});
  }));
  const providers = libraryProviders.filter(p => ['dongjak-owned','gwanak-owned'].includes(p.id));
  const pending = Promise.all(providers.map(p => searchProvider(p,'회귀검사')));
  assert.equal(reads.length,2);
  t.mock.timers.tick(8500);
  for (const read of reads) {
    assert.equal(read.signal.aborted,false);
    const html = read.url.includes('dongjak') ? '<script>var data={totalCount:"0"}</script>' : '<div class="total">전체 0건</div>';
    read.resolve(new Response(html));
  }
  for (const result of await pending) {
    assert.equal(result.ok,true);
    assert.equal(result.totalResults,0);
    assert.equal(sourceStatusLabel(result),'결과 없음');
  }
});

test('timeouts, network errors, catalogue notices, and malformed responses have separate categories', () => {
  const network = new TypeError('fetch failed', {cause: Object.assign(new Error(), {code:'ECONNRESET'})});
  assert.equal(providerFailureKind(network),'network');
  assert.equal(providerFailureKind(new DOMException('deadline','TimeoutError')),'timeout');
  assert.equal(providerFailureKind(Object.assign(new Error(), {code:'EUNPYEONG_CATALOGUE_NOTICE'})),'catalogue_notice');
  assert.equal(providerFailureKind(catalogueDataError('shape')),'invalid_response');
  assert.equal(sourceStatusLabel({ok:false,failureKind:'timeout'}),'응답 시간 초과');
  assert.equal(sourceStatusLabel({ok:false,failureKind:'http',statusCode:503}),'응답 오류 (HTTP 503)');
});

test('a recent verified snapshot remains usable while its failed refresh counts as incomplete', () => {
  const result = {ok:true, searchable:true, books:[], cacheHit:true, refreshFailed:true};
  assert.equal(sourceStatusLabel(result),'갱신 실패 · 이전 결과');
  assert.deepEqual(sourceIssues([result]),[result]);
  assert.deepEqual(sourceIssues([{...result,refreshFailed:false}]),[]);
});
