/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Tests for the linting infrastructure and built-in analyzers/rules.
 */

import { describe, it, expect } from 'vitest';
import {
  parseDocument,
  parseWithSchema,
  testSchemaCtx,
  toAstRoot,
  emitDocument,
  parseWithDiagnostics,
} from './test-utils.js';
import { AgentScriptSchema } from '../schema.js';
import {
  createSchemaContext,
  LintEngine,
  PassStore,
  attachDiagnostic,
  collectDiagnostics,
  DependencyResolutionError,
  storeKey,
  defineRule,
  each,
  symbolTableAnalyzer,
  symbolTableKey,
  Block,
  NamedBlock,
  CollectionBlock,
  NamedCollectionBlock,
  NamedMap,
  StringValue,
  NumberValue,
  BooleanValue,
  Sequence,
  ActionsBlock,
  requiredFieldPass,
  constraintValidationPass,
  expressionValidationPass,
  BUILTIN_FUNCTIONS,
} from '@agentscript/language';
import type { LintPass, AstRoot, FieldType } from '@agentscript/language';
import { DiagnosticSeverity, DiagnosticTag } from '@agentscript/types';
import type { Diagnostic, Range } from '@agentscript/types';
import { createLintEngine } from '../lint/index.js';
import {
  typeMapAnalyzer,
  typeMapKey,
  reasoningActionsAnalyzer,
  reasoningActionsKey,
  transitionEntriesKey,
} from '../lint/passes/index.js';

/** Minimal AstRoot stub for infrastructure tests that don't need a real AST. */
const EMPTY_AST = {} as AstRoot;

/** Minimal SchemaContext for infrastructure tests that don't need a real schema. */
const EMPTY_SCHEMA_CTX = createSchemaContext({ schema: {}, aliases: {} });

// ============================================================================
// LintEngine infrastructure tests
// ============================================================================

describe('LintEngine', () => {
  it('runs data passes before validation passes that depend on their data', () => {
    const order: string[] = [];
    const testData = storeKey<{ value: number }>('test-data');

    const analyzer: LintPass = {
      id: testData,
      description: 'Test analyzer',
      init() {},
      finalize(store) {
        order.push('analyzer');
        store.set(testData, { value: 42 });
      },
    };

    const rule: LintPass = {
      id: storeKey('test/rule'),
      description: 'Test rule',
      requires: [testData],
      run(store) {
        order.push('rule');
        const data = store.get(testData);
        expect(data).toEqual({ value: 42 });
      },
    };

    const engine = new LintEngine({ passes: [analyzer, rule] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(order).toEqual(['analyzer', 'rule']);
  });

  it('topologically sorts pass finalize by finalizeAfter', () => {
    const order: string[] = [];
    const keyA = storeKey<string>('test/a');
    const keyB = storeKey<string>('test/b');

    const analyzerB: LintPass = {
      id: keyB,
      description: 'Analyzer B',
      init() {},
      finalize(store) {
        order.push('b');
        store.set(keyB, 'b-data');
      },
    };

    const analyzerA: LintPass = {
      id: keyA,
      description: 'Analyzer A',
      finalizeAfter: [keyB],
      init() {},
      finalize(store) {
        order.push('a');
        store.set(keyA, 'a-data');
      },
    };

    // Add A first — engine should still finalize B before A
    const engine = new LintEngine({ passes: [analyzerA, analyzerB] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(order).toEqual(['b', 'a']);
  });

  it('skips pass run() when required StoreKey is missing', () => {
    const missingKey = storeKey<string>('nonexistent-data');

    const rule: LintPass = {
      id: storeKey('test/rule'),
      description: 'Test rule',
      requires: [missingKey],
      run() {},
    };

    const engine = new LintEngine({ passes: [rule] });
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    // Should produce a skip diagnostic, not throw
    const skipped = diagnostics.filter(d => d.code === 'lint-pass-skipped');
    expect(skipped).toHaveLength(1);
    expect(skipped[0].message).toContain("'nonexistent-data'");
  });

  it('throws DependencyResolutionError on cyclic finalizeAfter', () => {
    const keyA = storeKey<string>('test/a');
    const keyB = storeKey<string>('test/b');

    const analyzerA: LintPass = {
      id: keyA,
      description: 'Analyzer A',
      finalizeAfter: [keyB],
      init() {},
      finalize() {},
    };

    const analyzerB: LintPass = {
      id: keyB,
      description: 'Analyzer B',
      finalizeAfter: [keyA],
      init() {},
      finalize() {},
    };

    const engine = new LintEngine({
      passes: [analyzerA, analyzerB],
    });
    expect(() => engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX)).toThrow(
      DependencyResolutionError
    );
  });

  it('throws on duplicate pass ids', () => {
    const analyzer1: LintPass = {
      id: storeKey('test/same'),
      description: 'Analyzer 1',
      init() {},
      finalize() {},
    };

    const analyzer2: LintPass = {
      id: storeKey('test/same'),
      description: 'Analyzer 2',
      init() {},
      finalize() {},
    };

    expect(() => new LintEngine({ passes: [analyzer1, analyzer2] })).toThrow(
      /Duplicate lint id/
    );
  });

  it('throws on duplicate pass ids (second set)', () => {
    const rule1: LintPass = {
      id: storeKey('test/same'),
      description: 'Rule 1',
      requires: [],
      run() {},
    };

    const rule2: LintPass = {
      id: storeKey('test/same'),
      description: 'Rule 2',
      requires: [],
      run() {},
    };

    expect(() => new LintEngine({ passes: [rule1, rule2] })).toThrow(
      /Duplicate lint id/
    );
  });

  it('throws on duplicate id across two passes', () => {
    const analyzer: LintPass = {
      id: storeKey('test/same'),
      description: 'Analyzer',
      init() {},
      finalize() {},
    };

    const rule: LintPass = {
      id: storeKey('test/same'),
      description: 'Rule',
      requires: [],
      run() {},
    };

    expect(() => new LintEngine({ passes: [analyzer, rule] })).toThrow(
      /Duplicate lint id/
    );
  });

  it('runs with no passes', () => {
    const engine = new LintEngine();
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);
    expect(diagnostics).toEqual([]);
  });

  it('disable() skips a pass during run', () => {
    const order: string[] = [];

    const analyzerA: LintPass = {
      id: storeKey('a'),
      description: 'Analyzer A',
      init() {},
      finalize() {
        order.push('a');
      },
    };

    const analyzerB: LintPass = {
      id: storeKey('b'),
      description: 'Analyzer B',
      init() {},
      finalize() {
        order.push('b');
      },
    };

    const engine = new LintEngine({ passes: [analyzerA, analyzerB] });
    engine.disable('b');
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(order).toEqual(['a']);
  });

  it('enable() re-enables a previously disabled pass', () => {
    const order: string[] = [];

    const analyzer: LintPass = {
      id: storeKey('a'),
      description: 'Analyzer A',
      init() {},
      finalize() {
        order.push('a');
      },
    };

    const engine = new LintEngine({ passes: [analyzer] });
    engine.disable('a');
    engine.enable('a');
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(order).toEqual(['a']);
  });

  it('disable() throws on unknown id', () => {
    const engine = new LintEngine();
    expect(() => engine.disable('nonexistent')).toThrow(
      /Cannot disable unknown lint id/
    );
  });

  it('enable() throws on unknown id', () => {
    const engine = new LintEngine();
    expect(() => engine.enable('nonexistent')).toThrow(
      /Cannot enable unknown lint id/
    );
  });

  it('disabling a pass auto-skips dependent passes', () => {
    const order: string[] = [];
    const depKey = storeKey<string>('dep-data');

    const depAnalyzer: LintPass = {
      id: depKey,
      description: 'Dependency',
      init() {},
      finalize(store) {
        order.push('dep');
        store.set(depKey, 'data');
      },
    };

    const consumer: LintPass = {
      id: storeKey('consumer'),
      description: 'Consumer',
      requires: [depKey],
      run() {
        order.push('consumer');
      },
    };

    const independent: LintPass = {
      id: storeKey('independent'),
      description: 'Independent',
      requires: [],
      run() {
        order.push('independent');
      },
    };

    const engine = new LintEngine({
      passes: [depAnalyzer, consumer, independent],
    });
    engine.disable(depKey);

    // Should not throw — consumer is auto-skipped because its required data is missing
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    // Consumer should have been skipped with a diagnostic
    const skipped = diagnostics.filter(d => d.code === 'lint-pass-skipped');
    expect(skipped).toHaveLength(1);

    // Only the independent rule should have run
    expect(order).toEqual(['independent']);
  });

  it('catches pass finalize errors and produces lint-pass-error diagnostic', () => {
    const badAnalyzer: LintPass = {
      id: storeKey('bad-analyzer'),
      description: 'Throws an error',
      init() {},
      finalize() {
        throw new Error('boom');
      },
    };

    const engine = new LintEngine({ passes: [badAnalyzer] });
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    const errors = diagnostics.filter(d => d.code === 'lint-pass-error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('boom');
  });

  it('catches pass run errors and produces lint-pass-error diagnostic', () => {
    const badRule: LintPass = {
      id: storeKey('bad-rule'),
      description: 'Throws an error',
      requires: [],
      run() {
        throw new Error('kaboom');
      },
    };

    const engine = new LintEngine({ passes: [badRule] });
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    const errors = diagnostics.filter(d => d.code === 'lint-pass-error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('kaboom');
  });

  it('skips pass finalize when its finalizeAfter dep failed', () => {
    const depKey = storeKey<string>('dep-data');

    const depAnalyzer: LintPass = {
      id: depKey,
      description: 'Dependency that fails',
      init() {},
      finalize() {
        throw new Error('dep failed');
      },
    };

    const dependent: LintPass = {
      id: storeKey('dependent'),
      description: 'Depends on dep-data',
      finalizeAfter: [depKey],
      init() {},
      finalize() {},
    };

    const engine = new LintEngine({
      passes: [depAnalyzer, dependent],
    });
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    const errors = diagnostics.filter(d => d.code === 'lint-pass-error');
    expect(errors).toHaveLength(1);

    const skipped = diagnostics.filter(d => d.code === 'lint-pass-skipped');
    expect(skipped).toHaveLength(1);
    expect(skipped[0].message).toContain("'dependent'");
  });

  it('catches init() errors and produces lint-pass-error diagnostic', () => {
    const badAnalyzer: LintPass = {
      id: storeKey('init-thrower'),
      description: 'Throws in init',
      init() {
        throw new Error('init went wrong');
      },
      finalize() {},
    };

    const engine = new LintEngine({ passes: [badAnalyzer] });
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    const errors = diagnostics.filter(d => d.code === 'lint-pass-error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('init went wrong');
  });

  it('skips finalize when init() failed', () => {
    const order: string[] = [];

    const badAnalyzer: LintPass = {
      id: storeKey('bad-init'),
      description: 'Fails in init',
      init() {
        throw new Error('init failed');
      },
      finalize() {
        order.push('bad-finalize');
      },
    };

    const goodAnalyzer: LintPass = {
      id: storeKey('good'),
      description: 'Works fine',
      init() {},
      finalize() {
        order.push('good');
      },
    };

    const engine = new LintEngine({
      passes: [badAnalyzer, goodAnalyzer],
    });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    // bad-init should NOT have its finalize called; good should
    expect(order).toEqual(['good']);
  });

  it('detects 3-way cyclic finalizeAfter dependencies', () => {
    const keyA = storeKey<string>('cycle/a');
    const keyB = storeKey<string>('cycle/b');
    const keyC = storeKey<string>('cycle/c');

    const a: LintPass = {
      id: keyA,
      description: 'A',
      finalizeAfter: [keyC],
      init() {},
      finalize() {},
    };

    const b: LintPass = {
      id: keyB,
      description: 'B',
      finalizeAfter: [keyA],
      init() {},
      finalize() {},
    };

    const c: LintPass = {
      id: keyC,
      description: 'C',
      finalizeAfter: [keyB],
      init() {},
      finalize() {},
    };

    const engine = new LintEngine({ passes: [a, b, c] });
    expect(() => engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX)).toThrow(
      DependencyResolutionError
    );
  });

  it('replaces required-field diagnostics on repeated runs and clears them when the rule is disabled', () => {
    const schema = { actions: ActionsBlock };
    const schemaCtx = createSchemaContext({ schema, aliases: {} });
    const ast = toAstRoot(
      parseWithSchema(
        `
actions:
  Notify_Manager:
    description: "Notify the store manager"
`,
        schema
      )
    );
    const rule = requiredFieldPass();
    const engine = new LintEngine({ passes: [rule] });
    const count = () =>
      engine
        .run(ast, schemaCtx)
        .diagnostics.filter(d => d.code === 'missing-required-field').length;

    const counts = [count(), count(), count()];
    engine.disable(rule.id);
    counts.push(count());

    expect(counts).toEqual([1, 1, 1, 0]);
  });

  it.each([undefined, 'custom-lint'])(
    'refreshes matching diagnostics and preserves other sources with engine source %s',
    source => {
      const range = {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 1 },
      };
      const preserved = ['parser', 'agentscript-schema', 'other-lint'].map(
        source => ({
          range,
          source,
          severity: DiagnosticSeverity.Error,
          message: `${source} diagnostic`,
        })
      );
      const ast = toAstRoot(
        parseWithSchema('test: "value"', { test: StringValue })
      );
      ast.__diagnostics = [...preserved];
      const diagnostic = {
        range,
        source: source ?? 'agentscript-lint',
        severity: DiagnosticSeverity.Warning,
        message: 'Diagnostic from the enabled rule',
      };
      const rule: LintPass = {
        id: storeKey('test/source-cleanup'),
        description: 'Emits a diagnostic matching the engine source',
        run(_store, root) {
          attachDiagnostic(root, { ...diagnostic });
        },
      };
      const engine = new LintEngine({ passes: [rule], source });

      for (let run = 0; run < 3; run++) {
        expect(engine.run(ast, EMPTY_SCHEMA_CTX).diagnostics).toEqual([
          ...preserved,
          diagnostic,
        ]);
      }

      engine.disable(rule.id);
      expect(engine.run(ast, EMPTY_SCHEMA_CTX).diagnostics).toEqual(preserved);
    }
  );

  it.each([
    [undefined, 'agentscript-lint'],
    ['custom-lint', 'custom-lint'],
  ])('tags engine errors with %s source as %s', (source, expectedSource) => {
    const rule: LintPass = {
      id: storeKey('test/source-error'),
      description: 'Fails to trigger an engine-generated diagnostic',
      run() {
        throw new Error('validation failed');
      },
    };
    const engine = new LintEngine({ passes: [rule], source });

    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'lint-pass-error',
      source: expectedSource,
    });
  });

  it('is idempotent — running twice produces the same result', () => {
    const ast = parseDocument(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.nonexistent
`);

    const engine = createLintEngine();
    const first = engine.run(ast, testSchemaCtx).diagnostics;
    const second = engine.run(ast, testSchemaCtx).diagnostics;

    expect(first.length).toBe(second.length);
    expect(first.map(d => d.message)).toEqual(second.map(d => d.message));
  });
});

// ============================================================================
// PassStore tests
// ============================================================================

describe('PassStore', () => {
  it('stores and retrieves typed values', () => {
    const store = new PassStore();
    const key = storeKey<{ value: number }>('key');
    store.set(key, { value: 42 });
    expect(store.get(key)).toEqual({ value: 42 });
  });

  it('returns undefined for missing keys', () => {
    const store = new PassStore();
    const key = storeKey<string>('missing');
    expect(store.get(key)).toBeUndefined();
  });

  it('reports whether keys exist', () => {
    const store = new PassStore();
    const key = storeKey<string>('key');
    expect(store.has(key)).toBe(false);
    store.set(key, 'value');
    expect(store.has(key)).toBe(true);
  });

  it('throws on overwrite', () => {
    const store = new PassStore();
    const key = storeKey<string>('key');
    store.set(key, 'first');
    expect(() => store.set(key, 'second')).toThrow(/already set/);
  });

  it('update modifies an existing value', () => {
    const store = new PassStore();
    const key = storeKey<number[]>('nums');
    store.set(key, [1, 2]);
    store.update(key, arr => [...arr, 3]);
    expect(store.get(key)).toEqual([1, 2, 3]);
  });

  it('update throws for unset key', () => {
    const store = new PassStore();
    const key = storeKey<string>('missing');
    expect(() => store.update(key, v => v + '!')).toThrow(/not set/);
  });
});

// ============================================================================
// defineRule tests
// ============================================================================

describe('defineRule', () => {
  it('creates a pass with correct id, description, and requires', () => {
    const key = storeKey<string>('test-key');
    const rule = defineRule({
      id: 'test-rule',
      description: 'A test rule',
      deps: { data: key },
      run() {},
    });

    expect(rule.id).toBe('test-rule');
    expect(rule.description).toBe('A test rule');
    expect(rule.requires).toEqual(['test-key']);
  });

  it('resolves static deps from PassStore and passes them to run()', () => {
    const key = storeKey<{ value: number }>('test-data');
    const received: Array<{ value: number }> = [];

    const analyzer: LintPass = {
      id: key,
      description: 'Produces test data',
      init() {},
      finalize(store) {
        store.set(key, { value: 42 });
      },
    };

    const rule = defineRule({
      id: 'consumer',
      description: 'Consumes test data',
      deps: { data: key },
      run({ data }) {
        received.push(data);
      },
    });

    const engine = new LintEngine({ passes: [analyzer, rule] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(received).toEqual([{ value: 42 }]);
  });

  it('resolves multiple static deps', () => {
    const keyA = storeKey<string>('a-data');
    const keyB = storeKey<number>('b-data');

    const analyzerA: LintPass = {
      id: keyA,
      description: 'A',
      init() {},
      finalize(store) {
        store.set(keyA, 'hello');
      },
    };
    const analyzerB: LintPass = {
      id: keyB,
      description: 'B',
      init() {},
      finalize(store) {
        store.set(keyB, 99);
      },
    };

    let receivedA: string | undefined;
    let receivedB: number | undefined;

    const rule = defineRule({
      id: 'multi-dep',
      description: 'Uses two deps',
      deps: { alpha: keyA, beta: keyB },
      run({ alpha, beta }) {
        receivedA = alpha;
        receivedB = beta;
      },
    });

    const engine = new LintEngine({
      passes: [analyzerA, analyzerB, rule],
    });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(receivedA).toBe('hello');
    expect(receivedB).toBe(99);
  });

  it('works with empty deps', () => {
    let ran = false;
    const rule = defineRule({
      id: 'no-deps',
      description: 'No deps',
      deps: {},
      run() {
        ran = true;
      },
    });

    expect(rule.requires).toEqual([]);
    const engine = new LintEngine({ passes: [rule] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);
    expect(ran).toBe(true);
  });

  it('is skipped by engine when a dep is missing', () => {
    const missingKey = storeKey<string>('missing');
    let ran = false;

    const rule = defineRule({
      id: 'needs-missing',
      description: 'Needs missing',
      deps: { data: missingKey },
      run() {
        ran = true;
      },
    });

    const engine = new LintEngine({ passes: [rule] });
    const { diagnostics } = engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(ran).toBe(false);
    const skipped = diagnostics.filter(d => d.code === 'lint-pass-skipped');
    expect(skipped).toHaveLength(1);
  });

  it('each() iterates array and calls run() per item', () => {
    const itemsKey = storeKey<number[]>('items');
    const received: number[] = [];

    const analyzer: LintPass = {
      id: itemsKey,
      description: 'Produces items',
      init() {},
      finalize(store) {
        store.set(itemsKey, [10, 20, 30]);
      },
    };

    const rule = defineRule({
      id: 'per-item',
      description: 'Per item',
      deps: { item: each(itemsKey) },
      run({ item }) {
        received.push(item);
      },
    });

    const engine = new LintEngine({ passes: [analyzer, rule] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(received).toEqual([10, 20, 30]);
  });

  it('each() combined with static deps', () => {
    const itemsKey = storeKey<string[]>('items');
    const configKey = storeKey<{ prefix: string }>('config');
    const received: string[] = [];

    const itemsAnalyzer: LintPass = {
      id: itemsKey,
      description: 'Items',
      init() {},
      finalize(store) {
        store.set(itemsKey, ['a', 'b']);
      },
    };

    const configAnalyzer: LintPass = {
      id: configKey,
      description: 'Config',
      init() {},
      finalize(store) {
        store.set(configKey, { prefix: 'x-' });
      },
    };

    const rule = defineRule({
      id: 'mixed',
      description: 'Mixed deps',
      deps: { config: configKey, item: each(itemsKey) },
      run({ config, item }) {
        received.push(config.prefix + item);
      },
    });

    const engine = new LintEngine({
      passes: [itemsAnalyzer, configAnalyzer, rule],
    });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(received).toEqual(['x-a', 'x-b']);
  });

  it('each() with empty array calls run() zero times', () => {
    const itemsKey = storeKey<string[]>('items');
    let callCount = 0;

    const analyzer: LintPass = {
      id: itemsKey,
      description: 'Empty items',
      init() {},
      finalize(store) {
        store.set(itemsKey, []);
      },
    };

    const rule = defineRule({
      id: 'empty-each',
      description: 'Empty each',
      deps: { item: each(itemsKey) },
      run() {
        callCount++;
      },
    });

    const engine = new LintEngine({ passes: [analyzer, rule] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(callCount).toBe(0);
  });

  it('throws if more than one each() dep is declared', () => {
    const keyA = storeKey<string[]>('a');
    const keyB = storeKey<number[]>('b');

    expect(() =>
      defineRule({
        id: 'bad',
        description: 'Two each deps',
        deps: { a: each(keyA), b: each(keyB) },
        run() {},
      })
    ).toThrow(/only one each\(\) dep allowed/);
  });

  it('each() with selector transforms source before iteration', () => {
    interface NestedData {
      items: Map<string, number>;
    }
    const nestedKey = storeKey<NestedData>('nested');
    const received: Array<{ name: string; value: number }> = [];

    const analyzer: LintPass = {
      id: nestedKey,
      description: 'Produces nested data',
      init() {},
      finalize(store) {
        store.set(nestedKey, {
          items: new Map([
            ['a', 1],
            ['b', 2],
          ]),
        });
      },
    };

    const rule = defineRule({
      id: 'selector-test',
      description: 'Flattens with selector',
      deps: {
        entry: each(nestedKey, data => {
          const result: Array<{ name: string; value: number }> = [];
          for (const [name, value] of data.items) {
            result.push({ name, value });
          }
          return result;
        }),
      },
      run({ entry }) {
        received.push(entry);
      },
    });

    const engine = new LintEngine({ passes: [analyzer, rule] });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(received).toEqual([
      { name: 'a', value: 1 },
      { name: 'b', value: 2 },
    ]);
  });

  it('each() with selector combined with static deps', () => {
    interface NestedData {
      values: Map<string, number>;
    }
    const nestedKey = storeKey<NestedData>('nested');
    const configKey = storeKey<{ prefix: string }>('config');
    const received: string[] = [];

    const nestedAnalyzer: LintPass = {
      id: nestedKey,
      description: 'Nested',
      init() {},
      finalize(store) {
        store.set(nestedKey, {
          values: new Map([
            ['x', 10],
            ['y', 20],
          ]),
        });
      },
    };

    const configAnalyzer: LintPass = {
      id: configKey,
      description: 'Config',
      init() {},
      finalize(store) {
        store.set(configKey, { prefix: 'val-' });
      },
    };

    const rule = defineRule({
      id: 'selector-mixed',
      description: 'Selector + static',
      deps: {
        config: configKey,
        entry: each(nestedKey, data =>
          [...data.values.entries()].map(([name, val]) => ({ name, val }))
        ),
      },
      run({ config, entry }) {
        received.push(config.prefix + entry.name + ':' + entry.val);
      },
    });

    const engine = new LintEngine({
      passes: [nestedAnalyzer, configAnalyzer, rule],
    });
    engine.run(EMPTY_AST, EMPTY_SCHEMA_CTX);

    expect(received).toEqual(['val-x:10', 'val-y:20']);
  });

  it('requires array includes both static and each keys', () => {
    const staticKey = storeKey<string>('static');
    const iterKey = storeKey<number[]>('iter');

    const rule = defineRule({
      id: 'both',
      description: 'Both',
      deps: { s: staticKey, i: each(iterKey) },
      run() {},
    });

    expect(rule.requires).toContain('static');
    expect(rule.requires).toContain('iter');
    expect(rule.requires).toHaveLength(2);
  });
});

// ============================================================================
// collectDiagnostics tests
// ============================================================================

describe('collectDiagnostics', () => {
  it('collects diagnostics from AST nodes', () => {
    const diag: Diagnostic = {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 5 },
      },
      message: 'test',
      severity: DiagnosticSeverity.Error,
    };

    const ast = {
      __diagnostics: [diag],
      __kind: 'TestBlock',
      child: {
        __diagnostics: [] as Diagnostic[],
        __kind: 'ChildBlock',
      },
    };

    const result = collectDiagnostics(ast);
    expect(result).toHaveLength(1);
    expect(result[0].message).toBe('test');
  });

  it('collects diagnostics from Map entries', () => {
    const diag: Diagnostic = {
      range: {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 5 },
      },
      message: 'map entry error',
      severity: DiagnosticSeverity.Warning,
    };

    const map = new NamedMap<unknown>('Items', {
      entries: [
        [
          'entry',
          {
            __diagnostics: [diag],
            __kind: 'EntryBlock',
          },
        ],
      ],
    });

    const ast = {
      __diagnostics: [] as Diagnostic[],
      __kind: 'Root',
      items: map,
    };

    const result = collectDiagnostics(ast);
    expect(result).toHaveLength(1);
    expect(result[0].message).toBe('map entry error');
  });
});

// ============================================================================
// SymbolTable analyzer tests
// ============================================================================

describe('symbolTableAnalyzer', () => {
  it('has correct id', () => {
    expect(symbolTableAnalyzer().id).toBe('symbol-table');
  });

  it('stores DocumentSymbol[] in PassStore via engine', () => {
    const ast = parseDocument(`
system:
  instructions: "Hello"
subagent main:
  label: "Main topic"
`);

    const engine = new LintEngine({ passes: [symbolTableAnalyzer()] });
    const { store } = engine.run(ast, testSchemaCtx);

    const symbols = store.get(symbolTableKey);
    expect(symbols).toBeDefined();
    expect(Array.isArray(symbols)).toBe(true);
  });
});

// ============================================================================
// Reference validation rule tests
// ============================================================================

describe('undefinedReferenceRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('reports undefined @variables reference', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.nonexistent
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);
    expect(
      refErrors.some(d => d.message.includes("'nonexistent' is not defined"))
    ).toBe(true);
  });

  it('reports an undefined reference inside a keyword argument value', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.name, sep=@variables.missing_separator) == "":
      transition to @subagent.main
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("'missing_separator' is not defined"),
      }),
    ]);
  });

  it('reports undefined @variables reference with suggestion in data', () => {
    const diagnostics = runLint(`
variables:
  customer_name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.custmer_name
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);

    const typoError = refErrors.find(d =>
      d.message.includes("'custmer_name' is not defined in variables")
    );
    expect(typoError).toBeDefined();
    expect(typoError!.data?.suggestion).toBe('customer_name');
  });

  it('suggests correct casing for case-mismatched references', () => {
    const diagnostics = runLint(`
variables:
  CustomerName: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.customername
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);

    const caseError = refErrors.find(d =>
      d.message.includes("'customername' is not defined in variables")
    );
    expect(caseError).toBeDefined();
    expect(caseError!.data?.suggestion).toBe('CustomerName');
  });

  it('passes valid @variables reference', () => {
    const diagnostics = runLint(`
variables:
  customer_name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.customer_name
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in variables')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('reports undefined @topic reference', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      go: @actions.go to @subagent.nonexistent_topic
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in subagent')
    );
    expect(refErrors.length).toBeGreaterThanOrEqual(1);
  });

  it('reports undefined @topic reference with suggestion in data', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      go: @actions.go to @subagent.mainn
subagent greeting:
  label: "Greeting"
  reasoning:
    instructions: ->
      |Say hello
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);

    const typoError = refErrors.find(d =>
      d.message.includes("'mainn' is not defined in subagent")
    );
    expect(typoError).toBeDefined();
    expect(typoError!.data?.suggestion).toBe('main');
  });

  it('passes valid @topic reference', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Go to greeting
    actions:
      go: @actions.go to @subagent.greeting
subagent greeting:
  label: "Greeting"
  reasoning:
    instructions: ->
      |Say hello
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in subagent')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('passes valid @topic reference to start_agent', () => {
    const diagnostics = runLint(`
start_agent selector:
  label: "Selector"
  reasoning:
    instructions: ->
      |Select a topic
    actions:
      go: @actions.go to @subagent.greeting
subagent greeting:
  label: "Greeting"
  reasoning:
    instructions: ->
      |Say hello
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in subagent')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('allows runtime scopes without error', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    fetch_data:
      description: "Fetch data"
      target: "externalService://api"
      inputs:
        query: string
      outputs:
        result: string
  reasoning:
    instructions: ->
      |Fetch data
    actions:
      fetch: @actions.fetch_data
        set @variables.result=@outputs.result
`);

    // @outputs is a runtime scope — should never produce a reference error
    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.result'
    );
    expect(outputsErrors).toHaveLength(0);
  });

  it('reports undefined @outputs member via colinear resolution', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    fetch_data:
      description: "Fetch data"
      target: "externalService://api"
      outputs:
        result: string
  reasoning:
    instructions: ->
      |Fetch data
    actions:
      fetch: @actions.fetch_data
        set @variables.x=@outputs.reslt
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.reslt'
    );
    expect(outputsErrors).toHaveLength(1);
    expect(outputsErrors[0].data?.suggestion).toBe('result');
    expect(outputsErrors[0].message).toContain("Did you mean 'result'?");
    expect(outputsErrors[0].data?.expected).toEqual(['result']);
  });

  it('resolves @outputs inside nested `run @actions.X` to the run target', () => {
    // Regression: inside a nested `run @actions.inner`, @outputs.* must
    // resolve against `inner`'s outputs, NOT the enclosing action binding
    // (`outer`). Before the fix, resolveColinearCandidates walked past the
    // RunStatement to the outer binding's colinear `.value` and checked
    // @outputs against outer's outputs — so `innerResult` was flagged.
    const diagnostics = runLint(`
variables:
  x: mutable string
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer"
      target: "externalService://outer"
      outputs:
        outerResult: string
    inner:
      description: "Inner"
      target: "externalService://inner"
      outputs:
        innerResult: string
  reasoning:
    instructions: ->
      |Do work
    actions:
      outerBinding: @actions.outer
        run @actions.inner
          set @variables.x=@outputs.innerResult
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.innerResult'
    );
    expect(outputsErrors).toHaveLength(0);
  });

  it('reports @outputs inside nested run when member belongs to outer, not run target', () => {
    // Symmetric negative: `outerResult` exists on `outer` but not on `inner`.
    // Inside the nested `run @actions.inner`, @outputs must resolve against
    // `inner` — so `outerResult` should be reported as undefined.
    const diagnostics = runLint(`
variables:
  x: mutable string
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer"
      target: "externalService://outer"
      outputs:
        outerResult: string
    inner:
      description: "Inner"
      target: "externalService://inner"
      outputs:
        innerResult: string
  reasoning:
    instructions: ->
      |Do work
    actions:
      outerBinding: @actions.outer
        run @actions.inner
          set @variables.x=@outputs.outerResult
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.outerResult'
    );
    expect(outputsErrors).toHaveLength(1);
    expect(outputsErrors[0].data?.expected).toEqual(['innerResult']);
  });

  it('resolves @outputs directly under outer binding (outside nested run)', () => {
    // Control: `set @outputs.outerResult` at the outer binding level (not
    // inside a `run`) must still resolve against `outer`'s outputs. This
    // guards against the nested-run fix regressing the plain colinear case.
    const diagnostics = runLint(`
variables:
  x: mutable string
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer"
      target: "externalService://outer"
      outputs:
        outerResult: string
    inner:
      description: "Inner"
      target: "externalService://inner"
      outputs:
        innerResult: string
  reasoning:
    instructions: ->
      |Do work
    actions:
      outerBinding: @actions.outer
        set @variables.x=@outputs.outerResult
        run @actions.inner
          set @variables.x=@outputs.innerResult
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@outputs.')
    );
    expect(outputsErrors).toHaveLength(0);
  });

  // ============================================================================
  // Duplicate clause detection (duplicate-clause code on the duplicate-key pass)
  // ============================================================================

  it('flags duplicate `with` param inside a nested run body', () => {
    // Regression: the v17.agent Preboarding case had two `with emailCaseId`
    // clauses inside a single nested `run @actions.Prehire_Agent_Confidence_Check`
    // body. The second silently overwrites the first at runtime — flag it.
    const diagnostics = runLint(`
variables:
  id: mutable string
  case: mutable string
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer"
      outputs:
        outerResult: string
      target: "ext://outer"
    inner:
      description: "Inner"
      inputs:
        arg: string
        dup: string
      target: "ext://inner"
  reasoning:
    instructions: ->
      | do
    actions:
      binding: @actions.outer
        run @actions.inner
          with arg=@variables.id
          with dup=@variables.case
          with dup=@variables.id
`);

    const dupErrors = diagnostics.filter(d => d.code === 'duplicate-clause');
    expect(dupErrors).toHaveLength(1);
    expect(dupErrors[0].message).toContain('with dup');
  });

  it('flags duplicate `with` param directly under a reasoning action binding', () => {
    const diagnostics = runLint(`
variables:
  id: mutable string
subagent main:
  label: "Main"
  actions:
    fetch:
      description: "Fetch"
      inputs:
        id: string
      target: "ext://fetch"
  reasoning:
    instructions: ->
      | do
    actions:
      binding: @actions.fetch
        with id=@variables.id
        with id=@variables.id
`);

    const dupErrors = diagnostics.filter(d => d.code === 'duplicate-clause');
    expect(dupErrors).toHaveLength(1);
    expect(dupErrors[0].message).toContain('with id');
  });

  it('does not flag distinct `with` params as duplicates', () => {
    const diagnostics = runLint(`
variables:
  a: mutable string
  b: mutable string
subagent main:
  label: "Main"
  actions:
    fetch:
      description: "Fetch"
      inputs:
        a: string
        b: string
      target: "ext://fetch"
  reasoning:
    instructions: ->
      | do
    actions:
      binding: @actions.fetch
        with a=@variables.a
        with b=@variables.b
`);

    const dupErrors = diagnostics.filter(d => d.code === 'duplicate-clause');
    expect(dupErrors).toHaveLength(0);
  });

  it('does not conflate `with` params across sibling run bodies', () => {
    // Two nested runs each taking a `with arg=...` — each run body is its
    // own container, so the param name repeating across them is fine.
    const diagnostics = runLint(`
variables:
  id: mutable string
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer"
      target: "ext://outer"
    a:
      description: "A"
      inputs:
        arg: string
      target: "ext://a"
    b:
      description: "B"
      inputs:
        arg: string
      target: "ext://b"
  reasoning:
    instructions: ->
      | do
    actions:
      binding: @actions.outer
        run @actions.a
          with arg=@variables.id
        run @actions.b
          with arg=@variables.id
`);

    const dupErrors = diagnostics.filter(d => d.code === 'duplicate-clause');
    expect(dupErrors).toHaveLength(0);
  });

  it('flags duplicate `set` target inside a reasoning action binding', () => {
    const diagnostics = runLint(`
variables:
  result: mutable string
subagent main:
  label: "Main"
  actions:
    fetch:
      description: "Fetch"
      outputs:
        result: string
      target: "ext://fetch"
  reasoning:
    instructions: ->
      | do
    actions:
      binding: @actions.fetch
        set @variables.result=@outputs.result
        set @variables.result=@outputs.result
`);

    const dupErrors = diagnostics.filter(d => d.code === 'duplicate-clause');
    expect(dupErrors).toHaveLength(1);
    expect(dupErrors[0].message).toContain('set @variables.result');
  });

  it('does not flag a `set` with the same var in separate run bodies', () => {
    const diagnostics = runLint(`
variables:
  result: mutable string
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer"
      target: "ext://outer"
    a:
      description: "A"
      outputs:
        out: string
      target: "ext://a"
    b:
      description: "B"
      outputs:
        out: string
      target: "ext://b"
  reasoning:
    instructions: ->
      | do
    actions:
      binding: @actions.outer
        run @actions.a
          set @variables.result=@outputs.out
        run @actions.b
          set @variables.result=@outputs.out
`);

    const dupErrors = diagnostics.filter(d => d.code === 'duplicate-clause');
    expect(dupErrors).toHaveLength(0);
  });

  it('reports unknown namespace as error', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@bogusNamespace.foo}
`);

    const nsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@bogusNamespace.foo'
    );
    expect(nsErrors).toHaveLength(1);
    expect(nsErrors[0].message).toContain('not a recognized namespace');
    expect(nsErrors[0].data?.expected).toBeDefined();
  });

  it('validates global scope members', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@utils.transiton}
