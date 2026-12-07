import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { eunpyeongRetryIds, recoverEunpyeongSearch } from "../public/search-cache.js";
import { withEunpyeongCache } from "../lib/eunpyeong-cache.js";

process.env.VERCEL = "1";
const { searchProvider, physicalProviders, libraryProviders } = await import("../server.js");
const provider = physicalProviders.find((item) => item.id === "eunpyeong-public");
const ebook = libraryProviders.find((item) => item.id === "eunpyeong-ebook");
const copies = readFileSync(new URL("./fixtures/eunpyeong-copies.html", import.meta.url), "utf8");
const empty = readFileSync(new URL("./fixtures/eunpyeong-empty.html", import.meta.url), "utf8");
const errorPage = '<meta http-equiv="refresh" content="0;url=https://www.eplib.or.kr/error/error.asp">';

test("Eunpyeong recovers from an HTTP 200 error page using the canonical search route", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    requests.push({ url: new URL(input), options });
    return new Response(requests.length === 1 ? errorPage : copies);
  });
  const result = await searchProvider(provider, "쇳돌");
  assert.equal(result.ok, true);
  assert.equal(result.partialResults, false);
  assert.equal(result.checkedResults, 3);
  assert.equal(requests.length, 2);
  for (const { url, options } of requests) {
    assert.equal(url.pathname, "/intro/menu/10003/program/30006/alpasq/searchResultList.do");
    assert.equal(url.searchParams.get("searchKeyword"), "쇳돌");
    assert.equal(url.searchParams.get("currentPageNo"), "1");
    assert.equal(options.headers.Accept, "text/html");
    assert.equal(new URL(options.headers.Referer).pathname, "/intro/menu/10003/program/30006/alpasq/searchSimple.do");
  }
  assert.equal(result.books.length, 3);
  assert.equal(result.books.find((book) => book.localLibraryName === "구산동도서관마을").decision.state, "borrow_now");
  assert.equal(result.books.find((book) => book.localLibraryName === "은평뉴타운도서관").decision.state, "reserve");
});

test("Eunpyeong reports persistent error pages as failure, not an empty catalogue", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(errorPage));
  const result = await searchProvider(provider, "쇳돌");
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(result.catalogueNotice, true);
  assert.equal(result.failureKind, "catalogue_notice");
  assert.equal(result.ok, false);
  assert.equal(result.searchable, false);
  assert.equal(result.retryable, true);
  assert.match(result.error, /일시적으로 검색에 응답하지 않았습니다/);
  assert.deepEqual(result.books, []);
});

test("Eunpyeong excludes the no-results placeholder from checked records", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(empty));
  const result = await searchProvider(provider, "없는책zxy928373645");
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(result.ok, true);
  assert.equal(result.totalResults, 0);
  assert.equal(result.checkedResults, 0);
  assert.equal(result.partialResults, false);
  assert.deepEqual(result.books, []);
});

test("Eunpyeong retains earlier copies when a later page cannot be read", async (t) => {
  const firstPage = copies.replace('id="facetCnt">3<', 'id="facetCnt">83<');
  const pages = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const page = new URL(input).searchParams.get("currentPageNo");
    pages.push(page);
    return new Response(page === "1" ? firstPage : errorPage);
  });
  const result = await searchProvider(provider, "쇳돌");
  assert.deepEqual(pages, ["1", "2", "2"]);
  assert.equal(result.ok, true);
  assert.equal(result.partialResults, true);
  assert.equal(result.partialReason, "catalogue_notice");
  assert.equal(result.checkedResults, 3);
  assert.equal(result.totalResults, 83);
  assert.equal(result.books.length, 3);
  assert.match(result.warning, /다음 검색 결과/);
});

test("Eunpyeong does not retry non-transient HTTP failures", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("Forbidden", { status: 403 }));
  const result = await searchProvider(provider, "쇳돌");
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 403);
  assert.equal(result.failureKind, "http");
  assert.equal(result.retryable, false);
});

test("Eunpyeong ebook retries a temporary HTML error and accepts a genuine empty JSON search", async (t) => {
  let attempts = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(new URL(input).searchParams.get("keyword"), "아마추어의반란");
    attempts += 1;
    return attempts === 1 ? new Response(errorPage) : Response.json({ data: { content: [], totalElements: 0 } });
  });
  const result = await searchProvider(ebook, "아마추어의 반란");
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(result.ok, true);
  assert.equal(result.totalResults, 0);
  assert.equal(result.partialResults, false);
});

