/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { createHash } from 'node:crypto';

/**
 * Limits for {@link CompileResultCache}. Setting any of them to 0 disables the
 * cache.
 */
export interface CompileCacheConfig {
  /** Maximum number of cached responses. */
  maxEntries: number;
  /** Maximum total size of cached response bodies, in UTF-8 bytes. */
  maxBytes: number;
  /** How long a response stays cached after it is stored, in milliseconds. */
  ttlMs: number;
}

export const DEFAULT_COMPILE_CACHE_CONFIG: CompileCacheConfig = {
  maxEntries: 100,
  maxBytes: 64 * 1024 * 1024,
  ttlMs: 10 * 60 * 1000,
};

function nonNegativeInteger(
  value: string | undefined,
  fallback: number
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Read cache limits from the environment. Unset or invalid values fall back
 * to {@link DEFAULT_COMPILE_CACHE_CONFIG}.
 *
 * - `AGENTSCRIPT_COMPILE_CACHE_MAX_ENTRIES` (0 disables the cache)
 * - `AGENTSCRIPT_COMPILE_CACHE_MAX_BYTES`
 * - `AGENTSCRIPT_COMPILE_CACHE_TTL_SECONDS`
 */
export function compileCacheConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CompileCacheConfig {
  const defaults = DEFAULT_COMPILE_CACHE_CONFIG;
  return {
    maxEntries: nonNegativeInteger(
      env.AGENTSCRIPT_COMPILE_CACHE_MAX_ENTRIES,
      defaults.maxEntries
    ),
    maxBytes: nonNegativeInteger(
      env.AGENTSCRIPT_COMPILE_CACHE_MAX_BYTES,
      defaults.maxBytes
    ),
    ttlMs:
      nonNegativeInteger(
        env.AGENTSCRIPT_COMPILE_CACHE_TTL_SECONDS,
        defaults.ttlMs / 1000
      ) * 1000,
  };
}

/** Everything that can change a `/parseAndCompile` response. */
export interface CompileCacheKeyInput {
  /** Version of this compile-server build, which pins the compiler. */
  serverVersion: string;
  /**
   * Version the caller sent. The compile does not read it today; it is keyed
   * so a version-aware compile can never be served another version's result.
   */
  requestVersion: string;
  /** Resolved gate map passed to the compile, if any. */
  gates: Record<string, unknown> | undefined;
  /** AgentScript source. */
  source: string;
}

/** JSON with object keys sorted, so key order never changes the output. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    nested !== null && typeof nested === 'object' && !Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : nested
  );
}

/**
 * sha256 over a canonical serialization of the inputs. Hashing JSON rather
 * than the raw strings keeps the key injective: JSON delimits every field and
 * escapes lone surrogates, which UTF-8 encoding would otherwise collapse.
 */
export function compileCacheKey(input: CompileCacheKeyInput): string {
  return createHash('sha256').update(canonicalJson(input)).digest('hex');
}

/** A serialized `/parseAndCompile` response, plus fields for logging hits. */
export interface CachedCompileResponse {
  body: string;
  status: string;
  errorCount: number;
}

interface CacheEntry {
  response: CachedCompileResponse;
  bytes: number;
  expiresAt: number;
}

/**
 * In-memory LRU cache of compile responses, bounded by entry count, total
 * body bytes, and a TTL from the time each entry is stored.
 */
export class CompileResultCache {
  // Map iteration follows insertion order, and every hit re-inserts its entry,
  // so the first key is always the least recently used.
  private readonly entries = new Map<string, CacheEntry>();
  private totalBytes = 0;

  constructor(private readonly config: CompileCacheConfig) {}

  /** Number of cached responses. */
  get size(): number {
    return this.entries.size;
  }

  /** Total UTF-8 size of cached response bodies. */
  get bytes(): number {
    return this.totalBytes;
  }

  get(key: string): CachedCompileResponse | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.delete(key);
    if (entry.expiresAt <= Date.now()) return undefined;
    this.insert(key, entry);
    return entry.response;
  }

  set(key: string, response: CachedCompileResponse): void {
    const { maxEntries, maxBytes, ttlMs } = this.config;
    const bytes = Buffer.byteLength(response.body, 'utf8');
    if (maxEntries === 0 || ttlMs === 0 || bytes > maxBytes) return;

    this.delete(key);
    const now = Date.now();
    for (const [cachedKey, entry] of this.entries) {
      if (entry.expiresAt <= now) this.delete(cachedKey);
    }
    this.insert(key, { response, bytes, expiresAt: now + ttlMs });
    for (const [oldestKey] of this.entries) {
      if (this.entries.size <= maxEntries && this.totalBytes <= maxBytes) break;
      this.delete(oldestKey);
    }
  }

  private insert(key: string, entry: CacheEntry): void {
    this.entries.set(key, entry);
    this.totalBytes += entry.bytes;
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
  }
}