`);

    const utilsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@utils.transiton'
    );
    expect(utilsErrors).toHaveLength(1);
    expect(utilsErrors[0].data?.suggestion).toBe('transition');
    expect(utilsErrors[0].message).toContain("Did you mean 'transition'?");
    expect(utilsErrors[0].data?.expected).toEqual(
      expect.arrayContaining([
        'transition',
        'setVariables',
        'escalate',
        'end_session',
      ])
    );
  });

  it('reports @inputs as not a valid reference', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    fetch_data:
      description: "Fetch data"
      target: "externalService://api"
      inputs:
        query: string
      outputs:
        result: string
  reasoning:
    instructions: ->
      |Fetch data
    actions:
      fetch: @actions.fetch_data
        set @variables.x=@inputs.query
`);

    const inputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@inputs.query'
    );
    expect(inputsErrors).toHaveLength(1);
    expect(inputsErrors[0].message).toContain('cannot be used as a reference');
  });

  it('passes valid global scope references', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@utils.transition}
`);

    const utilsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@utils.transition'
    );
    expect(utilsErrors).toHaveLength(0);
  });

  it('passes valid @actions reference in reasoning', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    fetch_data:
      description: "Fetch data"
      target: "externalService://api"
  reasoning:
    instructions: ->
      |Fetch data
    actions:
      fetch: @actions.fetch_data
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('resolves @actions in reasoning instructions to reasoning.actions', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    rate_conversation:
      description: "Rate the conversation"
      target: "flow://rate_conversation"
      inputs:
        rating: number
      outputs:
        success: boolean
  reasoning:
    instructions: ->
      | Use {!@actions.store_rating} and {!@actions.validate_rating}
    actions:
      validate_rating: @actions.rate_conversation
        with rating=@variables.conversation_rating
      store_rating: @actions.rate_conversation
        with rating=@variables.conversation_rating
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('returns empty diagnostics for valid document', () => {
    const diagnostics = runLint(`
system:
  instructions: "Hello world"