test("browser recovery targets legacy or expired transient failures and keeps verified empty results", () => {
  const cached = {
    searchedAt: "2026-12-02T01:00:00Z",
    libraryResults: [
      { providerId: "eunpyeong-ebook", ok: false, statusCode: 0 },
      { providerId: "eunpyeong-public", ok: false, statusCode: 0, retryable: true },
      { providerId: "seoul", ok: false, statusCode: 0, retryable: true },
    ]
  };
  assert.deepEqual(eunpyeongRetryIds(cached, Date.parse("2026-12-02T01:01:00Z")), ["eunpyeong-ebook"]);
  assert.deepEqual(eunpyeongRetryIds(cached, Date.parse("2026-12-02T01:02:00Z")), ["eunpyeong-ebook", "eunpyeong-public"]);

  cached.libraryResults[0] = { providerId: "eunpyeong-ebook", ok: false, statusCode: 403 };
  cached.libraryResults[1] = { providerId: "eunpyeong-public", ok: true, totalResults: 0 };
  assert.deepEqual(eunpyeongRetryIds(cached, Date.parse("2026-12-02T01:30:00Z")), []);
});

test("independent searches reuse verified zeroes and keep old counts separate from live availability", async () => {
  const stored = new Map();
  const cache = { get: async key => stored.get(key), set: async (key, value) => stored.set(key, value) };
  let time = Date.parse("2026-12-04T10:00:00Z");
  const checkedAt = new Date(time).toISOString();
  const zero = { providerId: ebook.id, ok: true, searchable: true, totalResults: 0, checkedResults: 0, checkedAt, books: [] };
  const original = withEunpyeongCache(async () => zero, cache, () => time);
  await original(ebook, "명상의 쓸모");
  let attempts = 0;
  const other = withEunpyeongCache(async provider => {
    attempts++;
    return { providerId: provider.id, ok: false, retryable: true, catalogueNotice: true, checkedAt: new Date(time).toISOString(), books: [] };
  }, cache, () => time);
  time += 5 * 60000;
  const recent = await other(ebook, "명상의   쓸모");
  assert.equal(attempts, 0);
  assert.deepEqual(recent, { ...zero, cacheHit: true });
  const refresh = await other(ebook, "명상의 쓸모", { fresh: true });
  assert.equal(attempts, 1);
  assert.equal(refresh.refreshFailed, true);
  assert.equal(refresh.checkedAt, checkedAt);
  assert.equal(refresh.attemptedAt, new Date(time).toISOString());
  assert.equal((await other(provider, "명상의 쓸모")).ok, false);
  assert.equal((await other(ebook, "다른 책")).ok, false);
  time += 5 * 60000;
  const history = await other(ebook, "명상의 쓸모");
  assert.equal(history.ok, false);
  assert.deepEqual(history.lastKnown, { checkedAt, count: 0 });
  assert.deepEqual(history.books, []);
  time += 24 * 3600000;
  assert.equal((await other(ebook, "명상의 쓸모")).lastKnown, undefined);
  assert.equal(stored.size, 1);
});

test("a cold browser search recovers only the affected catalogues and preserves partial progress", async (t) => {
  const failure = id => ({ providerId: id, ok: false, retryable: true, catalogueNotice: true, books: [] });
  const success = id => ({ providerId: id, ok: true, searchable: true, totalResults: 0, books: [] });
  const unrelated = { providerId: "seoul", ok: false, retryable: true };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async input => {
    calls++;
    const params = new URL(input, "https://example.org").searchParams;
    assert.equal(params.get("q"), "명상의 쓸모");
    assert.equal(params.get("providers"), calls === 1 ? ebook.id + "," + provider.id : provider.id);
    assert.equal(params.has("fresh"), false);
    return Response.json({ libraryResults: calls === 1 ? [success(ebook.id), failure(provider.id)] : [success(provider.id)], searchedAt: "2026-12-04T10:00:00Z" });
  });
  const data = await recoverEunpyeongSearch("명상의 쓸모", { libraryResults: [failure(ebook.id), failure(provider.id), unrelated] });
  assert.equal(calls, 2);
  assert.deepEqual(data.libraryResults, [success(ebook.id), success(provider.id), unrelated]);
});

test("recovery preserves first-pass results when the separate request is rate limited", async (t) => {
  const data = { libraryResults: [{ providerId: provider.id, ok: false, catalogueNotice: true }] };
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
  assert.equal(await recoverEunpyeongSearch("명상의 쓸모", data), data);
  assert.equal(fetch.mock.callCount(), 1);
});
