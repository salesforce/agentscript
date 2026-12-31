/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compileCacheConfigFromEnv,
  compileCacheKey,
  CompileResultCache,
  DEFAULT_COMPILE_CACHE_CONFIG,
} from '../src/compile-cache.js';
import type {
  CachedCompileResponse,
  CompileCacheConfig,
  CompileCacheKeyInput,
} from '../src/compile-cache.js';

const BASE_KEY_INPUT: CompileCacheKeyInput = {
  serverVersion: '1.0.0',
  requestVersion: '2.1.3',
  gates: { 'com.example.a': true, 'com.example.b': false },
  source: 'config:\n  developer_name: "Test_Agent"\n',
};

function keyWith(overrides: Partial<CompileCacheKeyInput>): string {
  return compileCacheKey({ ...BASE_KEY_INPUT, ...overrides });
}

function response(body: string): CachedCompileResponse {
  return { body, status: 'success', errorCount: 0 };
}

function cacheWith(config: Partial<CompileCacheConfig>): CompileResultCache {
  return new CompileResultCache({ ...DEFAULT_COMPILE_CACHE_CONFIG, ...config });
}

describe('compileCacheKey', () => {
  it('is a stable sha256 hex digest', () => {
    expect(keyWith({})).toMatch(/^[0-9a-f]{64}$/);
    expect(keyWith({})).toBe(keyWith({}));
  });

  it.each<[string, Partial<CompileCacheKeyInput>]>([
    ['source', { source: `${BASE_KEY_INPUT.source} ` }],
    ['server version', { serverVersion: '1.0.1' }],
    ['request version', { requestVersion: '2.1.4' }],
    ['gate value', { gates: { 'com.example.a': true, 'com.example.b': true } }],
    ['gate set', { gates: { 'com.example.a': true } }],
    ['missing gates', { gates: undefined }],
  ])('changes with the %s', (_name, overrides) => {
    expect(keyWith(overrides)).not.toBe(keyWith({}));
  });

  it('ignores gate key order', () => {
    expect(
      keyWith({ gates: { 'com.example.b': false, 'com.example.a': true } })
    ).toBe(keyWith({}));
  });

  it('ignores key order in nested gate values', () => {
    expect(keyWith({ gates: { g: { x: 1, y: 2 } } })).toBe(
      keyWith({ gates: { g: { y: 2, x: 1 } } })
    );
  });

  it('distinguishes sources that differ only in lone surrogates', () => {
    expect(keyWith({ source: 'a\uD800b' })).not.toBe(
      keyWith({ source: 'a\uD801b' })
    );
  });

  it('does not let one field bleed into the next', () => {
    expect(keyWith({ serverVersion: '1', requestVersion: '23' })).not.toBe(
      keyWith({ serverVersion: '12', requestVersion: '3' })
    );
  });
});

describe('CompileResultCache', () => {
  it('returns undefined on a miss and the stored response on a hit', () => {
    const cache = cacheWith({});
    expect(cache.get('a')).toBeUndefined();

    cache.set('a', response('body-a'));

    expect(cache.get('a')).toEqual(response('body-a'));
    expect(cache.size).toBe(1);
    expect(cache.bytes).toBe('body-a'.length);
  });

  it('replaces an existing entry without double-counting its bytes', () => {
    const cache = cacheWith({});
    cache.set('a', response('first'));
    cache.set('a', response('second!'));

    expect(cache.get('a')?.body).toBe('second!');
    expect(cache.size).toBe(1);
    expect(cache.bytes).toBe('second!'.length);
  });

  it('evicts the least recently used entry when over maxEntries', () => {
    const cache = cacheWith({ maxEntries: 2 });
    cache.set('a', response('a'));
    cache.set('b', response('b'));
    cache.get('a'); // a is now more recently used than b

    cache.set('c', response('c'));

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.size).toBe(2);
  });

  it('evicts least recently used entries when over maxBytes', () => {
    const cache = cacheWith({ maxBytes: 10 });
    cache.set('a', response('aaaa'));
    cache.set('b', response('bbbb'));

    cache.set('c', response('cccc'));

    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.bytes).toBe(8);
  });

  it('counts bytes as UTF-8', () => {
    const cache = cacheWith({});
    cache.set('a', response('é'));

    expect(cache.bytes).toBe(2);
  });

  it('skips a response larger than maxBytes without evicting others', () => {
    const cache = cacheWith({ maxBytes: 10 });
    cache.set('a', response('aaaa'));

    cache.set('big', response('x'.repeat(11)));

    expect(cache.get('big')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
  });

  describe('TTL', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('expires an entry ttlMs after it was stored, even if it was read', () => {
      const cache = cacheWith({ ttlMs: 1000 });
      cache.set('a', response('a'));

      vi.advanceTimersByTime(999);
      expect(cache.get('a')).toBeDefined();

      vi.advanceTimersByTime(1);
      expect(cache.get('a')).toBeUndefined();
      expect(cache.size).toBe(0);
      expect(cache.bytes).toBe(0);
    });

    it('drops expired entries before evicting live ones', () => {
      const cache = cacheWith({ maxEntries: 2, ttlMs: 1000 });
      cache.set('old', response('old'));
      vi.advanceTimersByTime(500);
      cache.set('live', response('live'));
      cache.get('old'); // most recently used, but expires first

      vi.advanceTimersByTime(500);
      cache.set('new', response('new'));

      expect(cache.get('live')).toBeDefined();
      expect(cache.get('new')).toBeDefined();
      expect(cache.size).toBe(2);
    });
  });

  it.each<[string, Partial<CompileCacheConfig>]>([
    ['maxEntries', { maxEntries: 0 }],
    ['maxBytes', { maxBytes: 0 }],
    ['ttlMs', { ttlMs: 0 }],
  ])('stores nothing when %s is 0', (_name, config) => {
    const cache = cacheWith(config);
    cache.set('a', response('a'));

    expect(cache.get('a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});

describe('compileCacheConfigFromEnv', () => {
  it('uses defaults when nothing is set', () => {
    expect(compileCacheConfigFromEnv({})).toEqual(DEFAULT_COMPILE_CACHE_CONFIG);
  });

  it('reads limits from the environment, with the TTL in seconds', () => {
    expect(
      compileCacheConfigFromEnv({
        AGENTSCRIPT_COMPILE_CACHE_MAX_ENTRIES: '5',
        AGENTSCRIPT_COMPILE_CACHE_MAX_BYTES: '1024',
        AGENTSCRIPT_COMPILE_CACHE_TTL_SECONDS: '30',
      })
    ).toEqual({ maxEntries: 5, maxBytes: 1024, ttlMs: 30_000 });
  });

  it('accepts 0 to disable the cache', () => {
    expect(
      compileCacheConfigFromEnv({ AGENTSCRIPT_COMPILE_CACHE_MAX_ENTRIES: '0' })
        .maxEntries
    ).toBe(0);
  });

  it.each(['', 'abc', '-1', '1.5'])(
    'falls back to the default for %j',
    value => {
      expect(
        compileCacheConfigFromEnv({
          AGENTSCRIPT_COMPILE_CACHE_MAX_ENTRIES: value,
        }).maxEntries
      ).toBe(DEFAULT_COMPILE_CACHE_CONFIG.maxEntries);
    }
  );
});