config:
  description: "test"
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors).toHaveLength(0);
  });

  it('reports undefined reference inside template interpolation {!expr}', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
        |Hello {!@variables.nonexistent} world
    actions:
      check: @actions.check
`);

    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);
    expect(
      refErrors.some(d => d.message.includes("'nonexistent' is not defined"))
    ).toBe(true);
  });

  it('passes valid reference inside template interpolation {!expr}', () => {
    const diagnostics = runLint(`
variables:
  customer_name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
        |Hello {!@variables.customer_name}!
    actions:
      check: @actions.check
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in variables')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('global scope name does not shadow document-defined block (namespace collision)', () => {
    // "utils" is a global scope. If a document also defines something named "utils"
    // (which isn't possible via schema — utils is not a schema key), a global scope
    // reference like @utils.transition should still validate against the global scope.
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@utils.transition} and {!@utils.setVariables}
`);

    const utilsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        (d.data.referenceName as string).startsWith('@utils.')
    );
    expect(utilsErrors).toHaveLength(0);
  });

  it('global scope takes priority for non-schema namespaces', () => {
    // @utils is not a schema namespace, so it's resolved entirely via globalScopes.
    // Referencing a valid member should pass; an invalid one should error.
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@utils.transition} and {!@utils.bogus_member}
`);

    const validErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@utils.transition'
    );
    expect(validErrors).toHaveLength(0);

    const invalidErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@utils.bogus_member'
    );
    expect(invalidErrors).toHaveLength(1);
    expect(invalidErrors[0].message).toContain(
      "'bogus_member' is not defined in utils"
    );
  });

  it('nested colinear resolution: only innermost colinear block wins', () => {
    // If a reasoning action references @actions.outer, and outer itself has outputs,
    // @outputs.x should resolve against outer's outputs, not any parent.
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    outer:
      description: "Outer action"
      target: "ext://api"
      outputs:
        outer_result: string
  reasoning:
    instructions: ->
      |Do it
    actions:
      call_outer: @actions.outer
        set @variables.x=@outputs.outer_result
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.outer_result'
    );
    expect(outputsErrors).toHaveLength(0);
  });

  it('colinear resolution fails gracefully for nonexistent action target', () => {
    // @actions.nonexistent doesn't exist, so @outputs.x can't be resolved.
    // The system should NOT produce an undefined-reference error for @outputs.x
    // because the colinear target itself is already broken — it should skip
    // validation of outputs rather than double-reporting.
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      call: @actions.nonexistent
        set @variables.x=@outputs.some_field
`);

    // @actions.nonexistent should be flagged
    const actionErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@actions.nonexistent'
    );
    expect(actionErrors.length).toBeGreaterThanOrEqual(1);

    // @outputs.some_field should NOT be flagged since the colinear target is unresolvable
    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.some_field'
    );
    expect(outputsErrors).toHaveLength(0);
  });

  it('validates system_variables global scope members', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.user_input}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@system_variables.user_input'
    );
    expect(errors).toHaveLength(0);
  });

  it('validates @system_variables.current_modality', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.current_modality}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@system_variables.current_modality'
    );
    expect(errors).toHaveLength(0);
  });

  it('validates @system_variables.current_connection', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.current_connection}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@system_variables.current_connection'
    );
    expect(errors).toHaveLength(0);
  });

  it('validates @system_variables.user_id in instructions', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Session user: {!@system_variables.user_id}
`);
    expect(
      diagnostics.filter(d => d.code === 'undefined-reference')
    ).toHaveLength(0);
  });

  it('validates @system_variables.last_reply.interrupted', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.last_reply.interrupted}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.last_reply')
    );
    expect(errors).toHaveLength(0);
  });

  it('validates @system_variables.last_reply.interrupted_heard_text', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.last_reply.interrupted_heard_text}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.last_reply')
    );
    expect(errors).toHaveLength(0);
  });

  it('reports undefined nested @system_variables.last_reply member', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.last_reply.bogus}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@system_variables.last_reply.bogus'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "'bogus' is not defined in system_variables.last_reply"
    );
  });

  it('reports undefined system_variables member', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.nonexistent}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@system_variables.nonexistent'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "'nonexistent' is not defined in system_variables"
    );
  });

  it.skip('validates 3-level nested global scope members when declared', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Use {!@system_variables.nested.level2.level3}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.nested')
    );
    expect(errors.length).toBeGreaterThanOrEqual(0);
  });

  it('flags a bare @system_variables.uploaded_files reference', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |You have {!@system_variables.uploaded_files} attached.
`);

    // The namespace + member resolve, but the bare list reference is flagged
    // separately because it renders as `[<File>, <File>, ...]` at runtime.
    const undefined_ = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@system_variables.uploaded_files'
    );
    expect(undefined_).toHaveLength(0);

    const bareErrors = diagnostics.filter(
      d => d.code === 'bare-uploaded-files-reference'
    );
    expect(bareErrors).toHaveLength(1);
    expect(bareErrors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(bareErrors[0].message).toContain('list');
  });

  it('accepts len(@system_variables.uploaded_files)', () => {
    const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  label: "Main"
  before_reasoning:
    set @variables.count = len(@system_variables.uploaded_files)
`);
    const bareErrors = diagnostics.filter(
      d => d.code === 'bare-uploaded-files-reference'
    );
    expect(bareErrors).toHaveLength(0);
  });

  it('flags a bare @system_variables["uploaded_files"] bracket reference', () => {
    // The compiler treats `@system_variables["uploaded_files"]` and
    // `@system_variables.uploaded_files` as the same raw list, so the lint
    // gate has to catch the bracket form too.
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |You have {!@system_variables["uploaded_files"]} attached.
`);
    const bareErrors = diagnostics.filter(
      d => d.code === 'bare-uploaded-files-reference'
    );
    expect(bareErrors).toHaveLength(1);
    expect(bareErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts an indexed @system_variables["uploaded_files"][0] bracket reference', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |First: {!@system_variables["uploaded_files"][0].id}
`);
    const bareErrors = diagnostics.filter(
      d => d.code === 'bare-uploaded-files-reference'
    );
    expect(bareErrors).toHaveLength(0);
  });

  it('accepts len(@system_variables["uploaded_files"])', () => {
    const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  label: "Main"
  before_reasoning:
    set @variables.count = len(@system_variables["uploaded_files"])
`);
    const bareErrors = diagnostics.filter(
      d => d.code === 'bare-uploaded-files-reference'
    );
    expect(bareErrors).toHaveLength(0);
  });

  it('validates an indexed @system_variables.uploaded_files element field', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |First file id: {!@system_variables.uploaded_files[0].id}
`);

    // Element fields registered on the list variant (`id`, `file_url`,
    // `name`, `mime_type`) resolve; no diagnostic.
    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.uploaded_files')
    );
    expect(errors).toHaveLength(0);
  });

  it('validates a sliced @system_variables.uploaded_files element field', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |URLs: {!@system_variables.uploaded_files[0:3].file_url}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.uploaded_files')
    );
    expect(errors).toHaveLength(0);
  });

  it('flags a bogus element field on indexed @system_variables.uploaded_files', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Nope: {!@system_variables.uploaded_files[0].bogus_attr}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.uploaded_files')
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "'bogus_attr' is not defined on system_variables.uploaded_files[] elements"
    );
  });

  it('flags a bogus element field on sliced @system_variables.uploaded_files', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Nope: {!@system_variables.uploaded_files[0:3].bogus_attr}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.uploaded_files')
    );
    expect(errors).toHaveLength(1);
  });

  it('suggests a close match for a typo on @system_variables.uploaded_files element', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |URL: {!@system_variables.uploaded_files[0].file_urls}
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        typeof d.data?.referenceName === 'string' &&
        d.data.referenceName.startsWith('@system_variables.uploaded_files')
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].data?.suggestion).toBe('file_url');
  });
});

// ============================================================================
// createSchemaContext: global scope namespace collision guard
// ============================================================================

describe('createSchemaContext global scope collision', () => {
  it('throws when a global scope namespace collides with a schema namespace', () => {
    expect(() =>
      createSchemaContext({
        schema: { actions: CollectionBlock(NamedBlock('Action')) } as Record<
          string,
          FieldType
        >,
        aliases: {},
        globalScopes: {
          actions: new Set(['foo']),
        },
      })
    ).toThrow(
      /Global scope namespace 'actions' collides with an existing namespace/
    );
  });

  it('throws when a global scope namespace collides with an alias key', () => {
    expect(() =>
      createSchemaContext({
        schema: { topic: CollectionBlock(NamedBlock('Topic')) } as Record<
          string,
          FieldType
        >,
        aliases: { start_agent: 'subagent' },
        globalScopes: {
          start_agent: new Set(['foo']),
        },
      })
    ).toThrow(
      /Global scope namespace 'start_agent' collides with an existing namespace/
    );
  });

  it('throws when a global scope namespace collides with an alias value', () => {
    expect(() =>
      createSchemaContext({
        schema: {} as Record<string, FieldType>,
        aliases: { alt: 'canonical' },
        globalScopes: {
          canonical: new Set(['foo']),
        },
      })
    ).toThrow(
      /Global scope namespace 'canonical' collides with an existing namespace/
    );
  });
});

// ============================================================================
// createSchemaContext: capability namespace sets
// ============================================================================

describe('createSchemaContext capability namespaces', () => {
  it('collects invocationTarget block into invocationTargetNamespaces', () => {
    const InvokableBlock = NamedBlock(
      'Invokable',
      { label: StringValue },
      { capabilities: ['invocationTarget'] }
    );
    const ctx = createSchemaContext({
      schema: { tools: CollectionBlock(InvokableBlock) } as Record<
        string,
        FieldType
      >,
      aliases: {},
    });
    expect(ctx.invocationTargetNamespaces.has('tools')).toBe(true);
    expect(ctx.transitionTargetNamespaces.has('tools')).toBe(false);
  });

  it('collects invocationTarget+transitionTarget block into both sets', () => {
    const DualBlock = NamedBlock(
      'Dual',
      { label: StringValue },
      { capabilities: ['invocationTarget', 'transitionTarget'] }
    );
    const ctx = createSchemaContext({
      schema: { agents: CollectionBlock(DualBlock) } as Record<
        string,
        FieldType
      >,
      aliases: {},
    });
    expect(ctx.invocationTargetNamespaces.has('agents')).toBe(true);
    expect(ctx.transitionTargetNamespaces.has('agents')).toBe(true);
  });

  it('returns empty sets when no blocks have capabilities', () => {
    const PlainBlock = Block('Plain', { name: StringValue });
    const ctx = createSchemaContext({
      schema: { config: PlainBlock } as Record<string, FieldType>,
      aliases: {},
    });
    expect(ctx.invocationTargetNamespaces.size).toBe(0);
    expect(ctx.transitionTargetNamespaces.size).toBe(0);
  });

  it('collects capabilities from nested scoped blocks by field name', () => {
    const ActionBlock = NamedBlock(
      'Action',
      { target: StringValue },
      { scopeAlias: 'action', capabilities: ['invocationTarget'] }
    );
    const SubagentBlock = NamedBlock(
      'Topic',
      { actions: CollectionBlock(ActionBlock) },
      {
        scopeAlias: 'subagent',
        capabilities: ['invocationTarget', 'transitionTarget'],
      }
    );
    const ctx = createSchemaContext({
      schema: { topic: CollectionBlock(SubagentBlock) } as Record<
        string,
        FieldType
      >,
      aliases: {},
    });
    expect(ctx.invocationTargetNamespaces.has('topic')).toBe(true);
    expect(ctx.transitionTargetNamespaces.has('topic')).toBe(true);
    expect(ctx.invocationTargetNamespaces.has('actions')).toBe(true);
    expect(ctx.transitionTargetNamespaces.has('actions')).toBe(false);
  });

  it('AgentScript schema has expected capability namespaces', () => {
    expect(testSchemaCtx.invocationTargetNamespaces.has('subagent')).toBe(true);
    expect(testSchemaCtx.transitionTargetNamespaces.has('subagent')).toBe(true);
    expect(testSchemaCtx.invocationTargetNamespaces.has('actions')).toBe(true);
    expect(testSchemaCtx.invocationTargetNamespaces.has('config')).toBe(false);
    expect(testSchemaCtx.invocationTargetNamespaces.has('variables')).toBe(
      false
    );
    expect(testSchemaCtx.transitionTargetNamespaces.has('config')).toBe(false);
  });
});

// ============================================================================
// resolvedType constraint on colinear values
// ============================================================================

describe('resolvedType constraint', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('accepts @actions reference as valid invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  actions:
    Fetch:
      description: "fetch"
      target: "flow://Fetch"
  reasoning:
    instructions: ->
      |do it
    actions:
      fetch: @actions.Fetch
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(0);
  });

  it('rejects @config reference as invalid invocation target', () => {
    const diagnostics = runLint(`
config:
  description: "test agent"
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      bad: @config.description
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('config');
    expect(errors[0].message).toContain('not a valid invocation target');
  });

  it('accepts @topic reference as valid invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      go: @subagent.other
subagent other:
  description: "other topic"
  reasoning:
    instructions: ->
      |do other stuff
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(0);
  });

  it('rejects @variables reference as invalid invocation target', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      bad: @variables.name
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('variables');
    expect(errors[0].message).toContain('not a valid invocation target');
  });

  it('accepts @connected_subagent.X as valid invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      call_support: @connected_subagent.Support_Agent
connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support"
  description: "Support agent"
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts @utils.transition (global scope) without false positive', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      go: @utils.transition to @subagent.main
        description: "go there"
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(0);
  });

  // RED-GREEN: a global-scope member that carries no invocationTarget
  // capability (e.g. @system_variables.user_input, a string leaf) must be
  // rejected when used as an invocation target — previously silently skipped.
  it('rejects non-invokable global member as invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      bad: @system_variables.user_input
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('@system_variables.user_input');
    expect(errors[0].message).toContain('not a valid invocation target');
  });

  // P1: Nested capability validation — boolean leaf cannot be invoked
  it('rejects nested boolean global member as invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      bad: @system_variables.last_reply.interrupted
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      '@system_variables.last_reply.interrupted'
    );
    expect(errors[0].message).toContain('not a valid invocation target');
  });

  it('rejects bare identifier as invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      hello: world
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('@actions');
    expect(errors[0].message).toContain('@utils');
    expect(errors[0].message).toContain('Identifier');
  });

  it('rejects string literal as invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      hello: "world"
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('@actions');
    expect(errors[0].message).toContain('StringLiteral');
  });

  it('rejects ellipsis as invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      hello: ...
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('@actions');
    expect(errors[0].message).toContain('Ellipsis');
  });

  it('rejects lone @utils as invocation target', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      hello: @utils
`);
    const errors = diagnostics.filter(
      d => d.code === 'constraint-resolved-type'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('@actions');
    expect(errors[0].message).toContain('AtIdentifier');
  });
});

// ============================================================================
// Unused variable rule tests
// ============================================================================

describe('unusedVariableRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('reports unused variables', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
  age: mutable number
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(2);
    expect(unused.some(d => d.message.includes("'name'"))).toBe(true);
    expect(unused.some(d => d.message.includes("'age'"))).toBe(true);
  });

  it('does not report variables that are referenced', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.name
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });

  it('does not report variables assigned via @utils.setVariables', () => {
    const diagnostics = runLint(`
variables:
  artifacts: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @utils.setVariables
        with artifacts=...
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });

  it('does not report variables referenced only via spread', () => {
    const diagnostics = runLint(`
variables:
  artifacts: mutable list
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=[*@variables.artifacts]
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });

  it('reports only unused variables when some are referenced', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
  age: mutable number
  city: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.name
      update: @actions.update
        set @variables.city=@outputs.result
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].message).toContain("'age'");
  });

  it('marks unused variable diagnostics with Unnecessary tag', () => {
    const diagnostics = runLint(`
variables:
  unused_var: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].severity).toBe(DiagnosticSeverity.Information);
    expect(unused[0].tags).toContain(DiagnosticTag.Unnecessary);
  });

  it('diagnostic range covers the full variable declaration', () => {
    const diagnostics = runLint(`
variables:
  unused_var: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    const range = unused[0].range;
    // Range should cover the full declaration "unused_var: mutable string"
    expect(range.start.line).toBe(range.end.line);
    expect(range.end.character - range.start.character).toBe(
      'unused_var: mutable string'.length
    );
  });

  it('includes removalRange in diagnostic data for code actions', () => {
    const diagnostics = runLint(`
variables:
  unused_var: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].data).toBeDefined();
    expect(unused[0].data!.removalRange).toBeDefined();

    const removalRange = unused[0].data!.removalRange as {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    // removalRange matches the diagnostic range (both are the full declaration)
    expect(removalRange).toEqual(unused[0].range);
  });

  it('does not report when there are no variables', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });
});

// ============================================================================
// Integration: createLintEngine
// ============================================================================

describe('createLintEngine', () => {
  it('creates a working engine with defaults', () => {
    const engine = createLintEngine();

    const ast = parseDocument(`
system:
  instructions: "Hello"
`);
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    expect(Array.isArray(diagnostics)).toBe(true);
  });
});

// ============================================================================
// TypeMap analyzer tests
// ============================================================================

describe('typeMapAnalyzer', () => {
  it('has correct id', () => {
    expect(typeMapAnalyzer().id).toBe('type-map');
  });

  it('extracts variable types', () => {
    const ast = parseDocument(`
variables:
  name: mutable string
  age: mutable number
  verified: mutable boolean
`);

    const engine = new LintEngine({ passes: [typeMapAnalyzer()] });
    const { store } = engine.run(ast, testSchemaCtx);

    const typeMap = store.get(typeMapKey);
    expect(typeMap).toBeDefined();
    expect(typeMap!.variables.get('name')).toEqual({
      type: 'string',
      modifier: 'mutable',
    });
    expect(typeMap!.variables.get('age')).toEqual({
      type: 'number',
      modifier: 'mutable',
    });
    expect(typeMap!.variables.get('verified')).toEqual({
      type: 'boolean',
      modifier: 'mutable',
    });
  });

  it('extracts action input/output types', () => {
    const ast = parseDocument(`
subagent main:
  label: "Main"
  actions:
    fetch:
      description: "Fetch"
      inputs:
        query: string
        limit: number
      outputs:
        result: string
        count: number
      target: "flow://fetch"
  reasoning:
    instructions: ->
      |Do it
`);

    const engine = new LintEngine({ passes: [typeMapAnalyzer()] });
    const { store } = engine.run(ast, testSchemaCtx);

    const typeMap = store.get(typeMapKey);
    expect(typeMap).toBeDefined();

    const sig = typeMap!.actions.get('main')?.get('fetch');
    expect(sig).toBeDefined();
    expect(sig!.inputs.get('query')?.type).toBe('string');
    expect(sig!.inputs.get('limit')?.type).toBe('number');
    expect(sig!.outputs.get('result')?.type).toBe('string');
    expect(sig!.outputs.get('count')?.type).toBe('number');
  });

  it('detects default values on inputs', () => {
    const ast = parseDocument(`
subagent main:
  label: "Main"
  actions:
    fetch:
      description: "Fetch"
      inputs:
        query: string
        limit: number = 10
      outputs:
        result: string
      target: "flow://fetch"
  reasoning:
    instructions: ->
      |Do it
`);

    const engine = new LintEngine({ passes: [typeMapAnalyzer()] });
    const { store } = engine.run(ast, testSchemaCtx);

    const typeMap = store.get(typeMapKey);
    const sig = typeMap!.actions.get('main')?.get('fetch');
    expect(sig!.inputs.get('query')?.hasDefault).toBe(false);
    expect(sig!.inputs.get('limit')?.hasDefault).toBe(true);
  });
});

// ============================================================================
// Reasoning actions analyzer tests
// ============================================================================

describe('reasoningActionsAnalyzer', () => {
  it('has correct id', () => {
    expect(reasoningActionsAnalyzer().id).toBe('reasoning-actions');
  });

  it('stores resolved reasoning action entries', () => {
    const ast = parseDocument(`
subagent main:
  label: "Main"
  actions:
    send_code:
      description: "Send code"
      inputs:
        email: string
      outputs:
        verification_code: string
      target: "flow://send"
  reasoning:
    instructions: ->
      |Do it
    actions:
      check: @actions.send_code
        with email="test@test.com"
`);

    // reasoningActionsAnalyzer depends on typeMap, so include both
    const engine = new LintEngine({
      passes: [typeMapAnalyzer(), reasoningActionsAnalyzer()],
    });
    const { store } = engine.run(ast, testSchemaCtx);

    const entries = store.get(reasoningActionsKey);
    expect(entries).toBeDefined();
    expect(entries!.length).toBe(1);
    expect(entries![0].topicName).toBe('main');
    expect(entries![0].refActionName).toBe('send_code');
    expect(entries![0].sig.inputs.has('email')).toBe(true);
    expect(entries![0].sig.outputs.has('verification_code')).toBe(true);
  });

  it('reports error for reasoning action with no target reference', () => {
    const ast = parseDocument(`
subagent main:
  label: "Main"
  actions:
    send_code:
      description: "Send code"
      inputs:
        email: string
      outputs:
        verification_code: string
      target: "flow://send"
  reasoning:
    instructions: ->
      |Do it
    actions:
      Find_Products:
`);

    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);

    const errors = diagnostics.filter(
      d => d.code === 'missing-action-reference'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('missing a target reference');
  });

  it('does not report missing-action-reference for @utils.transition', () => {
    const ast = parseDocument(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      go: @utils.transition to @subagent.main
        description: "Go to main"
`);

    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);

    const errors = diagnostics.filter(
      d => d.code === 'missing-action-reference'
    );
    expect(errors).toHaveLength(0);
  });

  it('stores @utils.transition entries for downstream validation', () => {
    const ast = parseDocument(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      go: @utils.transition to @subagent.main
        set @variables.case_status = "Closed"
`);

    const engine = new LintEngine({
      passes: [typeMapAnalyzer(), reasoningActionsAnalyzer()],
    });
    const { store } = engine.run(ast, testSchemaCtx);

    const entries = store.get(transitionEntriesKey);
    expect(entries).toHaveLength(1);
    expect(entries?.[0].topicName).toBe('main');
    expect(
      entries?.[0].statements?.map(statement => statement.__kind).sort()
    ).toEqual(['SetClause', 'ToClause']);
  });

  it('does not report missing-action-reference for @utils.setVariables', () => {
    const ast = parseDocument(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update name"
        with name="test"
`);

    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);

    const errors = diagnostics.filter(
      d => d.code === 'missing-action-reference'
    );
    expect(errors).toHaveLength(0);
  });
});

