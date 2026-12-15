/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Authored keys that collide with JavaScript object internals.
 *
 * - Keys such as `constructor` or `toString` exist on every object's
 *   prototype. Schema lookup must use own properties only, otherwise these
 *   resolve to an inherited function instead of being reported as unknown.
 * - `__`-prefixed keys are reserved for internal AST properties (`__kind`,
 *   `__cst`, …). They never match a wildcard prefix, and an unknown field with
 *   such a name must not overwrite the real property.
 */
import { describe, it, expect } from 'vitest';
import { parse } from '@agentscript/parser';
import { Dialect } from './dialect.js';
import { Block } from './block-factory.js';
import { StringValue, ExpressionValue } from './primitives.js';
import { emitDocument } from './emit.js';

const ParamsBlock = Block(
  'ParamsBlock',
  {},
  { wildcardPrefixes: [{ prefix: '', fieldType: ExpressionValue }] }
);

const TestSchema = {
  config: Block('ConfigBlock', {
    name: StringValue,
    params: ParamsBlock,
  }),
};

function parseSource(source: string) {
  const { rootNode: root } = parse(source);
  const mappingNode =
    root.namedChildren.find(n => n.type === 'mapping') ?? root;
  return new Dialect().parse(mappingNode, TestSchema);
}

/** The parsed `config` block and its `params` block, as plain records. */
function configOf(result: ReturnType<typeof parseSource>): {
  config: Record<string, unknown>;
  params: Record<string, unknown>;
} {
  const root = result.value as unknown as Record<string, unknown>;
  const config = root.config as Record<string, unknown>;
  return { config, params: config.params as Record<string, unknown> };
}

function unknownFieldMessages(source: string): string[] {
  return parseSource(source)
    .diagnostics.filter(d => d.code === 'unknown-field')
    .map(d => d.message);
}

describe('reserved and inherited keys', () => {
  it.each(['constructor', 'toString', 'hasOwnProperty', 'valueOf'])(
    'reports a %s field as unknown instead of crashing',
    key => {
      const messages = unknownFieldMessages(`
config:
    name: "n"
    ${key}: "x"
`);
      expect(messages).toEqual([expect.stringContaining(`\`${key}\``)]);
    }
  );

  it('accepts inherited-looking names through a wildcard prefix', () => {
    const result = parseSource(`
config:
    params:
        constructor: "x"
        toString: 1
`);
    expect(result.diagnostics).toHaveLength(0);
    const { params } = configOf(result);
    expect(Object.hasOwn(params, 'constructor')).toBe(true);
    expect(Object.hasOwn(params, 'toString')).toBe(true);
    expect((params.toString as unknown as { value: unknown }).value).toBe(1);
  });

  it('does not match a __-prefixed name against a wildcard prefix', () => {
    const messages = unknownFieldMessages(`
config:
    params:
        "__kind": "x"
        ok: "y"
`);
    expect(messages).toEqual([expect.stringContaining('`__kind`')]);
  });

  it('quotes a non-identifier wildcard name on emit so the output re-parses', () => {
    const source = `
config:
    params:
        "x-trace": "on"
        "has space": 1
        bare_name: True
`;
    const emitted = emitDocument(parseSource(source).value, TestSchema);
    expect(emitted).toContain('"x-trace": "on"');
    expect(emitted).toContain('"has space": 1');
    expect(emitted).toContain('bare_name: True');

    const reparsed = parseSource(emitted);
    expect(reparsed.diagnostics).toHaveLength(0);
    expect(emitDocument(reparsed.value, TestSchema)).toBe(emitted);
  });

  it('does not let an unknown __kind field overwrite the AST __kind', () => {
    const result = parseSource(`
config:
    "__kind": "x"
    params:
        "__kind": "y"
`);
    const { config, params } = configOf(result);
    expect(config.__kind).toBe('ConfigBlock');
    expect(params.__kind).toBe('ParamsBlock');
  });
});
