/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, test, expect, vi } from 'vitest';
import { parseAndLint } from '@agentscript/language';
import type * as Language from '@agentscript/language';
import { compileSource, DiagnosticSeverity } from '../src/index.js';

// Let a test make parse-and-lint throw, to check which errors compileSource's
// stack-overflow safety net turns into a diagnostic.
vi.mock('@agentscript/language', async importOriginal => {
  const actual = await importOriginal<typeof Language>();
  return { ...actual, parseAndLint: vi.fn(actual.parseAndLint) };
});

const SOURCE = 'system:\n    instructions: "Hello"';

function throwOnce(error: Error) {
  vi.mocked(parseAndLint).mockImplementationOnce(() => {
    throw error;
  });
}

describe('compileSource stack-overflow safety net', () => {
  test('reports a Firefox stack overflow as an error diagnostic', () => {
    // SpiderMonkey throws an `InternalError`, which has no global constructor
    // in Node, so build one by name.
    const error = new Error('too much recursion');
    error.name = 'InternalError';
    throwOnce(error);

    expect(compileSource(SOURCE).diagnostics).toEqual([
      expect.objectContaining({
        code: 'stack-overflow',
        severity: DiagnosticSeverity.Error,
        source: 'compiler',
        message: expect.stringContaining('too much recursion'),
      }),
    ]);
  });

  test('rethrows errors that are not a stack overflow', () => {
    throwOnce(new RangeError('Invalid array length'));

    expect(() => compileSource(SOURCE)).toThrow('Invalid array length');
  });
});