// ============================================================================
// action-io rule tests
// ============================================================================

describe('actionIoRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  const BASE = `
variables:
  member_email: mutable string
  member_number: mutable string
  verification_code: mutable string
  is_valid: mutable boolean
subagent main:
  label: "Main"
  actions:
    send_code:
      description: "Send code"
      inputs:
        email: string
        member_number: string
      outputs:
        verification_code: string
      target: "flow://send"
  reasoning:
    instructions: ->
      |Do it
    actions:
`;

  it('reports unknown input with suggestion', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with emial=@variables.member_email
        with member_number=@variables.member_number
`
    );

    const errors = diagnostics.filter(d => d.code === 'action-unknown-input');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'emial'");
    expect(errors[0].message).toContain('send_code');
    expect(errors[0].data?.suggestion).toBe('email');
  });

  it('reports unknown output with suggestion', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@variables.member_email
        with member_number=@variables.member_number
        set @variables.verification_code=@outputs.verifiction_code
`
    );

    const errors = diagnostics.filter(d => d.code === 'action-unknown-output');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'verifiction_code'");
    expect(errors[0].data?.suggestion).toBe('verification_code');
  });

  it('reports missing required input on @actions.X as informational (LLM auto-fill)', () => {
    const required = BASE.replace(
      '        member_number: string\n',
      '        member_number: string\n          is_required: True\n'
    );
    const diagnostics = runLint(
      required +
        `      check: @actions.send_code
        with email=@variables.member_email
`
    );

    const notes = diagnostics.filter(d => d.code === 'action-missing-input');
    expect(notes).toHaveLength(1);
    expect(notes[0].severity).toBe(DiagnosticSeverity.Information);
    expect(notes[0].message).toContain("'member_number'");
    expect(notes[0].message).toContain('send_code');
    expect(notes[0].message).toContain('filled by the LLM');
  });

  it('does not report missing input when it has a default value', () => {
    const source = `
variables:
  query: mutable string
subagent main:
  label: "Main"
  actions:
    search:
      description: "Search"
      inputs:
        query: string
        limit: number = 10
      outputs:
        results: string
      target: "flow://search"
  reasoning:
    instructions: ->
      |Search
    actions:
      do_search: @actions.search
        with query=@variables.query
`;

    const diagnostics = runLint(source);
    const missing = diagnostics.filter(d => d.code === 'action-missing-input');
    expect(missing).toHaveLength(0);
  });

  it('does not report missing input when is_required is False', () => {
    const source = `
variables:
  city: mutable string
subagent main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup weather"
      inputs:
        city: string
          description: "City name"
          is_required: True
        coordinates: object
          description: "Optional coordinates"
          is_required: False
      outputs:
        temp: number
      target: "flow://lookup"
  reasoning:
    instructions: ->
      |Look up weather
    actions:
      do_lookup: @actions.lookup
        with city=@variables.city
        set @variables.temp = @outputs.temp
`;

    const diagnostics = runLint(source);
    const missing = diagnostics.filter(d => d.code === 'action-missing-input');
    expect(missing).toHaveLength(0);
  });

  it('treats only is_required: True inputs as required', () => {
    // Mix of three inputs: explicit is_required: True, explicit is_required:
    // False, and no is_required property at all. Only omitting the
    // explicit-True one produces a diagnostic, matching the compiled
    // `required` flag (unspecified compiles to not required).
    const source = `
variables:
  city: mutable string
subagent main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup weather"
      inputs:
        city: string
          is_required: True
        country: string
        coordinates: object
          is_required: False
      outputs:
        temp: number
      target: "flow://lookup"
  reasoning:
    instructions: ->
      |Look up weather
    actions:
      do_lookup: @actions.lookup
        set @variables.temp = @outputs.temp
`;

    const diagnostics = runLint(source);
    const missing = diagnostics.filter(d => d.code === 'action-missing-input');
    const names = missing.map(d => d.message);
    expect(names).toHaveLength(1);
    expect(names[0]).toContain("'city'");
    // @actions.X diagnostics are informational — the compiler auto-fills.
    expect(
      missing.every(d => d.severity === DiagnosticSeverity.Information)
    ).toBe(true);
  });

  it('passes valid inputs and outputs', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@variables.member_email
        with member_number=@variables.member_number
        set @variables.verification_code=@outputs.verification_code
`
    );

    const ioErrors = diagnostics.filter(
      d =>
        d.code === 'action-unknown-input' ||
        d.code === 'action-unknown-output' ||
        d.code === 'action-missing-input'
    );
    expect(ioErrors).toHaveLength(0);
  });

  it('skips non-@actions references', () => {
    const diagnostics = runLint(
      BASE +
        `      go: @utils.transition to @subagent.main
`
    );

    const ioErrors = diagnostics.filter(
      d =>
        d.code === 'action-unknown-input' ||
        d.code === 'action-unknown-output' ||
        d.code === 'action-missing-input'
    );
    expect(ioErrors).toHaveLength(0);
  });
});

// ============================================================================
// connected agent invocation IO validation
// ============================================================================

