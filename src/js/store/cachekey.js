// SPDX-License-Identifier: AGPL-3.0-or-later
// The name of the local data cache (IndexedDB database) of one login on one deployment.
//
//   radui-cache-<first 32 hex digits of SHA-256('radui-cache/v1\n' + login + '\n' + radicaleBase)>
//
// The login keeps its case (Radicale logins are case-sensitive unless the server lowercases them; a deployment without
// the account service can have two logins that differ only in case). The Radicale base path is part of the hash so two
// RadUI deployments on one origin never share a cache. The hash only keeps the login out of `indexedDB.databases()`
// listings: it is NOT secret (logins can be guessed and hashed by anyone who can run script on the origin).
//
// Without `crypto.subtle` (an insecure context) there is no name and the data layer stays in memory.

export const CACHE_DB_PREFIX = 'radui-cache-';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * @param {{login: string, radicaleBase: string}} o
 * @param {{digest: Function}|null} [subtle] defaults to `globalThis.crypto.subtle`
 * @returns {Promise<string|null>} `radui-cache-<32 hex>`, or null when there is no login or no `crypto.subtle`
 */
export async function cacheDbName({ login, radicaleBase }, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  if (typeof login !== 'string' || login === '' || typeof radicaleBase !== 'string' || !subtle || typeof subtle.digest !== 'function') return null;
  try {
    const bytes = new TextEncoder().encode(`radui-cache/v1\n${login}\n${radicaleBase}`);
    return CACHE_DB_PREFIX + hex(await subtle.digest('SHA-256', bytes)).slice(0, 32);
  } catch {
    return null;
  }
}

export const isCacheDbName = (name) => typeof name === 'string' && name.startsWith(CACHE_DB_PREFIX);
