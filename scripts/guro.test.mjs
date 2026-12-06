import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchGuroPublicSearch } from '../lib/guro-catalog.js';
import { libraryProviders } from '../server.js';

test('Guro certificate-chain completion is limited to read-only search on the exact origin', () => {
  const path = '/elibrary-front/search/searchList.ink';
  for (const url of [
    `http://ebook.guro.go.kr${path}`,
    `https://www.guro.go.kr${path}`,
    `https://ebook.guro.go.kr.other.example${path}`,
    `https://account:password@ebook.guro.go.kr${path}`,
    'https://ebook.guro.go.kr/elibrary-front/member/memberLogin.ink'
  ]) assert.throws(() => fetchGuroPublicSearch(url), /Unsupported Guro/);
  const p = libraryProviders.find(x => x.id === 'guro-owned');
  assert.equal(new URL(p.baseURL).pathname, path);
  assert.equal(new URL(p.loginURL).origin, 'https://lib.guro.go.kr');
});