describe('connected agent invocation IO', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('reports unknown input on @connected_subagent.X with clause for connected subagent', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Order_Agent
        with nonexistent_param=@variables.val

connected_subagent Order_Agent:
  target: "agent://Order_Agent"
  label: "Order Agent"
  description: "Handles orders"
  inputs:
    order_id: string
`);

    const errors = diagnostics.filter(d => d.code === 'action-unknown-input');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'nonexistent_param'");
    expect(errors[0].message).toContain('Order_Agent');
  });

  it('reports missing required input on @connected_subagent.X as Error', () => {
    // Connected agents do not auto-fill, so missing required inputs remain
    // hard errors (unlike @actions.X which downgrades to Information).
    const diagnostics = runLint(`
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Order_Agent
        description: "Call the agent"

connected_subagent Order_Agent:
  target: "agent://Order_Agent"
  label: "Order Agent"
  description: "Handles orders"
  inputs:
    order_id: string
`);

    const errors = diagnostics.filter(d => d.code === 'action-missing-input');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('Missing required input');
    expect(errors[0].message).toContain("'order_id'");
    expect(errors[0].message).toContain('Order_Agent');
  });

  it('does not report missing input when definition has default', () => {
    const diagnostics = runLint(`
variables:
  session_id: linked string

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Order_Agent
        description: "Call the agent"

connected_subagent Order_Agent:
  target: "agent://Order_Agent"
  label: "Order Agent"
  description: "Handles orders"
  inputs:
    session_id: string = @variables.session_id
`);

    const errors = diagnostics.filter(d => d.code === 'action-missing-input');
    expect(errors).toHaveLength(0);
  });

  it('allows valid with clause matching connected agent inputs', () => {
    const diagnostics = runLint(`
variables:
  order_id: mutable string

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Order_Agent
        with order_id=@variables.order_id

connected_subagent Order_Agent:
  target: "agent://Order_Agent"
  label: "Order Agent"
  description: "Handles orders"
  inputs:
    order_id: string
`);

    const ioErrors = diagnostics.filter(
      d =>
        d.code === 'action-unknown-input' || d.code === 'action-missing-input'
    );
    expect(ioErrors).toHaveLength(0);
  });

  it('allows LLM-filled inputs with ellipsis', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Order_Agent
        with order_id=...

connected_subagent Order_Agent:
  target: "agent://Order_Agent"
  label: "Order Agent"
  description: "Handles orders"
  inputs:
    order_id: string
`);

    const ioErrors = diagnostics.filter(
      d =>
        d.code === 'action-unknown-input' || d.code === 'action-missing-input'
    );
    expect(ioErrors).toHaveLength(0);
  });

  it('resolves @outputs from the connected agent outputs line', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Support_Agent
        description: "Call support"
        set @variables.case_status = @outputs.caseStatus

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
  after_response:
    set @variables.case_status = @outputs.caseStatus
`);

    const outputErrors = diagnostics.filter(
      d =>
        d.code === 'action-unknown-output' ||
        d.code === 'undefined-reference' ||
        d.message.includes('caseStatus')
    );
    expect(outputErrors).toHaveLength(0);
  });

  it('reports an unknown connected-agent output', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Support_Agent
        description: "Call support"
        set @variables.case_status = @outputs.missing

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
`);

    const errors = diagnostics.filter(d => d.code === 'action-unknown-output');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'missing'");
  });

  it('reports an unknown output referenced from after_response', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
  after_response:
    set @variables.case_status = @outputs.missing
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' || d.code === 'action-unknown-output'
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some(d => d.message.includes('missing'))).toBe(true);
  });

  it('reports an output type that is not a type name', () => {
    for (const typeExpr of ['"string"', '5']) {
      const diagnostics = runLint(`
connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles support"
  outputs:
    caseStatus: ${typeExpr}
`);
      const errors = diagnostics.filter(
        d => d.code === 'connected-agent-output-missing-type'
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
      expect(errors[0].message).toContain(
        "Output 'caseStatus' is missing a type"
      );
    }
  });

  it('reports an unsupported output type', () => {
    for (const typeExpr of ['integer', 'long', 'time']) {
      const diagnostics = runLint(`
connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles support"
  outputs:
    caseCount: ${typeExpr}
`);
      const errors = diagnostics.filter(
        d => d.code === 'connected-agent-output-unsupported-type'
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
      expect(errors[0].message).toContain(`type: '${typeExpr}'`);
      expect(errors[0].message).toContain("output 'caseCount'");
    }
  });

  it('reports a type mismatch when a set target does not match outputs', () => {
    const diagnostics = runLint(`
variables:
  case_count: mutable number

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Support_Agent
        description: "Call support"
        set @variables.case_count = @outputs.caseStatus

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
`);

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("output 'caseStatus'");
    expect(warnings[0].message).toContain("'string'");
    expect(warnings[0].message).toContain("'number'");
  });

  it('reports a type mismatch for an after_response set target', () => {
    const diagnostics = runLint(`
variables:
  case_count: mutable number

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
  after_response:
    set @variables.case_count = @outputs.caseStatus
`);

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("output 'caseStatus'");
    expect(warnings[0].message).toContain("'string'");
    expect(warnings[0].message).toContain("'number'");
  });

  it('reports a type mismatch for an after_response set inside if', () => {
    const diagnostics = runLint(`
variables:
  case_count: mutable number

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
  after_response:
    if @variables.case_count == 0:
      set @variables.case_count = @outputs.caseStatus
`);

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("output 'caseStatus'");
    expect(warnings[0].message).toContain("'string'");
    expect(warnings[0].message).toContain("'number'");
  });

  it('accepts a datetime output assigned to a timestamp variable', () => {
    const diagnostics = runLint(`
variables:
  opened_at: mutable timestamp
  opened_ats: mutable list[timestamp]

start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  description: "Handles support"
  outputs:
    openedAt: datetime
    openedAts: list[datetime]
  after_response:
    set @variables.opened_at = @outputs.openedAt
    set @variables.opened_ats = @outputs.openedAts
`);

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(0);
  });

  it('connected agent with no inputs passes validation', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Route
    actions:
      call_agent: @connected_subagent.Simple_Agent
        description: "Call simple agent"

connected_subagent Simple_Agent:
  target: "agent://Simple_Agent"
  label: "Simple"
  description: "No inputs"
`);

    const ioErrors = diagnostics.filter(
      d =>
        d.code === 'action-unknown-input' || d.code === 'action-missing-input'
    );
    expect(ioErrors).toHaveLength(0);
  });
});

// ============================================================================
// connected-agent-target pass tests
// ============================================================================

// ============================================================================
// action-type-check rule tests
// ============================================================================

describe('actionTypeCheckRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  const BASE = `
variables:
  member_email: mutable string
  member_number: mutable string
  verification_code: mutable string
  is_valid: mutable boolean
subagent main:
  label: "Main"
  actions:
    send_code:
      description: "Send code"
      inputs:
        email: string
        member_number: string
      outputs:
        verification_code: string
        is_verified: boolean
      target: "flow://send"
  reasoning:
    instructions: ->
      |Do it
    actions:
`;

  it('reports type mismatch warning on with clause', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@variables.is_valid
        with member_number=@variables.member_number
`
    );

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(2); // Warning
    expect(warnings[0].message).toContain("input 'email'");
    expect(warnings[0].message).toContain("'string'");
    expect(warnings[0].message).toContain("'boolean'");
  });

  it('reports type mismatch warning on set clause', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@variables.member_email
        with member_number=@variables.member_number
        set @variables.is_valid=@outputs.verification_code
`
    );

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(2); // Warning
    expect(warnings[0].message).toContain("output 'verification_code'");
    expect(warnings[0].message).toContain("'string'");
    expect(warnings[0].message).toContain("'boolean'");
  });

  it('passes compatible types', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@variables.member_email
        with member_number=@variables.member_number
        set @variables.verification_code=@outputs.verification_code
`
    );

    const errors = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(errors).toHaveLength(0);
  });

  it('passes string literal for string input', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email="test@test.com"
        with member_number="12345"
`
    );

    const errors = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(errors).toHaveLength(0);
  });

  it('skips type check for unresolvable expressions', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@outputs.something
        with member_number=@variables.member_number
`
    );

    // @outputs.something is not resolvable to a type → skip, no type-mismatch
    const errors = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(errors).toHaveLength(0);
  });

  // RED-GREEN: typed global-scope members flow through type-mismatch checking.
  // @system_variables.last_reply.interrupted is declared `boolean`, so passing
  // it to a string-typed input must be reported.
  it('reports type mismatch for boolean global member into string input', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@system_variables.last_reply.interrupted
        with member_number=@variables.member_number
`
    );

    const warnings = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("input 'email'");
    expect(warnings[0].message).toContain("'string'");
    expect(warnings[0].message).toContain("'boolean'");
  });

  // GREEN half: the string-typed sibling member resolves to `string`, which is
  // compatible with the string input — no diagnostic.
  it('accepts string global member into string input', () => {
    const diagnostics = runLint(
      BASE +
        `      check: @actions.send_code
        with email=@system_variables.last_reply.interrupted_heard_text
        with member_number=@variables.member_number
`
    );

    const errors = diagnostics.filter(d => d.code === 'type-mismatch');
    expect(errors).toHaveLength(0);
  });
  describe('integer inputs with number literals', () => {
    function intInputWarnings(type: string, withLine: string): Diagnostic[] {
      const diagnostics = runLint(`
variables:
  ratio: mutable number
subagent main:
  label: "Main"
  actions:
    Retry:
      description: "Retry"
      target: "flow://retry"
      inputs:
        attemptNumber: ${type}
  reasoning:
    instructions: ->
      |Do it
    actions:
      retry: @actions.Retry
        ${withLine}
`);
      return diagnostics.filter(d => d.code === 'type-mismatch');
    }

    it.each(['integer', 'long'])(
      'accepts whole-number literals for %s input',
      type => {
        for (const literal of ['2', '0', '-2', '+2', '2.0']) {
          expect(
            intInputWarnings(type, `with attemptNumber = ${literal}`)
          ).toHaveLength(0);
        }
      }
    );

    it.each(['integer', 'long'])(
      'still warns for a fractional literal on %s input',
      type => {
        for (const literal of ['2.5', '-2.5']) {
          const warnings = intInputWarnings(
            type,
            `with attemptNumber = ${literal}`
          );
          expect(warnings).toHaveLength(1);
          expect(warnings[0].message).toContain("'number'");
        }
      }
    );

    it('still warns for a number variable on integer input', () => {
      expect(
        intInputWarnings('integer', 'with attemptNumber = @variables.ratio')
      ).toHaveLength(1);
    });

    it('still warns for a computed number on integer input', () => {
      expect(
        intInputWarnings('integer', 'with attemptNumber = 1 + 1')
      ).toHaveLength(1);
    });

    it('accepts any number literal for number input', () => {
      expect(
        intInputWarnings('number', 'with attemptNumber = 2.5')
      ).toHaveLength(0);
      expect(intInputWarnings('number', 'with attemptNumber = 2')).toHaveLength(
        0
      );
    });
  });
});

describe('variableDefaultTypeCheckRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  function wrap(variablesBlock: string): string {
    return `
variables:
${variablesBlock}
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
`;
  }

  // Positive cases
  it('flags string declared with number default', () => {
    const diagnostics = runLint(wrap(`  x: string = 42`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].code).toBe('variable-default-type-mismatch');
    expect(warnings[0].data?.target).toEqual({ type: 'variable', name: 'x' });
  });

  it('flags number declared with string default', () => {
    const diagnostics = runLint(wrap(`  n: number = "x"`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  it('flags boolean declared with number default', () => {
    const diagnostics = runLint(wrap(`  b: boolean = 1`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  it('flags string declared with boolean default', () => {
    const diagnostics = runLint(wrap(`  s: string = True`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  // Negative cases
  it('passes matching string default', () => {
    const diagnostics = runLint(wrap(`  x: string = "hello"`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes matching number default', () => {
    const diagnostics = runLint(wrap(`  n: number = 5`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes matching boolean default', () => {
    const diagnostics = runLint(wrap(`  b: boolean = True`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes matching default with mutable modifier', () => {
    const diagnostics = runLint(wrap(`  m: mutable string = "ok"`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes object wildcard against any literal', () => {
    const diagnostics = runLint(wrap(`  o: object = 42`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes when no default is provided', () => {
    const diagnostics = runLint(wrap(`  v: string`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('skips variable reference defaults', () => {
    const diagnostics = runLint(
      wrap(`  other: string = "seed"
  v: string = @variables.other`)
    );
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes template string into string', () => {
    const diagnostics = runLint(
      wrap(`  x: string = "seed"
  t: string = "hi {!@variables.x}"`)
    );
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  // Parameterized list types — a list literal is inferred as the bare `list`,
  // so `list[string]` must be treated as compatible with it (regression: the
  // rule previously string-compared `list[string]` against `list` and flagged
  // valid empty/populated list initializers).
  it('passes empty list literal into list[string]', () => {
    const diagnostics = runLint(wrap(`  items: mutable list[string] = []`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes populated list literal into list[string]', () => {
    const diagnostics = runLint(
      wrap(`  items: mutable list[string] = ["a", "b"]`)
    );
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('passes list literal into bare list', () => {
    const diagnostics = runLint(wrap(`  items: list = []`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('flags list literal into a non-list scalar type', () => {
    const diagnostics = runLint(wrap(`  s: string = []`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  // Signed numbers (`-1`) parse as a unary `-` on a number literal; the type
  // check still recognizes them as `number`.
  it('passes matching signed number default', () => {
    const diagnostics = runLint(wrap(`  n: number = -1`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(0);
  });

  it('flags string declared with signed number default', () => {
    const diagnostics = runLint(wrap(`  s: string = -1`));
    const warnings = diagnostics.filter(
      d => d.code === 'variable-default-type-mismatch'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });
});

// ============================================================================
// Diagnostic attachment to AST nodes
// ============================================================================

describe('lint diagnostics on AST nodes', () => {
  it('attaches undefined-reference diagnostics to AST nodes', () => {
    const ast = parseDocument(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.nonexistent
`);

    const engine = createLintEngine();
    engine.run(ast, testSchemaCtx);

    // collectDiagnostics walks __diagnostics on all nodes
    const collected = collectDiagnostics(ast);
    const refErrors = collected.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);
    expect(
      refErrors.some(d => d.message.includes("'nonexistent' is not defined"))
    ).toBe(true);
  });

  it('run() returns both parser and lint diagnostics from AST', () => {
    const ast = parseDocument(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      check: @actions.check
        with value=@variables.nonexistent
`);

    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);

    // Should include lint diagnostics collected from AST nodes
    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors.length).toBeGreaterThanOrEqual(1);
  });

  it('attaches action-io diagnostics to AST nodes', () => {
    const ast = parseDocument(`
variables:
  email: mutable string
subagent main:
  label: "Main"
  actions:
    send_code:
      description: "Send code"
      inputs:
        email: string
      outputs:
        code: string
      target: "flow://send"
  reasoning:
    instructions: ->
      |Do it
    actions:
      check: @actions.send_code
        with emial=@variables.email
`);

    const engine = createLintEngine();
    engine.run(ast, testSchemaCtx);

    const collected = collectDiagnostics(ast);
    const ioErrors = collected.filter(d => d.code === 'action-unknown-input');
    expect(ioErrors).toHaveLength(1);
    expect(ioErrors[0].message).toContain("'emial'");
  });
});

// ============================================================================
// Composite key validation (CollectionBlock entries)
// ============================================================================

describe('composite key validation', () => {
  it('reports error for composite key in actions', () => {
    const ast = parseDocument(`
subagent main:
  description: "Main"
  actions:
    Get_Order extra_id:
      description: "Retrieve order details"
      inputs:
        order_id: string
      outputs:
        result: string
`);
    const collected = collectDiagnostics(ast);
    const errors = collected.filter(d => d.code === 'composite-key');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('Get_Order extra_id');
  });

  it('reports error for composite key in inputs', () => {
    const ast = parseDocument(`
subagent main:
  description: "Main"
  actions:
    Get_Order:
      description: "Retrieve order details"
      inputs:
        order_data asdf: string
      outputs:
        result: string
`);
    const collected = collectDiagnostics(ast);
    const errors = collected.filter(d => d.code === 'composite-key');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('order_data asdf');
  });

  it('reports error for composite key in outputs', () => {
    const ast = parseDocument(`
subagent main:
  description: "Main"
  actions:
    Get_Order:
      description: "Retrieve order details"
      inputs:
        order_id: string
      outputs:
        result asdf: string
`);
    const collected = collectDiagnostics(ast);
    const errors = collected.filter(d => d.code === 'composite-key');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('result asdf');
  });

  it('does not report error for single-id keys', () => {
    const ast = parseDocument(`
subagent main:
  description: "Main"
  actions:
    Get_Order:
      description: "Retrieve order details"
      inputs:
        order_id: string
      outputs:
        result: string
`);
    const collected = collectDiagnostics(ast);
    const errors = collected.filter(d => d.code === 'composite-key');
    expect(errors).toHaveLength(0);
  });
});

// ============================================================================
// Stray statements (statements where only fields or entries belong)
// ============================================================================

describe('stray statements', () => {
  const summarize = (source: string) =>
    collectDiagnostics(parseDocument(source)).map(d => ({
      code: d.code,
      message: d.message,
      severity: d.severity,
      range: d.range,
    }));

  const at = (line: number, startCol: number, endCol: number) => ({
    start: { line, character: startCol },
    end: { line, character: endCol },
  });

  const warning = (message: string, range: Range) => ({
    code: 'stray-statement',
    message: `${message}. This statement is ignored.`,
    severity: DiagnosticSeverity.Warning,
    range,
  });

  // Puts `stray` at line 11, level with the reasoning action entries.
  const withStray = (stray: string) => `subagent main:
    description: "Main"
    actions:
        get_list:
            description: "Get list"
            target: "flow://get_list"
    reasoning:
        instructions: ->
            |Do it
        actions:
            list_it: @actions.get_list
${stray}
            other: @actions.get_list`;

  const cases = [
    {
      name: 'a when in a collection',
      source: withStray(
        '            when @connection.messaging\n                render: @response_formats.choices'
      ),
      expected: warning('Unexpected keyword `when`', at(11, 12, 16)),
    },
    {
      name: 'a multi-line template',
      source: withStray(
        '            | Help the customer.\n              Then stop.'
      ),
      expected: warning('Unexpected template `| Help the customer.`', {
        start: { line: 11, character: 12 },
        end: { line: 12, character: 24 },
      }),
    },
    {
      name: 'an available when in an action definition',
      source: `subagent main:
    description: "Main"
    actions:
        get_list:
            description: "Get list"
            available when @variables.x == 1
            target: "flow://get_list"`,
      expected: warning('Unexpected keyword `available when`', at(5, 12, 26)),
    },
    {
      name: 'a when directly under reasoning',
      source: `subagent main:
    description: "Main"
    reasoning:
        when @connection.messaging
            render: @response_formats.choices
        instructions: ->
            |Do it`,
      expected: warning('Unexpected keyword `when`', at(3, 8, 12)),
    },
    {
      name: 'a with below a comment',
      source: `subagent main:
    description: "Main"
    # about with
    with x = 1
    reasoning:
        instructions: ->
            |Do it`,
      expected: warning('Unexpected keyword `with`', at(3, 4, 8)),
    },
    {
      name: 'a with at the document root',
      source: `subagent a:
    description: "A"

with x = 1

subagent b:
    description: "B"`,
      expected: warning('Unexpected keyword `with`', at(3, 0, 4)),
    },
  ];

  it.each(cases)(
    'warns once on $name and keeps it in place',
    ({ source, expected }) => {
      expect(summarize(source)).toEqual([expected]);
      expect(emitDocument(parseDocument(source))).toBe(source);
    }
  );

  it('keeps a when indented between a block and its fields', () => {
    const source = `subagent main:
    description: "Main"
    reasoning:
            instructions: ->
                |Do it
          when @connection.messaging
              render: @response_formats.choices
            actions:
                list_it: @actions.get_list`;
    expect(summarize(source)).toEqual([
      warning('Unexpected keyword `when`', at(5, 10, 14)),
    ]);
    expect(emitDocument(parseDocument(source))).toContain(
      '\n    when @connection.messaging\n        render: @response_formats.choices'
    );
  });

  it('does not warn on a statement inside an ERROR', () => {
    // An orphaned `else:` is an ERROR holding the `set`: only the syntax error reports it.
    const { diagnostics } = parseWithDiagnostics(
      '        else:\n            set @variables.x = True',
      AgentScriptSchema
    );
    const codes = diagnostics.map(d => d.code);
    expect(codes).toContain('syntax-error');
    expect(codes).not.toContain('stray-statement');
  });

  it('does not warn on a when indented under a reasoning action', () => {
    const source = withStray(
      '                when @connection.messaging\n                    render: @response_formats.choices'
    );
    expect(summarize(source)).toEqual([]);
    expect(emitDocument(parseDocument(source))).toBe(source);
  });
});

// ============================================================================
// Required field pass
// ============================================================================

describe('requiredFieldPass', () => {
  it('emits diagnostic for missing required field in a Block', () => {
    const TestBlock = Block('TestBlock', {
      name: StringValue.describe('The name').required(),
      label: StringValue.describe('Optional label'),
    });
    const schema = { test: TestBlock };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Parse a document with only label (no name)
    const ast = parseWithSchema('test:\n  label: "hello"', schema);

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(1);
    expect(reqErrors[0].message).toBe("Missing required field 'name'");
    expect(reqErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('does not emit diagnostic when required field is present', () => {
    const TestBlock = Block('TestBlock', {
      name: StringValue.describe('The name').required(),
      label: StringValue.describe('Optional label'),
    });
    const schema = { test: TestBlock };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    const ast = parseWithSchema(
      'test:\n  name: "hello"\n  label: "world"',
      schema
    );

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(0);
  });

  it('does not emit diagnostic for optional (non-required) missing fields', () => {
    const TestBlock = Block('TestBlock', {
      name: StringValue.describe('Optional name'),
      label: StringValue.describe('Optional label'),
    });
    const schema = { test: TestBlock };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Empty block — neither field present, but neither is required
    const ast = parseWithSchema('test:\n  name: "x"', schema);

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(0);
  });

  it('checks required fields inside NamedBlock entries', () => {
    const TestNamed = NamedBlock('TestNamed', {
      target: StringValue.describe('Required target').required(),
      label: StringValue.describe('Optional label'),
    });
    const schema = { items: NamedCollectionBlock(TestNamed) };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Two entries: one with target, one without
    const ast = parseWithSchema(
      `items good_item:\n  target: "flow://x"\nitems bad_item:\n  label: "missing target"`,
      schema
    );

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(1);
    expect(reqErrors[0].message).toBe("Missing required field 'target'");
  });

  it('checks required fields in nested blocks', () => {
    const InnerBlock = Block('InnerBlock', {
      value: StringValue.describe('Required value').required(),
    });
    const OuterBlock = Block('OuterBlock', {
      inner: InnerBlock,
      name: StringValue,
    });
    const schema = { outer: OuterBlock };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Inner block present but missing 'value'
    const ast = parseWithSchema(
      'outer:\n  name: "test"\n  inner:\n    name: "wrong"',
      schema
    );

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(1);
    expect(reqErrors[0].message).toBe("Missing required field 'value'");
  });

  it('reports missing required root-level field', () => {
    const schema = {
      name: StringValue.describe('Required root name').required(),
      label: StringValue.describe('Optional label'),
    };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Only 'label' present, 'name' is missing at root level
    const ast = parseWithSchema('label: "hello"', schema);

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(1);
    expect(reqErrors[0].message).toBe("Missing required field 'name'");
  });

  it('checks required fields inside sequence items', () => {
    const StepBlock = Block('Step', {
      label: StringValue.describe('Required label').required(),
      description: StringValue.describe('Optional description'),
    });
    const schema = {
      test: Block('T', {
        steps: Sequence(StepBlock),
      }),
    };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Second step has no label — should be reported
    const ast = parseWithSchema(
      'test:\n  steps:\n    - label: "one"\n    - description: "missing label"',
      schema
    );

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(1);
    expect(reqErrors[0].message).toBe("Missing required field 'label'");
  });

  it('required metadata survives .extend()', () => {
    const BaseBlock = NamedBlock('BaseBlock', {
      target: StringValue.describe('Required target').required(),
    });
    const ExtendedBlock = BaseBlock.extend({
      extra: BooleanValue.describe('Extra field'),
    });
    const schema = { items: NamedCollectionBlock(ExtendedBlock) };
    const schemaCtx = createSchemaContext({
      schema: schema as Record<string, FieldType>,
      aliases: {},
    });

    // Entry without target
    const ast = parseWithSchema('items test_item:\n  extra: true', schema);

    const engine = new LintEngine({
      passes: [requiredFieldPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);

    const collected = collectDiagnostics(ast);
    const reqErrors = collected.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqErrors).toHaveLength(1);
    expect(reqErrors[0].message).toBe("Missing required field 'target'");
  });
});

// ============================================================================
// constraintValidationPass
// ============================================================================

describe('constraintValidationPass', () => {
  // Helper to run constraint validation on a custom schema + source
  function runConstraints(source: string, schema: Record<string, FieldType>) {
    const schemaCtx = createSchemaContext({ schema, aliases: {} });
    const ast = parseWithSchema(source, schema);
    const engine = new LintEngine({
      passes: [constraintValidationPass()],
    });
    engine.run(toAstRoot(ast), schemaCtx);
    return collectDiagnostics(ast);
  }

  // ---------- Number constraints ----------

  describe('number constraints', () => {
    it('reports value below minimum', () => {
      const schema = {
        test: Block('T', { priority: NumberValue.min(10) }),
      };
      const diags = runConstraints('test:\n  priority: 5', schema);
      const errors = diags.filter(d => d.code === 'constraint-minimum');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('>= 10');
      expect(errors[0].message).toContain('5');
    });

    it('reports value above maximum', () => {
      const schema = {
        test: Block('T', { priority: NumberValue.max(100) }),
      };
      const diags = runConstraints('test:\n  priority: 200', schema);
      const errors = diags.filter(d => d.code === 'constraint-maximum');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('<= 100');
    });

    it('passes value within range', () => {
      const schema = {
        test: Block('T', { priority: NumberValue.min(0).max(100) }),
      };
      const diags = runConstraints('test:\n  priority: 50', schema);
      const errors = diags.filter(
        d => typeof d.code === 'string' && d.code.startsWith('constraint-')
      );
      expect(errors).toHaveLength(0);
    });

    it('reports exclusiveMinimum violation', () => {
      const schema = {
        test: Block('T', { value: NumberValue.exclusiveMin(0) }),
      };
      const diags = runConstraints('test:\n  value: 0', schema);
      const errors = diags.filter(
        d => d.code === 'constraint-exclusive-minimum'
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('> 0');
    });

    it('reports exclusiveMaximum violation', () => {
      const schema = {
        test: Block('T', { value: NumberValue.exclusiveMax(1) }),
      };
      const diags = runConstraints('test:\n  value: 1', schema);
      const errors = diags.filter(
        d => d.code === 'constraint-exclusive-maximum'
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('< 1');
    });

    it('reports multipleOf violation', () => {
      const schema = {
        test: Block('T', { count: NumberValue.multipleOf(5) }),
      };
      const diags = runConstraints('test:\n  count: 7', schema);
      const errors = diags.filter(d => d.code === 'constraint-multiple-of');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('multiple of 5');
    });

    it('passes valid multipleOf', () => {
      const schema = {
        test: Block('T', { count: NumberValue.multipleOf(5) }),
      };
      const diags = runConstraints('test:\n  count: 15', schema);
      const errors = diags.filter(d => d.code === 'constraint-multiple-of');
      expect(errors).toHaveLength(0);
    });

    it.each(['"30"', 'True', '-5'])(
      'skips constraints for a value that failed its type check (%s)',
      value => {
        const schema = {
          test: Block('T', {
            value: NumberValue.exclusiveMin(0).min(1).multipleOf(1),
          }),
        };
        const diags = runConstraints(`test:\n  value: ${value}`, schema);
        expect(diags.map(d => d.code)).toEqual(['type-mismatch']);
      }
    );
  });

  // ---------- String constraints ----------

  describe('string constraints', () => {
    it('reports string below minLength', () => {
      const schema = {
        test: Block('T', { name: StringValue.minLength(3) }),
      };
      const diags = runConstraints('test:\n  name: "ab"', schema);
      const errors = diags.filter(d => d.code === 'constraint-min-length');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('at least 3');
    });

    it('reports string above maxLength', () => {
      const schema = {
        test: Block('T', { name: StringValue.maxLength(5) }),
      };
      const diags = runConstraints('test:\n  name: "toolong"', schema);
      const errors = diags.filter(d => d.code === 'constraint-max-length');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('at most 5');
    });

    it('reports pattern mismatch', () => {
      const schema = {
        test: Block('T', { code: StringValue.pattern(/^[A-Z]{3}$/) }),
      };
      const diags = runConstraints('test:\n  code: "abc"', schema);
      const errors = diags.filter(d => d.code === 'constraint-pattern');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('^[A-Z]{3}$');
    });

    it('passes valid pattern', () => {
      const schema = {
        test: Block('T', { code: StringValue.pattern(/^[A-Z]{3}$/) }),
      };
      const diags = runConstraints('test:\n  code: "ABC"', schema);
      const errors = diags.filter(d => d.code === 'constraint-pattern');
      expect(errors).toHaveLength(0);
    });

    it('skips string constraints for template expressions', () => {
      const schema = {
        test: Block('T', { name: StringValue.minLength(100) }),
      };
      // Template expressions are dynamic — can't validate at lint time
      const diags = runConstraints('test:\n  name: |hello world', schema);
      const errors = diags.filter(
        d => typeof d.code === 'string' && d.code.startsWith('constraint-')
      );
      expect(errors).toHaveLength(0);
    });
  });

  // ---------- Enum / const ----------

  describe('enum and const constraints', () => {
    it('reports value not in enum', () => {
      const schema = {
        test: Block('T', {
          status: StringValue.enum(['active', 'inactive']),
        }),
      };
      const diags = runConstraints('test:\n  status: "unknown"', schema);
      const errors = diags.filter(d => d.code === 'constraint-enum');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('"active"');
      expect(errors[0].message).toContain('"unknown"');
    });

    it('passes value in enum', () => {
      const schema = {
        test: Block('T', {
          status: StringValue.enum(['active', 'inactive']),
        }),
      };
      const diags = runConstraints('test:\n  status: "active"', schema);
      const errors = diags.filter(d => d.code === 'constraint-enum');
      expect(errors).toHaveLength(0);
    });

    it('reports const violation', () => {
      const schema = {
        test: Block('T', {
          enabled: BooleanValue.const(true),
        }),
      };
      const diags = runConstraints('test:\n  enabled: False', schema);
      const errors = diags.filter(d => d.code === 'constraint-const');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('true');
    });
  });

  // ---------- Sequence constraints ----------

  describe('sequence constraints', () => {
    it('reports too few sequence items', () => {
      const StepBlock = Block('Step', { label: StringValue });
      const schema = {
        test: Block('T', {
          steps: Sequence(StepBlock).minItems(2),
        }),
      };
      const diags = runConstraints(
        'test:\n  steps:\n    - label: "one"',
        schema
      );
      const errors = diags.filter(d => d.code === 'constraint-min-items');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('at least 2');
    });

    it('reports too many sequence items', () => {
      const StepBlock = Block('Step', { label: StringValue });
      const schema = {
        test: Block('T', {
          steps: Sequence(StepBlock).maxItems(1),
        }),
      };
      const diags = runConstraints(
        'test:\n  steps:\n    - label: "one"\n    - label: "two"',
        schema
      );
      const errors = diags.filter(d => d.code === 'constraint-max-items');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('at most 1');
    });

    it('passes valid item count', () => {
      const StepBlock = Block('Step', { label: StringValue });
      const schema = {
        test: Block('T', {
          steps: Sequence(StepBlock).minItems(1).maxItems(3),
        }),
      };
      const diags = runConstraints(
        'test:\n  steps:\n    - label: "one"\n    - label: "two"',
        schema
      );
      const errors = diags.filter(
        d => typeof d.code === 'string' && d.code.startsWith('constraint-')
      );
      expect(errors).toHaveLength(0);
    });
  });

  // ---------- Sequence item constraints ----------

  describe('sequence item constraints', () => {
    it('checks constraints on fields inside sequence items', () => {
      const StepBlock = Block('Step', {
        priority: NumberValue.min(1).max(10),
      });
      const schema = {
        test: Block('T', { steps: Sequence(StepBlock) }),
      };
      const diags = runConstraints(
        'test:\n  steps:\n    - priority: 0',
        schema
      );
      const errors = diags.filter(d => d.code === 'constraint-minimum');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('>= 1');
    });

    it('checks string constraints inside sequence items', () => {
      const ItemBlock = Block('Item', {
        name: StringValue.minLength(3),
      });
      const schema = {
        test: Block('T', { items: Sequence(ItemBlock) }),
      };
      const diags = runConstraints('test:\n  items:\n    - name: "ab"', schema);
      const errors = diags.filter(d => d.code === 'constraint-min-length');
      expect(errors).toHaveLength(1);
    });

    it('passes valid constraints in sequence items', () => {
      const StepBlock = Block('Step', {
        priority: NumberValue.min(1).max(10),
      });
      const schema = {
        test: Block('T', { steps: Sequence(StepBlock) }),
      };
      const diags = runConstraints(
        'test:\n  steps:\n    - priority: 5',
        schema
      );
      const errors = diags.filter(
        d => typeof d.code === 'string' && d.code.startsWith('constraint-')
      );
      expect(errors).toHaveLength(0);
    });
  });

  // ---------- Nested / NamedBlock / Variant ----------

  describe('nested and variant constraints', () => {
    it('checks constraints in nested blocks', () => {
      const InnerBlock = Block('Inner', {
        count: NumberValue.min(10),
      });
      const schema = {
        outer: Block('Outer', { inner: InnerBlock }),
      };
      const diags = runConstraints('outer:\n  inner:\n    count: 3', schema);
      const errors = diags.filter(d => d.code === 'constraint-minimum');
      expect(errors).toHaveLength(1);
    });

    it('checks constraints in NamedBlock entries', () => {
      const schema = {
        item: NamedCollectionBlock(
          NamedBlock('Item', {
            priority: NumberValue.min(1).max(10),
          })
        ),
      };
      const diags = runConstraints('item first:\n  priority: 0', schema);
      const errors = diags.filter(d => d.code === 'constraint-minimum');
      expect(errors).toHaveLength(1);
    });

    it('skips constraint validation for missing fields', () => {
      const schema = {
        test: Block('T', { count: NumberValue.min(0) }),
      };
      // count is not present — should not trigger constraint error
      const diags = runConstraints('test:\n  name: "x"', schema);
      const errors = diags.filter(
        d => typeof d.code === 'string' && d.code.startsWith('constraint-')
      );
      expect(errors).toHaveLength(0);
    });

    it('validates constraints in variant-specific fields', () => {
      const schema = {
        item: NamedCollectionBlock(
          NamedBlock('Item', { base: StringValue }).variant('special', {
            base: StringValue,
            priority: NumberValue.min(1).max(10),
          })
        ),
      };
      const diags = runConstraints(
        'item special:\n  base: "x"\n  priority: 0',
        schema
      );
      const errors = diags.filter(d => d.code === 'constraint-minimum');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('>= 1');
    });

    it('uses base schema for non-variant entries', () => {
      const schema = {
        item: NamedCollectionBlock(
          NamedBlock('Item', { base: StringValue }).variant('special', {
            base: StringValue,
            priority: NumberValue.min(1),
          })
        ),
      };
      // 'other' is not a variant name, so base schema applies (no 'priority' field)
      const diags = runConstraints('item other:\n  base: "x"', schema);
      const errors = diags.filter(
        d => typeof d.code === 'string' && d.code.startsWith('constraint-')
      );
      expect(errors).toHaveLength(0);
    });
  });
});

// ============================================================================
// Unreachable code pass tests
// ============================================================================

describe('unreachableCodePass', () => {
  function lintSource(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  function unreachableWarnings(source: string): Diagnostic[] {
    return lintSource(source).filter(d => d.code === 'unreachable-code');
  }

  it('reports unreachable template after transition as warning with Unnecessary tag', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      transition to @subagent.main
      | This is unreachable
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].tags).toContain(DiagnosticTag.Unnecessary);
    expect(warnings[0].message).toContain('transition');
  });

  it('reports multiple unreachable statements after transition', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      transition to @subagent.main
      | Unreachable 1
      | Unreachable 2
`);
    expect(warnings).toHaveLength(2);
  });

  it('does not report when transition is last statement', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      | Do something
      transition to @subagent.main
`);
    expect(warnings).toHaveLength(0);
  });

  it('does not report code after if-with-transition but no else', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      if @variables.x == "a":
        transition to @subagent.main
      | Reachable because else branch does not exist
`);
    expect(warnings).toHaveLength(0);
  });

  it('reports unreachable code after exhaustive if/else transitions', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      if @variables.x == "a":
        transition to @subagent.main
      else:
        transition to @subagent.main
      | Unreachable
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("'if' block");
  });

  it('reports unreachable code inside nested if body', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      if @variables.x == "a":
        transition to @subagent.main
        | Unreachable inside if body
      else:
        | Reachable
`);
    expect(warnings).toHaveLength(1);
  });

  it('does not flag code with no transitions', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      | Line 1
      | Line 2
      | Line 3
`);
    expect(warnings).toHaveLength(0);
  });

  it('does not flag a single template', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      | Just a template
`);
    expect(warnings).toHaveLength(0);
  });

  it('reports unreachable code after exhaustive if/else if/else transitions', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      if @variables.x == "a":
        transition to @subagent.main
      else if @variables.x == "b":
        transition to @subagent.main
      else:
        transition to @subagent.main
      | Unreachable after else if chain
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("'if' block");
  });

  it('does not flag code after if/else if without else', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      if @variables.x == "a":
        transition to @subagent.main
      else if @variables.x == "b":
        transition to @subagent.main
      | Reachable because there is no else branch
`);
    expect(warnings).toHaveLength(0);
  });

  it('flags back-to-back transitions (second is unreachable)', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      transition to @subagent.main
      transition to @subagent.main
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('transition');
  });

  it('reports unreachable code inside run body after transition', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      run @actions.fetch
        transition to @subagent.main
        | Unreachable inside run body
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('transition');
  });

  it('does not flag reachable code inside run body', () => {
    const warnings = unreachableWarnings(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      run @actions.fetch
        with user_id=@variables.id
        set @variables.result=@outputs.data
`);
    expect(warnings).toHaveLength(0);
  });

  it('reports unreachable directives in an unnamed workflow steps block', () => {
    const warnings = unreachableWarnings(`
workflow flow:
  description: "Flow"
  steps: ->
    transition to @subagent.main
    say "Unreachable"
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('transition');
  });

  it('reports unreachable directives in a named workflow step', () => {
    const warnings = unreachableWarnings(`
workflow flow:
  description: "Flow"
  step first: ->
    say "Reachable"
  step second: ->
    transition to @subagent.main
    say "Unreachable"
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].range.start.line).toBe(7);
    expect(warnings[0].message).toContain('transition');
  });

  it('reports unreachable directives after escalate in a named workflow step', () => {
    const warnings = unreachableWarnings(`
workflow flow:
  description: "Flow"
  step only: ->
    escalate
    say "Unreachable"
`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('escalate');
  });

  it('does not flag a named workflow step that ends with a transition', () => {
    const warnings = unreachableWarnings(`
workflow flow:
  description: "Flow"
  step only: ->
    say "Done"
    transition to @subagent.main
`);
    expect(warnings).toHaveLength(0);
  });
});

// ============================================================================
// Function call validation tests
// ============================================================================

describe('expressionValidationPass', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  function runLintWithOptions(
    source: string,
    options: Parameters<typeof expressionValidationPass>[0]
  ): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = new LintEngine({
      passes: [expressionValidationPass(options)],
      source: 'test',
    });
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('accepts valid len() function', () => {
    const diagnostics = runLint(`
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.items) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(0);
  });

  it('reports length() as unknown function with suggestion', () => {
    const diagnostics = runLint(`
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if length(@variables.items) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(1);
    expect(funcErrors[0].message).toContain("'length'");
    expect(funcErrors[0].message).toContain('not a recognized function');
    expect(funcErrors[0].message).toContain('len');
    expect(funcErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports completely unknown function', () => {
    const diagnostics = runLint(`
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if foo(@variables.items) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(1);
    expect(funcErrors[0].message).toContain("'foo'");
    expect(funcErrors[0].message).toContain('not a recognized function');
  });

  it('accepts len() in available when clause', () => {
    const diagnostics = runLint(`
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  actions:
    fetch:
      description: "Fetch"
      available when len(@variables.items) > 0
      target: "flow://test"
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(0);
  });

  it('accepts max() and min() functions', () => {
    // Guide: min/max accept multiple scalar arguments.
    const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if max(@variables.a, @variables.b) == 0:
      transition to @subagent.main
    if min(@variables.a, @variables.b) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(0);
  });

  it('reports minn() with suggestion for min', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if minn(@variables.a, @variables.a) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(1);
    expect(funcErrors[0].message).toContain("'minn'");
    expect(funcErrors[0].message).toContain("Did you mean 'min'");
  });

  it('reports namespace-function-call when call receiver is not a simple identifier', () => {
    const diagnostics = runLintWithOptions(
      `
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  reasoning:
    instructions: ->
      if @variables.items.append("x") == 0:
        | hello
`,
      { namespacedFunctions: { items: new Set(['append']) } }
    );
    const namespaceCallErrors = diagnostics.filter(
      d => d.code === 'namespace-function-call'
    );
    expect(namespaceCallErrors).toHaveLength(1);
    expect(namespaceCallErrors[0].message).toContain(
      'Namespace function calls are not permitted'
    );
    expect(namespaceCallErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports namespace-function-call for @namespace.foo(...) when the receiver is an @-reference', () => {
    const diagnostics = runLintWithOptions(
      `
variables:
  x: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if @not_a_declared_namespace.foo("x") == "":
      transition to @subagent.main
`,
      { namespacedFunctions: { not_a_declared_namespace: new Set(['foo']) } }
    );
    const namespaceCallErrors = diagnostics.filter(
      d => d.code === 'namespace-function-call'
    );
    expect(namespaceCallErrors).toHaveLength(1);
    expect(namespaceCallErrors[0].message).toContain(
      'Namespace function calls are not permitted'
    );
    expect(namespaceCallErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports * operator as unsupported', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if @variables.a * @variables.b == 0:
      transition to @subagent.main
`);
    const opErrors = diagnostics.filter(d => d.code === 'unsupported-operator');
    expect(opErrors).toHaveLength(1);
    expect(opErrors[0].message).toContain("'*'");
    expect(opErrors[0].message).toContain('not supported');
    expect(opErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports / operator as unsupported', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if @variables.a / @variables.b == 0:
      transition to @subagent.main
`);
    const opErrors = diagnostics.filter(d => d.code === 'unsupported-operator');
    expect(opErrors).toHaveLength(1);
    expect(opErrors[0].message).toContain("'/'");
  });

  it('accepts + and - operators', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if @variables.a + @variables.b == 0:
      transition to @subagent.main
    if @variables.a - @variables.b == 0:
      transition to @subagent.main
`);
    const opErrors = diagnostics.filter(d => d.code === 'unsupported-operator');
    expect(opErrors).toHaveLength(0);
  });

  it('validates nested function calls (function as argument)', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if len(max(@variables.a, @variables.b)) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(0);
  });

  it('reports unknown function nested inside valid function', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if len(foo(@variables.a)) == 0:
      transition to @subagent.main
`);
    const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
    expect(funcErrors).toHaveLength(1);
    expect(funcErrors[0].message).toContain("'foo'");
  });

  it('reports * in sub-expression combined with supported operators', () => {
    const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0
  c: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if @variables.a + @variables.b * @variables.c == 0:
      transition to @subagent.main
`);
    const opErrors = diagnostics.filter(d => d.code === 'unsupported-operator');
    expect(opErrors).toHaveLength(1);
    expect(opErrors[0].message).toContain("'*'");
  });

  it('reports slice directly on @system_variables', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |First: {!@system_variables[0:2]}
`);
    const sliceErrors = diagnostics.filter(
      d => d.code === 'unsupported-slice-target'
    );
    expect(sliceErrors).toHaveLength(1);
    expect(sliceErrors[0].message).toContain(
      '@system_variables.uploaded_files'
    );
    expect(sliceErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts slice on @system_variables.uploaded_files', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |First two: {!@system_variables.uploaded_files[0:2]}
`);
    const sliceErrors = diagnostics.filter(
      d => d.code === 'unsupported-slice-target'
    );
    expect(sliceErrors).toHaveLength(0);
  });

  it('accepts negative index and negative-bound slices on @system_variables.uploaded_files', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Last id: {!@system_variables.uploaded_files[-1].id}
      |Last three: {!@system_variables.uploaded_files[-3:].file_url}
      |All but last: {!@system_variables.uploaded_files[:-1].file_url}
      |Reversed: {!@system_variables.uploaded_files[::-1].file_url}
`);
    const sliceErrors = diagnostics.filter(
      d => d.code === 'unsupported-slice-target'
    );
    expect(sliceErrors).toHaveLength(0);
  });

  describe('configurable options', () => {
    it('accepts custom function via functions option', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if customFn(@variables.items) == 0:
      transition to @subagent.main
`,
        { functions: new Set([...BUILTIN_FUNCTIONS, 'customFn']) }
      );
      const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
      expect(funcErrors).toHaveLength(0);
    });

    it('rejects builtins when functions option replaces them entirely', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.items) == 0:
      transition to @subagent.main
