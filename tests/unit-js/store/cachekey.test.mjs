// SPDX-License-Identifier: AGPL-3.0-or-later
// store/cachekey.js: the name of a login's local data cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CACHE_DB_PREFIX, cacheDbName, isCacheDbName } from '../../../src/js/store/cachekey.js';

const BASE = '/radicale/';

test('the name is radui-cache- plus 32 hex digits, stable for the same login and base', async () => {
  const a = await cacheDbName({ login: 'alice', radicaleBase: BASE });
  assert.match(a, /^radui-cache-[0-9a-f]{32}$/);
  assert.equal(a, await cacheDbName({ login: 'alice', radicaleBase: BASE }));
  assert.equal(isCacheDbName(a), true);
  assert.equal(isCacheDbName('other-db'), false);
  assert.equal(CACHE_DB_PREFIX, 'radui-cache-');
});

test('another login or another Radicale base gives another name', async () => {
  const a = await cacheDbName({ login: 'alice', radicaleBase: BASE });
  assert.notEqual(a, await cacheDbName({ login: 'bob', radicaleBase: BASE }));
  assert.notEqual(a, await cacheDbName({ login: 'alice', radicaleBase: '/dav/' }));
});

test('the login keeps its case: logins that differ only in case never share a cache', async () => {
  assert.notEqual(await cacheDbName({ login: 'Alice', radicaleBase: BASE }), await cacheDbName({ login: 'alice', radicaleBase: BASE }));
});

test('the name never contains the login', async () => {
  for (const login of ['alice', 'Bob.Example', 'zoe']) assert.equal((await cacheDbName({ login, radicaleBase: BASE })).toLowerCase().includes(login.toLowerCase()), false);
});

test('without crypto.subtle, a login or a base there is no name (memory only)', async () => {
  assert.equal(await cacheDbName({ login: 'alice', radicaleBase: BASE }, null), null);
  assert.equal(await cacheDbName({ login: 'alice', radicaleBase: BASE }, {}), null);
  assert.equal(await cacheDbName({ login: '', radicaleBase: BASE }), null);
  assert.equal(await cacheDbName({ login: 'alice', radicaleBase: undefined }), null);
  assert.equal(await cacheDbName({ login: 'alice', radicaleBase: BASE }, { digest: async () => Promise.reject(new Error('x')) }), null);
});
