/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

// HTTP-level tests for the /parseAndCompile result cache. The compiler is
// mocked so each test can count compiles. The cache lives for the whole file,
// so every test uses its own source to stay independent of the others.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentforceCompileResult } from '@agentscript/agentforce';

vi.mock('@agentscript/agentforce', () => ({
  init: vi.fn().mockResolvedValue(undefined),
  compileSource: vi.fn(),
  DSL_VERSION: '0.0.0-test',
  DiagnosticSeverity: { Error: 1, Warning: 2, Information: 3, Hint: 4 },
}));

const { compileSource } = await import('@agentscript/agentforce');
const { default: app } = await import('../src/app.js');

const mockCompileSource = vi.mocked(compileSource);

function stubCompileResult(
  diagnostics: object[] = []
): AgentforceCompileResult {
  return {
    output: { agentType: 'External', config: {} },
    diagnostics,
    inlineConditionSlots: false,
    ranges: new WeakMap(),
    document: {},
  } as unknown as AgentforceCompileResult;
}

const ERROR_DIAGNOSTIC = {
  range: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } },
  message: "Undefined variable 'foo'",
  severity: 1,
  code: 'undefined-reference',
  source: 'agentscript-schema',
};

function compileRequest(
  source: string,
  extra: Record<string, unknown> = {},
  target: Express = app
) {
  return request(target)
    .post('/parseAndCompile')
    .send({
      assets: [{ type: 'AgentScript', name: 'AgentScript', content: source }],
      afScriptVersion: '2.1.3',
      ...extra,
    });
}

function logMessages(): string[] {
  return [
    ...vi.mocked(console.log).mock.calls,
    ...vi.mocked(console.error).mock.calls,
  ].map(([line]) => (JSON.parse(String(line)) as { message: string }).message);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCompileSource.mockReturnValue(stubCompileResult());
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /parseAndCompile — result cache', () => {
  it('serves a repeated request from the cache with an identical response', async () => {
    const fresh = await compileRequest('repeat source');
    const cached = await compileRequest('repeat source');

    expect(mockCompileSource).toHaveBeenCalledTimes(1);
    expect(cached.status).toBe(fresh.status);
    expect(cached.headers['content-type']).toBe(fresh.headers['content-type']);
    expect(cached.headers['content-type']).toBe(
      'application/json; charset=utf-8'
    );
    expect(cached.text).toBe(fresh.text);
    expect(cached.body.status).toBe('success');

    const messages = logMessages();
    expect(
      messages.find(m => m.startsWith('parseAndCompile.compile_succeeded'))
    ).toContain('cache_hit=false');
    expect(
      messages.find(m => m.startsWith('parseAndCompile.cache_hit'))
    ).toMatch(/cache_hit=true, status=success, error_count=0/);
  });

  it('caches responses with error diagnostics', async () => {
    mockCompileSource.mockReturnValue(stubCompileResult([ERROR_DIAGNOSTIC]));

    const fresh = await compileRequest('source with errors');
    const cached = await compileRequest('source with errors');

    expect(mockCompileSource).toHaveBeenCalledTimes(1);
    expect(cached.text).toBe(fresh.text);
    expect(cached.body.status).toBe('failure');
    expect(
      logMessages().find(m => m.startsWith('parseAndCompile.cache_hit'))
    ).toMatch(/status=failure, error_count=1/);
  });

  it('does not cache exceptions', async () => {
    mockCompileSource.mockImplementationOnce(() => {
      throw new Error('parser crashed');
    });

    const failed = await compileRequest('source that throws once');
    const retried = await compileRequest('source that throws once');

    expect(failed.status).toBe(500);
    expect(retried.status).toBe(200);
    expect(retried.body.status).toBe('success');
    expect(mockCompileSource).toHaveBeenCalledTimes(2);
  });

  it('compiles again when the source, gates, or version differ', async () => {
    await compileRequest('keyed source', { gates: { 'com.example.a': true } });
    await compileRequest('keyed source!', { gates: { 'com.example.a': true } });
    await compileRequest('keyed source', { gates: { 'com.example.a': false } });
    await compileRequest('keyed source', {
      gates: { 'com.example.a': true },
      afScriptVersion: '2.1.4',
    });

    expect(mockCompileSource).toHaveBeenCalledTimes(4);
  });

  it('hits the cache when only the gate key order differs', async () => {
    await compileRequest('gated source', {
      gates: { 'com.example.a': true, 'com.example.b': false },
    });
    await compileRequest('gated source', {
      gates: { 'com.example.b': false, 'com.example.a': true },
    });

    expect(mockCompileSource).toHaveBeenCalledTimes(1);
  });

  it('compiles every request when disabled', async () => {
    vi.resetModules();
    vi.stubEnv('AGENTSCRIPT_COMPILE_CACHE_MAX_ENTRIES', '0');
    const agentforce = await import('@agentscript/agentforce');
    const { default: uncachedApp } = await import('../src/app.js');
    const uncachedCompile = vi.mocked(agentforce.compileSource);
    uncachedCompile.mockReturnValue(stubCompileResult());

    const first = await compileRequest('uncached source', {}, uncachedApp);
    const second = await compileRequest('uncached source', {}, uncachedApp);

    expect(uncachedCompile).toHaveBeenCalledTimes(2);
    expect(second.text).toBe(first.text);
    expect(logMessages().some(m => m.includes('cache_hit=true'))).toBe(false);
  });
});