`,
        { functions: new Set(['customOnly']) }
      );
      const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
      expect(funcErrors).toHaveLength(1);
      expect(funcErrors[0].message).toContain("'len'");
    });

    it('allows * operator when supportedOperators includes it', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if @variables.a * @variables.b == 0:
      transition to @subagent.main
`,
        {
          supportedOperators: new Set([
            '+',
            '-',
            '*',
            '==',
            '!=',
            '<',
            '>',
            '<=',
            '>=',
            'and',
            'or',
            'not',
            'in',
            'not in',
          ]),
        }
      );
      const opErrors = diagnostics.filter(
        d => d.code === 'unsupported-operator'
      );
      expect(opErrors).toHaveLength(0);
    });

    it('handles empty functions set (rejects all calls)', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.items) == 0:
      transition to @subagent.main
`,
        { functions: new Set() }
      );
      const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
      expect(funcErrors).toHaveLength(1);
    });

    it('accepts member calls when namespacedFunctions maps namespace to allowed functions', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  x: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if a2a.task("x") == "":
      transition to @subagent.main
`,
        {
          namespacedFunctions: {
            a2a: new Set(['task']),
          },
        }
      );
      const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
      expect(funcErrors).toHaveLength(0);
    });

    it('reports unknown-function when the namespace is not in the allowlist', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  x: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if other.task("x") == "":
      transition to @subagent.main
`,
        {
          namespacedFunctions: {
            a2a: new Set(['task']),
          },
        }
      );
      const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
      expect(funcErrors).toHaveLength(1);
      expect(funcErrors[0].message).toContain("'other'");
    });

    it('reports unknown-function when function is not allowed in the namespace', () => {
      const diagnostics = runLintWithOptions(
        `
variables:
  x: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if a2a.unknown_fn("x") == "":
      transition to @subagent.main
`,
        {
          namespacedFunctions: {
            a2a: new Set(['task', 'message']),
          },
        }
      );
      const funcErrors = diagnostics.filter(d => d.code === 'unknown-function');
      expect(funcErrors).toHaveLength(1);
      expect(funcErrors[0].message).toContain("'unknown_fn'");
      expect(funcErrors[0].message).toContain('a2a');
    });
  });

  describe('function arity', () => {
    it('accepts len() with exactly one argument', () => {
      const diagnostics = runLint(`
variables:
  items: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.items) == 0:
      transition to @subagent.main
`);
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(0);
    });

    it('reports function-argument-count when len() has two arguments', () => {
      const diagnostics = runLint(`
variables:
  a: mutable list[string] = []
  b: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.a, @variables.b) == 0:
      transition to @subagent.main
`);
      // (list vars keep the type check quiet; this asserts arity only)
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(1);
      expect(arityErrors[0].message).toContain("'len' expects exactly 1");
      expect(arityErrors[0].message).toContain('received 2');
      expect(arityErrors[0].severity).toBe(DiagnosticSeverity.Error);
    });

    it('accepts max()/min() with one or more arguments', () => {
      const diagnostics = runLint(`
variables:
  a: mutable list[number] = []
  b: mutable list[number] = []

subagent main:
  description: "test"
  before_reasoning:
    if max(@variables.a) == 0:
      transition to @subagent.main
    if min(@variables.a, @variables.b) == 0:
      transition to @subagent.main
`);
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(0);
    });

    it('reports function-argument-count when max()/min() have no arguments', () => {
      const diagnostics = runLint(`
subagent main:
  description: "test"
  before_reasoning:
    if max() == min():
      transition to @subagent.main
`);
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(2);
      expect(
        arityErrors.every(d => d.severity === DiagnosticSeverity.Error)
      ).toBe(true);
    });

    it.each(['lower', 'upper', 'to_json', 'from_json'])(
      'accepts %s() with exactly one argument',
      name => {
        const diagnostics = runLint(`
variables:
  text: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if ${name}(@variables.text) == "":
      transition to @subagent.main
`);
        const arityErrors = diagnostics.filter(
          d => d.code === 'function-argument-count'
        );
        expect(arityErrors).toHaveLength(0);
      }
    );

    it.each(['lower', 'upper', 'to_json', 'from_json'])(
      'reports function-argument-count when %s() has no arguments',
      name => {
        const diagnostics = runLint(`
subagent main:
  description: "test"
  before_reasoning:
    if ${name}() == "":
      transition to @subagent.main
`);
        const arityErrors = diagnostics.filter(
          d => d.code === 'function-argument-count'
        );
        expect(arityErrors).toHaveLength(1);
        expect(arityErrors[0].message).toContain(`'${name}' expects exactly 1`);
        expect(arityErrors[0].severity).toBe(DiagnosticSeverity.Error);
      }
    );

    it.each(['lower', 'upper', 'to_json', 'from_json'])(
      'reports function-argument-count when %s() has two arguments',
      name => {
        const diagnostics = runLint(`
variables:
  a: mutable string = ""
  b: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if ${name}(@variables.a, @variables.b) == "":
      transition to @subagent.main
`);
        const arityErrors = diagnostics.filter(
          d => d.code === 'function-argument-count'
        );
        expect(arityErrors).toHaveLength(1);
        expect(arityErrors[0].message).toContain(`'${name}' expects exactly 1`);
        expect(arityErrors[0].message).toContain('received 2');
      }
    );
  });

  describe('json_path', () => {
    it('accepts json_path with a 2-arg $-rooted literal selector', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, "$.items[0].name")) == 0:
      transition to @subagent.main
`);
      const relevant = diagnostics.filter(d =>
        [
          'unknown-function',
          'function-argument-count',
          'invalid-jsonpath',
        ].includes(d.code as string)
      );
      expect(relevant).toHaveLength(0);
    });

    it('accepts json_path with a 3-arg default', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, "$.items", "none")) == 0:
      transition to @subagent.main
`);
      const relevant = diagnostics.filter(d =>
        ['function-argument-count', 'invalid-jsonpath'].includes(
          d.code as string
        )
      );
      expect(relevant).toHaveLength(0);
    });

    it('accepts an escaped quoted-key selector', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if json_path(@variables.data, "$[\\"display.name\\"]") == "visible":
      transition to @subagent.main
`);
      const relevant = diagnostics.filter(d =>
        [
          'unknown-function',
          'function-argument-count',
          'invalid-jsonpath',
        ].includes(d.code as string)
      );
      expect(relevant).toHaveLength(0);
    });

    it('reports function-argument-count when json_path has one argument', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data)) == 0:
      transition to @subagent.main
`);
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(1);
      expect(arityErrors[0].message).toContain("'json_path' expects 2 to 3");
      expect(arityErrors[0].message).toContain('received 1');
      expect(arityErrors[0].severity).toBe(DiagnosticSeverity.Error);
    });

    it('reports function-argument-count when json_path has four arguments', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if json_path(@variables.data, "$.items", "none", "extra") == "none":
      transition to @subagent.main
`);
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(1);
      expect(arityErrors[0].message).toContain("'json_path' expects 2 to 3");
      expect(arityErrors[0].message).toContain('received 4');
      expect(arityErrors[0].severity).toBe(DiagnosticSeverity.Error);
    });

    it('reports invalid-jsonpath for a non-$-rooted selector', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, "foo.bar")) == 0:
      transition to @subagent.main
