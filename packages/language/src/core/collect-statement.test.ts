/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * AST/emit tests for the `ask for` statement (no dialect dependency).
 * (The AST class keeps its internal `CollectClause` name.)
 */
import { describe, it, expect } from 'vitest';
import { CollectClause } from './statements.js';
import { StringLiteral } from './expressions.js';

describe('CollectClause', () => {
  it('emits ask-for/instructions shape from a manually constructed node', () => {
    const target = new StringLiteral('@variables.x') as never;
    const instructions = new StringLiteral('Ask me');
    const clause = new CollectClause(target, instructions);
    const out = clause.__emit({ indent: 0 });
    expect(out).toContain('ask for');
    expect(out).toContain('instructions:');
    expect(out).toContain('"Ask me"');
    // `ask for` is an operator, not a key: no colon after the target. The colon
    // on the `instructions:` body line is a mapping key and is expected.
    const [header] = out.split('\n');
    expect(header).not.toContain(':');
  });

  it('emits multiple targets comma-separated on the header line', () => {
    const clause = new CollectClause(
      new StringLiteral('@variables.a') as never,
      new StringLiteral('Ask me'),
      [new StringLiteral('@variables.b') as never]
    );
    const [header] = clause.__emit({ indent: 0 }).split('\n');
    expect(header).toBe('ask for "@variables.a", "@variables.b"');
  });

  it('keeps the single-variable shape and adds additionalTargets only when needed', () => {
    const a = new StringLiteral('@variables.a') as never;
    const b = new StringLiteral('@variables.b') as never;
    const instructions = new StringLiteral('Ask me');

    const single = new CollectClause(a, instructions);
    expect(single.target).toBe(a);
    expect(single.targets).toEqual([a]);
    expect(Object.keys(single)).not.toContain('additionalTargets');
    expect(JSON.parse(JSON.stringify(single))).not.toHaveProperty(
      'additionalTargets'
    );

    const multi = new CollectClause(a, instructions, [b]);
    expect(multi.target).toBe(a);
    expect(multi.additionalTargets).toEqual([b]);
    expect(multi.targets).toEqual([a, b]);
    // `targets` is a getter, so walkers that enumerate own properties do not
    // visit any target twice.
    expect(Object.keys(multi)).not.toContain('targets');
  });

  it('reports its kind', () => {
    const clause = new CollectClause(
      new StringLiteral('@variables.x') as never,
      new StringLiteral('Ask me')
    );
    expect(clause.__kind).toBe('CollectClause');
  });
});
