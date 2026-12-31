/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, test, expect } from 'vitest';
import { compileSource, DiagnosticSeverity } from '../src/index.js';
import type { AgentforceCompileResult } from '../src/index.js';

// Long `a or b or c ...` chains nest one AST level per operand. Every stage
// (parse, lint, compile, emit) used to recurse once per level and overflowed
// the call stack at around a thousand terms.
const CHAIN_LENGTH = 5_000;
// Linting is still quadratic in chain length (undefined-reference walks the
// ancestor chain per reference): ~1s per chain locally, ~6s on slow CI.
const CHAIN_TIMEOUT_MS = 30_000;

/** An agent whose `start_agent` block has the given body lines. */
function agent(body: string[]): string {
  return [
    'system:',
    '    instructions: "You are a helpful assistant."',
    '',
    'config:',
    '    agent_name: "LongChain"',
    '    agent_type: "AgentforceServiceAgent"',
    '    default_agent_user: "service_user"',
    '',
    'variables:',
    '    tier: mutable string = ""',
    '    result: mutable string = ""',
    '    matched: mutable boolean = False',
    '',
    'start_agent main:',
    '    description: "Long boolean chain"',
    ...body,
  ].join('\n');
}

/** An action that takes a boolean and returns a tier. */
const LOOKUP_ACTION = [
  '    actions:',
  '        lookup:',
  '            description: "Look up"',
  '            target: "flow://Lookup"',
  '            inputs:',
  '                matched: boolean',
  '            outputs:',
  '                tier: string',
];

function script(condition: string): string {
  return agent([
    '    reasoning:',
    '        instructions: ->',
    `            if ${condition}:`,
    '                set @variables.result = "x"',
    '            | How can I help?',
  ]);
}

/** `<prefix>tier == "v0" <op> <prefix>tier == "v1" <op> ...` */
function chain(operator: 'and' | 'or', length: number, prefix: string) {
  return Array.from({ length }, (_, i) => `${prefix}tier == "v${i}"`).join(
    ` ${operator} `
  );
}

function errors(result: AgentforceCompileResult) {
  return result.diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Error
  );
}

/** Every string value in the compiled output. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(strings);
  }
  return [];
}

describe('long boolean operator chains', () => {
  test.each(['or', 'and'] as const)(
    'compiles an if with a %s chain of 5,000 terms',
    operator => {
      const source = script(chain(operator, CHAIN_LENGTH, '@variables.'));
      const result = compileSource(source);

      expect(errors(result)).toEqual([]);
      expect(strings(result.output)).toContain(
        chain(operator, CHAIN_LENGTH, 'state.')
      );
      expect(result.document.emit()).toBe(source);
    },
    CHAIN_TIMEOUT_MS
  );

  test.each([
    [
      '@variables.tier == "v0" or @variables.tier == "v1" or @variables.tier == "v2"',
      'state.tier == "v0" or state.tier == "v1" or state.tier == "v2"',
    ],
    [
      '@variables.tier == "v0" and @variables.tier == "v1" and @variables.tier == "v2"',
      'state.tier == "v0" and state.tier == "v1" and state.tier == "v2"',
    ],
    [
      '@variables.tier == "v0" or @variables.tier == "v1" and @variables.tier == "v2"',
      'state.tier == "v0" or state.tier == "v1" and state.tier == "v2"',
    ],
    [
      '(@variables.tier == "v0" or @variables.tier == "v1") and @variables.tier == "v2"',
      '(state.tier == "v0" or state.tier == "v1") and state.tier == "v2"',
    ],
  ])('compiles `%s`', (condition, compiled) => {
    const source = script(condition);
    const result = compileSource(source);

    expect(errors(result)).toEqual([]);
    expect(strings(result.output)).toContain(compiled);
    expect(result.document.emit()).toBe(source);
  });

  test(
    'compiles a set after an action whose value is an @outputs chain of 5,000 terms',
    () => {
      const source = agent([
        ...LOOKUP_ACTION,
        '    reasoning:',
        '        instructions: ->',
        '            | How can I help?',
        '        actions:',
        '            invoke_lookup: @actions.lookup',
        '                if @outputs.tier == "x":',
        `                    set @variables.matched = ${chain('or', CHAIN_LENGTH, '@outputs.')}`,
      ]);
      const result = compileSource(source);

      expect(errors(result)).toEqual([]);
      expect(strings(result.output)).toContain(
        chain('or', CHAIN_LENGTH, 'result.')
      );
    },
    CHAIN_TIMEOUT_MS
  );

  test(
    'compiles a deterministic run input that is a chain of 5,000 terms',
    () => {
      const source = agent([
        ...LOOKUP_ACTION,
        '    reasoning:',
        '        instructions: ->',
        '            run @actions.lookup',
        `                with matched = ${chain('or', CHAIN_LENGTH, '@variables.')}`,
        '            | How can I help?',
      ]);
      const result = compileSource(source);

      expect(errors(result)).toEqual([]);
      expect(strings(result.output)).toContain(
        chain('or', CHAIN_LENGTH, 'state.')
      );
    },
    CHAIN_TIMEOUT_MS
  );

  test('reports a stack overflow as an error diagnostic instead of throwing', () => {
    // Deeply nested parentheses still recurse in the parser; any input that
    // exhausts the call stack must come back as a diagnostic.
    const depth = 100_000;
    const condition =
      '('.repeat(depth) + '@variables.tier == "v0"' + ')'.repeat(depth);

    const result = compileSource(script(condition));

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'stack-overflow',
        severity: DiagnosticSeverity.Error,
        source: 'compiler',
      }),
    ]);
  });
});