`);
      const errors = diagnostics.filter(d => d.code === 'invalid-jsonpath');
      expect(errors).toHaveLength(1);
      expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    });

    it('reports invalid-jsonpath for unbalanced brackets', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, "$[")) == 0:
      transition to @subagent.main
`);
      const errors = diagnostics.filter(d => d.code === 'invalid-jsonpath');
      expect(errors).toHaveLength(1);
    });

    it('does not speculate about a dynamic selector', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object
  path: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, @variables.path)) == 0:
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'jsonpath-dynamic-path')
      ).toHaveLength(0);
    });

    it('does not speculate about _-prefixed segments', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, "$._secret.value")) == 0:
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'jsonpath-private-segment')
      ).toHaveLength(0);
    });

    it('does not speculate about scalar comparison result shape', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if json_path(@variables.data, "$.name") == "foo":
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'jsonpath-result-is-list')
      ).toHaveLength(0);
    });

    it('lints json_path used inside a template instruction interpolation', () => {
      const diagnostics = runLint(`
variables:
  payload: mutable object

subagent main:
  description: "test"
  reasoning:
    instructions: ->
      |Value is {!json_path(@variables.payload)}
`);
      // Reached through the interpolation, so arity still fires (1 arg → 2-3).
      const arityErrors = diagnostics.filter(
        d => d.code === 'function-argument-count'
      );
      expect(arityErrors).toHaveLength(1);
      expect(arityErrors[0].message).toContain("'json_path' expects 2 to 3");
    });

    it('flags an invalid selector inside a template instruction interpolation', () => {
      const diagnostics = runLint(`
variables:
  payload: mutable object

subagent main:
  description: "test"
  reasoning:
    instructions: ->
      |Value is {!json_path(@variables.payload, "foo.bar")}
`);
      const jsonPathErrors = diagnostics.filter(
        d => d.code === 'invalid-jsonpath'
      );
      expect(jsonPathErrors).toHaveLength(1);
    });

    it('flags a wrong argument type inside a template instruction interpolation', () => {
      const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  description: "test"
  reasoning:
    instructions: ->
      |Value is {!json_path(@variables.count, "$.x")}
`);
      const typeWarnings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeWarnings).toHaveLength(1);
      expect(typeWarnings[0].message).toContain("'json_path'");
    });
  });

  describe('function argument types', () => {
    it('accepts json_path on an object variable', () => {
      const diagnostics = runLint(`
variables:
  payload: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if json_path(@variables.payload, "$.ready") == True:
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('warns when json_path targets a scalar (number) variable', () => {
      const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if json_path(@variables.count, "$.ready") == True:
      transition to @subagent.main
`);
      const typeWarnings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeWarnings).toHaveLength(1);
      expect(typeWarnings[0].severity).toBe(DiagnosticSeverity.Warning);
      expect(typeWarnings[0].message).toContain("'json_path'");
      expect(typeWarnings[0].message).toContain('an object or list');
    });

    it('accepts len() on a list, dict, object, or string (guide)', () => {
      const diagnostics = runLint(`
variables:
  items: mutable list[string] = []
  text: mutable string = ""
  bag: mutable object

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.items) == 0:
      transition to @subagent.main
    if len(@variables.text) == 0:
      transition to @subagent.main
    if len(@variables.bag) == 0:
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('warns when len() is applied to a scalar (number)', () => {
      const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if len(@variables.count) == 0:
      transition to @subagent.main
`);
      const typeWarnings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeWarnings).toHaveLength(1);
      expect(typeWarnings[0].severity).toBe(DiagnosticSeverity.Warning);
      expect(typeWarnings[0].message).toContain("'len'");
      expect(typeWarnings[0].message).toContain('a list, dict, or string');
    });

    it('accepts min()/max() with multiple scalar arguments (guide)', () => {
      const diagnostics = runLint(`
variables:
  a: mutable number = 0
  b: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if max(@variables.a, @variables.b) == 0:
      transition to @subagent.main
    if min(@variables.a, @variables.b) == 0:
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('accepts min()/max() with a single iterable (guide)', () => {
      const diagnostics = runLint(`
variables:
  values: mutable list[number] = []

subagent main:
  description: "test"
  before_reasoning:
    if max(@variables.values) == 0:
      transition to @subagent.main
    if min(@variables.values) == 0:
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('warns when min()/max() has a single scalar argument', () => {
      const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if max(@variables.count) == 0:
      transition to @subagent.main
    if min(@variables.count) == 0:
      transition to @subagent.main
`);
      const typeWarnings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeWarnings).toHaveLength(2);
      expect(
        typeWarnings.every(d => d.severity === DiagnosticSeverity.Warning)
      ).toBe(true);
      expect(
        typeWarnings.every(d => d.message.includes('single argument'))
      ).toBe(true);
    });

    it('does not warn when the argument type cannot be inferred (dynamic)', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object
  path: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if len(json_path(@variables.data, @variables.path)) == 0:
      transition to @subagent.main
`);
      // json_path's object arg is valid; its result (len's arg) infers null →
      // unchecked. Nothing is positively wrong, so no warning.
      const typeWarnings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeWarnings).toHaveLength(0);
    });

    it.each(['lower', 'upper', 'from_json'])(
      'accepts %s() on a string variable',
      name => {
        const diagnostics = runLint(`
variables:
  text: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if ${name}(@variables.text) == "":
      transition to @subagent.main
`);
        expect(
          diagnostics.filter(d => d.code === 'function-argument-type')
        ).toHaveLength(0);
      }
    );

    it.each(['lower', 'upper', 'from_json'])(
      'warns when %s() is applied to a scalar (number)',
      name => {
        const diagnostics = runLint(`
variables:
  count: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if ${name}(@variables.count) == "":
      transition to @subagent.main
`);
        const typeWarnings = diagnostics.filter(
          d => d.code === 'function-argument-type'
        );
        expect(typeWarnings).toHaveLength(1);
        expect(typeWarnings[0].severity).toBe(DiagnosticSeverity.Warning);
        expect(typeWarnings[0].message).toContain(`'${name}'`);
        expect(typeWarnings[0].message).toContain('a string');
      }
    );

    it('never warns for to_json() regardless of argument type', () => {
      const diagnostics = runLint(`
variables:
  data: mutable object
  items: mutable list[number] = []
  count: mutable number = 0
  text: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if to_json(@variables.data) == "":
      transition to @subagent.main
    if to_json(@variables.items) == "":
      transition to @subagent.main
    if to_json(@variables.count) == "":
      transition to @subagent.main
    if to_json(@variables.text) == "":
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('accepts concat() with string variables', () => {
      const diagnostics = runLint(`
variables:
  first: mutable string = ""
  last: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.first, @variables.last) == "":
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('errors when concat() receives a non-string (number) argument', () => {
      const diagnostics = runLint(`
variables:
  text: mutable string = ""
  count: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.text, @variables.count) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain("'concat'");
      expect(typeFindings[0].message).toContain('string arguments');
    });

    it('accepts a list[string] variable and a string sep keyword', () => {
      const diagnostics = runLint(`
variables:
  fragments: mutable list[string] = []
  separator: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.fragments, sep=@variables.separator) == "":
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('errors when concat() receives a non-string sep keyword', () => {
      const diagnostics = runLint(`
variables:
  separator: mutable number = 0

subagent main:
  description: "test"
  before_reasoning:
    if concat("a", sep=@variables.separator) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain('sep must be a string');
    });

    it('errors when concat() receives a list[number] variable', () => {
      const diagnostics = runLint(`
variables:
  fragments: mutable list[number] = []

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.fragments) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain('string arguments');
      expect(typeFindings[0].message).toContain("'list[number]'");
    });

    it('warns when concat() receives an unparameterized list variable', () => {
      const diagnostics = runLint(`
variables:
  fragments: mutable list

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.fragments) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Warning);
      expect(typeFindings[0].message).toContain('elements are strings');
    });

    it('accepts a list[string] variable directly (no diagnostic)', () => {
      const diagnostics = runLint(`
variables:
  fragments: mutable list[string] = []

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.fragments) == "":
      transition to @subagent.main
`);
      expect(
        diagnostics.filter(d => d.code === 'function-argument-type')
      ).toHaveLength(0);
    });

    it('warns when concat() receives a list literal', () => {
      const diagnostics = runLint(`
subagent main:
  description: "test"
  before_reasoning:
    if concat(["a", "b"]) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Warning);
      expect(typeFindings[0].message).toContain('elements are strings');
    });

    it('errors when concat() receives a literal None part', () => {
      const diagnostics = runLint(`
subagent main:
  description: "test"
  before_reasoning:
    if concat(None) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain('None');
    });

    it('errors when concat() receives None after a string part', () => {
      const diagnostics = runLint(`
subagent main:
  description: "test"
  before_reasoning:
    if concat("a", None) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain('None');
    });

    it('errors when concat() receives a literal None sep keyword', () => {
      const diagnostics = runLint(`
subagent main:
  description: "test"
  before_reasoning:
    if concat("a", sep=None) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain('sep must be a string');
    });

    it('errors when concat() receives a dict variable', () => {
      const diagnostics = runLint(`
variables:
  data: mutable dict = {}

subagent main:
  description: "test"
  before_reasoning:
    if concat(@variables.data) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Error);
      expect(typeFindings[0].message).toContain('string arguments');
    });

    it('warns when concat() receives an un-inferable json_path() call', () => {
      const diagnostics = runLint(`
variables:
  payload: mutable dict = {}

subagent main:
  description: "test"
  before_reasoning:
    if concat(json_path(@variables.payload, "$.x")) == "":
      transition to @subagent.main
`);
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(1);
      expect(typeFindings[0].severity).toBe(DiagnosticSeverity.Warning);
      expect(typeFindings[0].message).toContain('string or list of strings');
    });

    it('accepts a lower() call part (provably returns a string)', () => {
      const diagnostics = runLint(`
variables:
  text: mutable string = ""

subagent main:
  description: "test"
  before_reasoning:
    if concat(lower(@variables.text)) == "":
      transition to @subagent.main
`);
      // lower()/upper() always return a string, so a nested call is a valid
      // part with no diagnostic — unlike data-dependent calls (json_path).
      const typeFindings = diagnostics.filter(
        d => d.code === 'function-argument-type'
      );
      expect(typeFindings).toHaveLength(0);
    });
  });
});

// ============================================================================
// available-when-type-check rule tests
// ============================================================================

describe('availableWhenTypeCheckRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  const BASE = `
variables:
  verified: mutable boolean
  name: mutable string
  count: mutable number
  items: mutable list[string] = []
subagent main:
  label: "Main"
  actions:
    check:
      description: "Check"
      target: "flow://Check"
  reasoning:
    instructions: ->
      |Do something
    actions:
`;

  it('accepts boolean comparison in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @variables.verified == True
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts boolean literal in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when True
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts logical and/or in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @variables.verified == True and @variables.count > 0
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts not expression in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when not @variables.verified
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts boolean variable reference in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @variables.verified
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts unresolvable reference in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @outputs.some_flag
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts function call in available when (unknown return type)', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when len(@variables.items) > 0
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports string literal in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when "hello"
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('a string');
    expect(errors[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  it('reports number literal in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when 42
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('a number');
  });

  it('reports non-boolean variable reference in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @variables.name
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('string');
  });

  it('reports arithmetic expression in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @variables.count + 1
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('a number');
  });

  it('reports arithmetic with an unresolved operand in available when', () => {
    // `@outputs.some_flag` does not resolve to a type, but `+` is never boolean,
    // so it defaults to number and is still flagged as non-boolean.
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @outputs.some_flag + 1
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('a number');
  });

  it('reports list variable in available when (dialect-specific type)', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @variables.items
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'list[string]'");
  });

  // P2a: Nested global member type resolution — string leaf wrongly accepted
  it('reports nested string global member in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @system_variables.last_reply.interrupted_heard_text
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('string');
  });

  // P2a: Verify boolean nested member is accepted
  it('accepts nested boolean global member in available when', () => {
    const diagnostics = runLint(
      BASE +
        `      do_check: @actions.check
        available when @system_variables.last_reply.interrupted
`
    );
    const errors = diagnostics.filter(
      d => d.code === 'available-when-non-boolean'
    );
    expect(errors).toHaveLength(0);
  });
});

// ============================================================================
// set-variables-io rule tests
// ============================================================================

describe('setVariablesIoRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  function expectUnknownVariableErrors(
    diagnostics: Diagnostic[],
    count: number
  ): Diagnostic[] {
    const errors = diagnostics.filter(
      d => d.code === 'set-variables-unknown-variable'
    );
    expect(errors).toHaveLength(count);
    for (const error of errors) {
      expect(error.severity).toBe(DiagnosticSeverity.Error);
      expect(error.severity).toBe(1);
    }
    return errors;
  }

  it('reports error when with clause param is not a defined variable', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with name=...
        with ProductName=...
`);

    const errors = expectUnknownVariableErrors(diagnostics, 1);
    expect(errors[0].message).toContain("'ProductName'");
    expect(errors[0].message).toContain('not a defined variable');
    expect(errors[0].data?.target).toEqual({
      type: 'variable',
      name: 'ProductName',
    });
  });

  it('reports error with suggestion for typo in variable name', () => {
    const diagnostics = runLint(`
variables:
  account_name: mutable string
  product_name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with account_name=...
        with prodcut_name=...
`);

    const errors = expectUnknownVariableErrors(diagnostics, 1);
    expect(errors[0].message).toContain("'prodcut_name'");
    expect(errors[0].data?.suggestion).toBe('product_name');
  });

  it('does not report diagnostics for multiple mutable variables', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
  email: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with name=...
        with email=...
`);

    expectUnknownVariableErrors(diagnostics, 0);

    const immutableErrors = diagnostics.filter(
      d => d.code === 'set-variables-immutable-target'
    );
    expect(immutableErrors).toHaveLength(0);
  });

  it('reports error for linked variables', () => {
    const diagnostics = runLint(`
variables:
  context_val: linked string
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with name=...
        with context_val="test"
`);

    expectUnknownVariableErrors(diagnostics, 0);

    const immutableErrors = diagnostics.filter(
      d => d.code === 'set-variables-immutable-target'
    );
    expect(immutableErrors).toHaveLength(1);
    expect(immutableErrors[0].message).toContain("'context_val'");
    expect(immutableErrors[0].message).toContain('linked');
  });

  it('reports error for non-mutable variables (no modifier)', () => {
    const diagnostics = runLint(`
variables:
  name: string
  email: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with name="John"
        with email=...
`);

    const immutableErrors = diagnostics.filter(
      d => d.code === 'set-variables-immutable-target'
    );
    expect(immutableErrors).toHaveLength(1);
    expect(immutableErrors[0].message).toContain("'name'");
    expect(immutableErrors[0].message).toContain('non-mutable');
  });

  it('validates multiple setVariables actions in same topic', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
  email: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update_name: @utils.setVariables
        description: "Update name"
        with name=...
        with fake_var=...
      update_email: @utils.setVariables
        description: "Update email"
        with email=...
        with another_fake=...
`);

    const errors = expectUnknownVariableErrors(diagnostics, 2);
    expect(errors[0].message).toContain("'fake_var'");
    expect(errors[1].message).toContain("'another_fake'");
  });

  it('reports only unknown-variable for undefined params, not immutable-target', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
  context_val: linked string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with name=...
        with context_val="test"
        with nonexistent=...
`);

    const unknownErrors = expectUnknownVariableErrors(diagnostics, 1);
    expect(unknownErrors[0].message).toContain("'nonexistent'");

    const immutableErrors = diagnostics.filter(
      d => d.code === 'set-variables-immutable-target'
    );
    expect(immutableErrors).toHaveLength(1);
    expect(immutableErrors[0].message).toContain("'context_val'");
  });

  it('reports multiple undefined variables', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with FakeVar1=...
        with FakeVar2=...
        with name=...
`);

    expectUnknownVariableErrors(diagnostics, 2);
  });

  it('reports error for direct assignment to undefined variable', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
        with name="John"
        with status="active"
`);

    const errors = expectUnknownVariableErrors(diagnostics, 1);
    expect(errors[0].message).toContain("'status'");
  });
});

// ============================================================================
// renderRulesRule tests
// ============================================================================

describe('renderRulesRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  const BASE = `
subagent main:
  label: "Main"
  actions:
    get_list:
      description: "Get list"
      inputs:
        location: string
      outputs:
        items: string
      target: "flow://get_list"
  reasoning:
    instructions: ->
      |Do it
    actions:
`;

  it('accepts render: and show_and_return: nested inside a when @connection block', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d =>
        d.code === 'render-outside-when' ||
        d.code === 'show-and-return-outside-render' ||
        d.code === 'render-rule-empty-when' ||
        d.code === 'render-rule-multiple-render' ||
        d.code === 'render-rule-multiple-show-and-return' ||
        d.code === 'when-non-connection-ref'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts render: without a nested show_and_return:', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d =>
        d.code === 'render-outside-when' ||
        d.code === 'show-and-return-outside-render' ||
        d.code === 'render-rule-empty-when' ||
        d.code === 'render-rule-multiple-render' ||
        d.code === 'when-non-connection-ref'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports render-outside-when when render: is a sibling of the action', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(d => d.code === 'render-outside-when');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('render');
    expect(errors[0].message).toContain('when @connection');
  });

  it('reports render-outside-when even when the action target is an unresolved @connected_subagent.X', () => {
    // Regression: placement is validated by walking the tree, not by the
    // reasoning-action entries, so a stray render: is still caught even though
    // the connected subagent is never declared (its signature never resolves,
    // dropping it from the reasoning-action entry list).
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |do it
    actions:
      call_support: @connected_subagent.Undeclared_Agent
        render: @response_formats.choices
`);

    const errors = diagnostics.filter(d => d.code === 'render-outside-when');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('render');
    expect(errors[0].message).toContain('when @connection');
  });

  it('reports show-and-return-outside-render when show_and_return: is a sibling of the action', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'show-and-return-outside-render'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'show_and_return:'");
    expect(errors[0].message).toContain('render:');
  });

  it('reports show-and-return-outside-render when show_and_return: is a sibling of render: (unnested)', () => {
    // Sibling show_and_return: — parses as a statement in the WhenStatement
    // body, not inside RenderStatement.body. Should error.
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
          show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'show-and-return-outside-render'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports render-rule-empty-when as an error when a when block has no render:', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.xyz
`
    );

    const errors = diagnostics.filter(d => d.code === 'render-rule-empty-when');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("requires a 'render:' statement");
  });

  it('reports render-rule-multiple-render when a when block has more than one render:', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
          render: @response_formats.other
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-multiple-render'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("Only one 'render:'");
  });

  it('flags every extra render: past the first', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.a
          render: @response_formats.b
          render: @response_formats.c
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-multiple-render'
    );
    expect(errors).toHaveLength(2);
  });

  it('reports render-rule-multiple-show-and-return when a render body has more than one show_and_return:', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
            show_and_return: False
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-multiple-show-and-return'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts with bindings and show_and_return: together in a render body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            with items = "x"
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-statement'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports render-rule-unsupported-statement for an if inside a render body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            if @variables.location:
              show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-statement'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'if'");
    expect(errors[0].message).toContain('render');
  });

  it('reports render-rule-unsupported-statement for a set inside a render body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            set @variables.location = "x"
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-statement'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'set'");
  });

  it('flags every unsupported statement in a render body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            escalate
            set @variables.location = "x"
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-statement'
    );
    expect(errors).toHaveLength(2);
  });

  it('reports render-rule-unsupported-when-statement for a set sibling of render:', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
          set @variables.location = "x"
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-when-statement'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'set'");
    expect(errors[0].message).toContain('when @connection');
  });

  it('reports render-rule-unsupported-when-statement for a mis-indented with under when', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
          with items = "x"
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-when-statement'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'with'");
  });

  it('does not report render-rule-unsupported-when-statement for a valid render:/show_and_return: block', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            with items = "x"
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-unsupported-when-statement'
    );
    expect(errors).toHaveLength(0);
  });

  it('does not double-report a stray show_and_return: under when (only show-and-return-outside-render)', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
          show_and_return: True
`
    );

    expect(
      diagnostics.filter(
        d => d.code === 'render-rule-unsupported-when-statement'
      )
    ).toHaveLength(0);
    expect(
      diagnostics.filter(d => d.code === 'show-and-return-outside-render')
    ).toHaveLength(1);
  });

  it('reports when-non-connection-ref when when block references @actions', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @actions.get_list
          render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'when-non-connection-ref'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'@connection.<connection>'");
  });

  it('reports when-non-connection-ref when when block references a bare identifier', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when messaging
          render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'when-non-connection-ref'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts multiple when @connection blocks on the same action', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
        when @connection.ecv2
          render: @response_formats.LWC_Test1
            show_and_return: False
`
    );

    const errors = diagnostics.filter(
      d =>
        d.code === 'render-outside-when' ||
        d.code === 'show-and-return-outside-render' ||
        d.code === 'render-rule-multiple-render' ||
        d.code === 'render-rule-duplicate-connection' ||
        d.code === 'when-non-connection-ref'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports render-rule-duplicate-connection when two when blocks target the same connection', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
        when @connection.messaging
          render: @response_formats.LWC_Test1
            show_and_return: False
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-duplicate-connection'
    );
    // Only the second (duplicate) block is flagged; the first stays valid.
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('messaging');
  });

  it('reports render-rule-duplicate-connection once per extra block (three blocks, same connection)', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
        when @connection.messaging
          render: @response_formats.LWC_Test1
        when @connection.messaging
          render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-duplicate-connection'
    );
    // First block valid; second and third flagged.
    expect(errors).toHaveLength(2);
  });

  it('still validates a duplicate when block — reports the duplicate AND its independent render error', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
        when @connection.messaging
          render: @variables.foo
`
    );

    // The duplicate block is flagged...
    const dup = diagnostics.filter(
      d => d.code === 'render-rule-duplicate-connection'
    );
    expect(dup).toHaveLength(1);
    // ...and its independent malformed render: is NOT concealed by the
    // duplicate diagnostic.
    const badRef = diagnostics.filter(
      d => d.code === 'render-rule-invalid-format-ref'
    );
    expect(badRef).toHaveLength(1);
  });

  it('accepts render: @response_formats.json (built-in reserved name)', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.json
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d =>
        d.code === 'render-rule-invalid-format-ref' ||
        d.code === 'render-rule-format-not-in-connection'
    );
    expect(errors).toHaveLength(0);
  });

  it('accepts longform render: @connection.<name>.response_formats.<n>', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @connection.messaging.response_formats.choices
            show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d =>
        d.code === 'render-rule-invalid-format-ref' ||
        d.code === 'render-rule-format-connection-mismatch' ||
        d.code === 'render-rule-format-not-in-connection'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports render-rule-format-connection-mismatch when longform ref targets a different connection', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @connection.slack.response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-format-connection-mismatch'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('choices');
    expect(errors[0].message).toContain('messaging');
  });

  it('reports render-rule-invalid-format-ref for a two-level chain that is neither shortform nor longform', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @connection.messaging.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-invalid-format-ref'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports render-rule-invalid-format-ref when render: value is a number literal', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: 42
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-invalid-format-ref'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('@response_formats');
  });

  it('reports render-rule-invalid-format-ref when render: references a non-format namespace', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @variables.location
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-invalid-format-ref'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports render-rule-show-and-return-not-bool when show_and_return: is a string literal', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: "yes"
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-show-and-return-not-bool'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'show_and_return:'");
    expect(errors[0].message).toContain('boolean');
  });

  it('reports render-rule-show-and-return-not-bool when show_and_return: is a number literal', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: 1
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-show-and-return-not-bool'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports render-rule-show-and-return-not-bool when show_and_return: references a variable', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: @variables.location
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-show-and-return-not-bool'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts show_and_return: True and show_and_return: False without diagnostic', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
        when @connection.ecv2
          render: @response_formats.other
            show_and_return: False
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'render-rule-show-and-return-not-bool'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports render-outside-when for a render: nested inside an if body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            if True:
              render: @response_formats.other
`
    );

    const errors = diagnostics.filter(d => d.code === 'render-outside-when');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports show-and-return-outside-render for a show_and_return: nested inside an if body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          render: @response_formats.choices
            if True:
              show_and_return: True
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'show-and-return-outside-render'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports when-connection-outside-action when when @connection appears inside an if body', () => {
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        if True:
          when @connection.messaging
            render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'when-connection-outside-action'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports when-connection-outside-action for a when nested inside another when', () => {
    // A when must sit directly in the reasoning action body — nesting one when
    // inside another is not a valid location for the inner when.
    const diagnostics = runLint(
      BASE +
        `      list_it: @actions.get_list
        with location=@variables.location
        when @connection.messaging
          when @connection.messaging
            render: @response_formats.choices
`
    );

    const errors = diagnostics.filter(
      d => d.code === 'when-connection-outside-action'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });
});

describe('when-non-action-binding', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  const RENDER_BODY = `        when @connection.messaging
          render: @response_formats.choices
            show_and_return: True
`;

  it('accepts render rules on an @actions.X binding', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  actions:
    get_list:
      description: "Get list"
      target: "flow://get_list"
  reasoning:
    instructions: ->
      |Do it
    actions:
      list_it: @actions.get_list
${RENDER_BODY}`);
    const errors = diagnostics.filter(
      d => d.code === 'when-non-action-binding'
    );
    expect(errors).toHaveLength(0);
  });

  it('does not flag render rules on an undefined @actions.X binding', () => {
    // The binding is still an @actions reference (the missing action is
    // reported elsewhere), so render rules remain valid here.
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      list_it: @actions.does_not_exist
${RENDER_BODY}`);
    const errors = diagnostics.filter(
      d => d.code === 'when-non-action-binding'
    );
    expect(errors).toHaveLength(0);
  });

  it('rejects render rules on an @utils.transition binding', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      go: @utils.transition to @subagent.main
${RENDER_BODY}`);
    const errors = diagnostics.filter(
      d => d.code === 'when-non-action-binding'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'@actions.<name>'");
    // Anchored to the `when @connection.X` header line: a single-line range
    // covering the clause, not the whole multi-line block (so the editor
    // squiggle lands on the disallowed `when`, not its body).
    expect(errors[0].range.start.line).toBe(errors[0].range.end.line);
  });

  it('reports only when-non-action-binding, no render-rule-* codes, on an @utils.transition binding', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      go: @utils.transition to @subagent.main
        when @connection.messaging
          render: @variables.nope
`);
    const codes = diagnostics.map(d => d.code ?? '');
    expect(codes).toContain('when-non-action-binding');
    expect(codes.filter(code => code.startsWith('render-rule-'))).toEqual([]);
  });

  it('rejects render rules on an @utils.setVariables binding', () => {
    const diagnostics = runLint(`
variables:
  done: mutable boolean
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      cap: @utils.setVariables
${RENDER_BODY}`);
    const errors = diagnostics.filter(
      d => d.code === 'when-non-action-binding'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('rejects render rules on an @connected_subagent.X binding', () => {
    const diagnostics = runLint(`
start_agent main:
  description: "test"
  reasoning:
    instructions: ->
      |Do it
    actions:
      call_support: @connected_subagent.Support_Agent
${RENDER_BODY}connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support"
  description: "Support agent"
`);
    const errors = diagnostics.filter(
      d => d.code === 'when-non-action-binding'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });
});

describe('transitionIgnoredStatementsRule hand-off cases', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('errors when a hand-off set reads @outputs', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string

start_agent Main:
  description: "Main topic"
  reasoning:
    instructions: ->
      | Route requests
    actions:
      transfer: @utils.transition to @connected_subagent.Support_Agent
        description: "Transfer to support"
        set @variables.case_status = @outputs.caseStatus

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
`);

    const errors = diagnostics.filter(
      d => d.code === 'handoff-set-reads-outputs'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('after_response');
    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(0);
  });

  it('errors when a hand-off set nested in if reads @outputs', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string

start_agent Main:
  description: "Main topic"
  reasoning:
    instructions: ->
      | Route requests
    actions:
      transfer: @utils.transition to @connected_subagent.Support_Agent
        description: "Transfer to support"
        if @variables.case_status == "open":
          set @variables.case_status = @outputs.caseStatus

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles support"
  outputs:
    caseStatus: string
`);

    const errors = diagnostics.filter(
      d => d.code === 'handoff-set-reads-outputs'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(0);
  });

  it('allows a set that reads @outputs on a transition to a subagent', () => {
    const diagnostics = runLint(`
variables:
  x: mutable string

start_agent Main:
  description: "Main topic"
  reasoning:
    instructions: ->
      | Route requests
    actions:
      go: @utils.transition to @subagent.Wrap_Up
        set @variables.x = @outputs.y

subagent Wrap_Up:
  label: "Wrap up"
  description: "Wrap up"
  reasoning:
    instructions: ->
      | Done
`);

    const errors = diagnostics.filter(
      d => d.code === 'handoff-set-reads-outputs'
    );
    expect(errors).toHaveLength(0);
    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(1);
  });

  it('treats @outputs in a direct run body as the run output', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string

start_agent Main:
  description: "Main topic"
  actions:
    lookup_status:
      description: "Look up a status"
      target: "flow://Lookup_Status"
      outputs:
        result: string
  reasoning:
    instructions: ->
      | Route requests
    actions:
      transfer: @utils.transition to @connected_subagent.Support_Agent
        run @actions.lookup_status
          set @variables.case_status = @outputs.result

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles support"
`);

    expect(
      diagnostics.filter(d => d.code === 'handoff-set-reads-outputs')
    ).toHaveLength(0);
    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(1);
  });

  it('treats @outputs in an if-nested run body as the run output', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string
  should_lookup: mutable boolean

start_agent Main:
  description: "Main topic"
  actions:
    lookup_status:
      description: "Look up a status"
      target: "flow://Lookup_Status"
      outputs:
        result: string
  reasoning:
    instructions: ->
      | Route requests
    actions:
      transfer: @utils.transition to @connected_subagent.Support_Agent
        if @variables.should_lookup:
          run @actions.lookup_status
            set @variables.case_status = @outputs.result

connected_subagent Support_Agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles support"
`);

    expect(
      diagnostics.filter(d => d.code === 'handoff-set-reads-outputs')
    ).toHaveLength(0);
    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(1);
  });
});

describe('render rules: which reasoning actions are checked', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('reports render-rule-invalid-format-ref on an @actions.X binding to an undefined action', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      list_it: @actions.does_not_exist
        when @connection.messaging
          render: @variables.nope
`);
    expect(diagnostics.map(d => d.code)).toContain(
      'render-rule-invalid-format-ref'
    );
  });
});

describe('setVariablesChainingRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('errors when @utils.setVariables has a transition to clause', () => {
    const diagnostics = runLint(`
variables:
  user_name: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      capture_name: @utils.setVariables
        with user_name=...
        transition to done
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    const chained = diagnostics.filter(
      d => d.code === 'set-variables-chained-action'
    );
    expect(chained).toHaveLength(1);
    expect(chained[0].severity).toBe(DiagnosticSeverity.Error);
    expect(chained[0].message).toContain("'transition to'");
    expect(chained[0].message).toContain('will be ignored at runtime');
  });

  it('errors when @utils.setVariables has a run clause with a child action', () => {
    const diagnostics = runLint(`
variables:
  user_name: mutable string
subagent main:
  label: "Main"
  actions:
    some_action:
      description: "Some action"
      target: "flow://SomeAction"
  reasoning:
    instructions: ->
      |Do something
    actions:
      capture_name: @utils.setVariables
        with user_name=...
        run @actions.some_action
`);

    const chained = diagnostics.filter(
      d => d.code === 'set-variables-chained-action'
    );
    expect(chained).toHaveLength(1);
    expect(chained[0].severity).toBe(DiagnosticSeverity.Error);
    expect(chained[0].message).toContain("'run'");
    expect(chained[0].message).toContain('will be ignored at runtime');
  });

  it('errors on run and transition to clauses nested in if/else', () => {
    const diagnostics = runLint(`
variables:
  user_name: mutable string
subagent main:
  label: "Main"
  actions:
    some_action:
      description: "Some action"
      target: "flow://SomeAction"
  reasoning:
    instructions: ->
      |Do something
    actions:
      capture_name: @utils.setVariables
        with user_name=...
        if @variables.user_name:
          run @actions.some_action
        else:
          transition to done
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    const chained = diagnostics.filter(
      d => d.code === 'set-variables-chained-action'
    );
    expect(chained.map(d => d.message.match(/'([^']+)'/)?.[1])).toEqual([
      'run',
      'transition to',
    ]);
    expect(chained.every(d => d.severity === DiagnosticSeverity.Error)).toBe(
      true
    );
  });

  it('errors on clauses in every branch of an else if chain', () => {
    const diagnostics = runLint(`
variables:
  user_name: mutable string
subagent main:
  label: "Main"
  actions:
    some_action:
      description: "Some action"
      target: "flow://SomeAction"
  reasoning:
    instructions: ->
      |Do something
    actions:
      capture_name: @utils.setVariables
        with user_name=...
        if @variables.user_name == "a":
          run @actions.some_action
        else if @variables.user_name == "b":
          transition to done
        else if @variables.user_name == "c":
          run @actions.some_action
        else:
          transition to done
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    const chained = diagnostics.filter(
      d => d.code === 'set-variables-chained-action'
    );
    expect(chained.map(d => d.message.match(/'([^']+)'/)?.[1])).toEqual([
      'run',
      'transition to',
      'run',
      'transition to',
    ]);
  });

  it('does not report chaining when @utils.setVariables has only with clauses', () => {
    const diagnostics = runLint(`
variables:
  user_name: mutable string
  user_email: mutable string
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      capture_info: @utils.setVariables
        with user_name=...
        with user_email=...
`);

    const chained = diagnostics.filter(
      d => d.code === 'set-variables-chained-action'
    );
    expect(chained).toHaveLength(0);
  });

  it('does not report chaining when a regular @actions.* has a transition to clause', () => {
    const diagnostics = runLint(`
variables:
  data: mutable string
subagent main:
  label: "Main"
  actions:
    some_action:
      description: "Some action"
      target: "flow://SomeAction"
      inputs:
        param1: string
  reasoning:
    instructions: ->
      |Do something
    actions:
      do_something: @actions.some_action
        with param1=@variables.data
        transition to done
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    const chained = diagnostics.filter(
      d => d.code === 'set-variables-chained-action'
    );
    expect(chained).toHaveLength(0);
  });
});

describe('transitionIgnoredStatementsRule', () => {
  const MESSAGE =
    'A `set` under `@utils.transition` is not supported and will not be applied.';

  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  it('warns once per set for every transition target and RHS shape', () => {
    const source = `
variables:
  case_status: mutable string
  fallback_status: mutable string
  retry_count: mutable number
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Route the request
    actions:
      to_subagent: @utils.transition to @subagent.done
        set @variables.case_status = "Closed"
      to_topic: @utils.transition to @topic.done
        set @variables.case_status = @variables.fallback_status
      to_connected: @utils.transition to @connected_subagent.Order_Agent
        set @variables.retry_count = @variables.retry_count + 1
      with_output: @utils.transition to @subagent.done
        set @variables.case_status = @outputs.status
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`;

    const warnings = runLint(source).filter(
      d => d.code === 'transition-set-ignored'
    );
    const expectedLines = source
      .split('\n')
      .map((line, index) => (line.trimStart().startsWith('set ') ? index : -1))
      .filter(index => index >= 0);

    expect(warnings).toHaveLength(4);
    expect(warnings.map(d => d.severity)).toEqual([
      DiagnosticSeverity.Warning,
      DiagnosticSeverity.Warning,
      DiagnosticSeverity.Warning,
      DiagnosticSeverity.Warning,
    ]);
    expect(warnings.map(d => d.message)).toEqual([
      MESSAGE,
      MESSAGE,
      MESSAGE,
      MESSAGE,
    ]);
    expect(warnings.map(d => d.range.start.line)).toEqual(expectedLines);
    expect(warnings.every(d => d.range.start.line === d.range.end.line)).toBe(
      true
    );
  });

  it('warns for sets nested in if and else branches', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string
  should_close: mutable boolean
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Route the request
    actions:
      finish: @utils.transition to @subagent.done
        if @variables.should_close:
          set @variables.case_status = "Closed"
        else:
          set @variables.case_status = "Open"
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    const warnings = diagnostics.filter(
      d => d.code === 'transition-set-ignored'
    );
    expect(warnings).toHaveLength(2);
    expect(warnings.every(d => d.message === MESSAGE)).toBe(true);
    const ignoredStatements = diagnostics.filter(
      d => d.code === 'transition-statement-ignored'
    );
    expect(ignoredStatements).toHaveLength(1);
    expect(ignoredStatements[0].range.end.line).toBe(
      ignoredStatements[0].range.start.line
    );
  });

  it('warns for a set nested in a run body', () => {
    const source = `
variables:
  case_status: mutable string
subagent main:
  label: "Main"
  actions:
    lookup_status:
      description: "Look up a status"
      target: "flow://Lookup_Status"
      outputs:
        result: string
  reasoning:
    instructions: ->
      |Route the request
    actions:
      finish: @utils.transition to @subagent.done
        run @actions.lookup_status
          set @variables.case_status = @outputs.result
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`;

    const warnings = runLint(source).filter(
      d => d.code === 'transition-set-ignored'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toBe(MESSAGE);
    expect(warnings[0].range.start.line).toBe(
      source.split('\n').findIndex(line => line.trimStart().startsWith('set '))
    );
    expect(warnings[0].range.end.line).toBe(warnings[0].range.start.line);
    const ignoredStatements = runLint(source).filter(
      d => d.code === 'transition-statement-ignored'
    );
    expect(ignoredStatements).toHaveLength(1);
    expect(ignoredStatements[0].range.start.line).toBe(
      source.split('\n').findIndex(line => line.trimStart().startsWith('run '))
    );
    expect(ignoredStatements[0].range.end.line).toBe(
      ignoredStatements[0].range.start.line
    );
  });

  it('warns for an ignored run without requiring a nested set', () => {
    const source = `
subagent main:
  label: "Main"
  actions:
    lookup_status:
      description: "Look up a status"
      target: "flow://Lookup_Status"
  reasoning:
    instructions: ->
      |Route the request
    actions:
      finish: @utils.transition to @subagent.done
        run @actions.lookup_status
          when @connection.messaging
            render: @outputs.result
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`;

    const diagnostics = runLint(source);
    const ignoredStatements = diagnostics.filter(
      d => d.code === 'transition-statement-ignored'
    );
    expect(ignoredStatements).toHaveLength(1);
    expect(ignoredStatements[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(ignoredStatements[0].range.start.line).toBe(
      source.split('\n').findIndex(line => line.trimStart().startsWith('run '))
    );
    expect(ignoredStatements[0].range.end.line).toBe(
      ignoredStatements[0].range.start.line
    );
    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(0);
  });

  it('warns for an ignored with clause inside a transition statement', () => {
    const source = `
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Route the request
    actions:
      finish: @utils.transition
        transition to @subagent.done with reason="done"
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`;

    const ignoredStatements = runLint(source).filter(
      d => d.code === 'transition-statement-ignored'
    );
    expect(ignoredStatements).toHaveLength(1);
    expect(ignoredStatements[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(ignoredStatements[0].range.start.line).toBe(
      source
        .split('\n')
        .findIndex(line => line.trimStart().startsWith('transition '))
    );
  });

  it('does not warn for a transition without a set', () => {
    const diagnostics = runLint(`
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Route the request
    actions:
      finish: @utils.transition to @subagent.done
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(0);
  });

  it('does not warn for procedure-level unreachable sets', () => {
    const diagnostics = runLint(`
variables:
  case_status: mutable string
workflow finish:
  description: "Finish the request"
  steps: ->
    transition to @subagent.done
    set @variables.case_status = "Closed"
subagent done:
  label: "Done"
  reasoning:
    instructions: ->
      |Done
`);

    expect(
      diagnostics.filter(d => d.code === 'transition-set-ignored')
    ).toHaveLength(0);
    expect(diagnostics.filter(d => d.code === 'unreachable-code')).toHaveLength(
      1
    );
  });
});

// ============================================================================
// set-variables-set-form rule tests
// ============================================================================

describe('setVariablesSetFormRule', () => {
  function runLint(source: string): Diagnostic[] {
    const ast = parseDocument(source);
    const engine = createLintEngine();
    const { diagnostics } = engine.run(ast, testSchemaCtx);
    return diagnostics;
  }

  function setVariablesSource(statements: string): string {
    return `
variables:
  first_name: mutable string
  other: mutable string
  count: mutable number
subagent main:
  label: "Main"
  reasoning:
    instructions: ->
      |Do it
    actions:
      update: @utils.setVariables
        description: "Update"
${statements}
`;
  }

  const setCodes = ['set-variables-set-ellipsis', 'set-variables-prefer-with'];
  function setFormDiagnostics(source: string): Diagnostic[] {
    return runLint(source).filter(d => setCodes.includes(String(d.code)));
  }

  it('errors on `set @variables.X = ...` and names the with replacement', () => {
    const diags = setFormDiagnostics(
      setVariablesSource('        set @variables.first_name = ...')
    );
    expect(diags).toHaveLength(1);
    expect(diags[0].code).toBe('set-variables-set-ellipsis');
    expect(diags[0].severity).toBe(DiagnosticSeverity.Error);
    expect(diags[0].message).toBe(
      "'...' can only be used in a 'with' clause. Use 'with first_name = ...' instead."
    );
    expect(diags[0].data?.replacement).toEqual(['with first_name = ...']);
  });

  it.each([
    ['a literal', 'set @variables.first_name = "Ada"', 'first_name = "Ada"'],
    [
      'a reference',
      'set @variables.other = @variables.first_name',
      'other = @variables.first_name',
    ],
    [
      'an expression',
      'set @variables.count = @variables.count + 1',
      'count = @variables.count + 1',
    ],
  ])(
    'suggests the with form for a set of %s (Information)',
    (_label, setStmt, withBody) => {
      const diags = setFormDiagnostics(
        setVariablesSource(`        ${setStmt}`)
      );
      expect(diags).toHaveLength(1);
      expect(diags[0].code).toBe('set-variables-prefer-with');
      expect(diags[0].severity).toBe(DiagnosticSeverity.Information);
      expect(diags[0].message).toBe(
        `Prefer 'with ${withBody}' over 'set' in @utils.setVariables.`
      );
      expect(diags[0].data?.replacement).toEqual([`with ${withBody}`]);
      expect(diags[0].range.start.character).toBe(8);
    }
  );

  it('reports each set statement independently', () => {
    const diags = setFormDiagnostics(
      setVariablesSource(
        '        set @variables.first_name = "a"\n        set @variables.other = ...'
      )
    );
    expect(diags.map(d => d.code)).toEqual([
      'set-variables-prefer-with',
      'set-variables-set-ellipsis',
    ]);
  });

  it('is silent for with clauses', () => {
    const diags = setFormDiagnostics(
      setVariablesSource(
        '        with first_name = ...\n        with other = @variables.first_name\n        with count = 1'
      )
    );
    expect(diags).toHaveLength(0);
  });

  it('is silent for set in before_reasoning and after a normal @actions reasoning action', () => {
    const diags = setFormDiagnostics(`
variables:
  first_name: mutable string
subagent main:
  label: "Main"
  actions:
    lookup:
      description: "Look up"
      target: "flow://Lookup"
      outputs:
        found: string
  before_reasoning: ->
    set @variables.first_name = "x"
  reasoning:
    instructions: ->
      |Do it
    actions:
      do_lookup: @actions.lookup
        set @variables.first_name = @outputs.found
`);
    expect(diags).toHaveLength(0);
  });
});
