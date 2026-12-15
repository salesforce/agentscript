/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Completion tests: a `with` clause nested under a connection `render:` clause
 * suggests the referenced response format's input names — top-level, or the
 * declared `fields:` of a nested input at an inline dict-literal key.
 *
 * Exercised through the agentforce dialect because `connection` /
 * `response_formats` are agentforce schema (base agentscript has no such
 * blocks). The generator under test is `getWithCompletions`, which routes a
 * render-body `with` to the response format's inputs and falls back to action
 * inputs otherwise.
 */

import { describe, it, expect } from 'vitest';
import { getWithCompletions } from '@agentscript/language';
import { parseDocument, testSchemaCtx } from './test-utils.js';

// Declare a flat `rich`, a nested `nested`, and a doubly-nested `deep` format
// to cover each key depth.
const CONNECTION = [
  'connection messaging:',
  '    response_formats:',
  '        rich:',
  '            description: "Rich card"',
  '            inputs:',
  '                tone: string',
  '                count: integer',
  '                title: string',
  '        nested:',
  '            description: "Nested card"',
  '            inputs:',
  '                apple:',
  '                    type: object',
  '                        fields:',
  '                            seed: string',
  '                            core:',
  '                                type: object',
  '                                    fields:',
  '                                        size: number',
  '                rows:',
  '                    type: list',
  '                        value: object',
  '                            fields:',
  '                                cell: string',
  '                                unit: string',
  '                tags: list[string]',
  '        deep:',
  '            description: "Doubly-nested card"',
  '            inputs:',
  '                grid:',
  '                    type: list',
  '                        value: list',
  '                            value: object',
  '                                fields:',
  '                                    x: number',
].join('\n');

/**
 * Build a source whose reasoning action renders `renderExpr`, followed by the
 * given `with` lines (the last one is the cursor line). Returns the full
 * source plus the 0-based line index and character of that cursor line.
 */
function renderSource(
  renderExpr: string,
  withLines: string[]
): { source: string; line: number; character: number } {
  const head = [
    CONNECTION,
    '',
    'start_agent main:',
    '    description: "Main"',
    '',
    'subagent handler:',
    '    description: "Handle"',
    '    actions:',
    '        Lookup:',
    '            description: "Look up"',
    '            target: "flow://Lookup"',
    '    reasoning:',
    '        instructions: ->',
    '            | Do it.',
    '        actions:',
    '            Lookup: @actions.Lookup',
    '                when @connection.messaging',
    `                    render: ${renderExpr}`,
  ];
  const all = [...head, ...withLines.map(w => `                        ${w}`)];
  const source = all.join('\n');
  // `CONNECTION` is a multi-line string held in a single array slot, so the
  // cursor's line index must come from the split source, not `all.length`.
  const sourceLines = source.split('\n');
  return {
    source,
    line: sourceLines.length - 1,
    character: sourceLines[sourceLines.length - 1].length,
  };
}

function labelsAt(source: string, line: number, character: number): string[] {
  const ast = parseDocument(source);
  return getWithCompletions(ast, line, character, testSchemaCtx, source).map(
    c => c.name
  );
}

describe('render-with input-name completions', () => {
  it('shortform `@response_formats.X` suggests the format inputs', () => {
    const { source, line, character } = renderSource('@response_formats.rich', [
      'with ',
    ]);
    expect(labelsAt(source, line, character)).toEqual(
      expect.arrayContaining(['tone', 'count', 'title'])
    );
  });

  it('longform `@connection.C.response_formats.X` suggests the format inputs', () => {
    const { source, line, character } = renderSource(
      '@connection.messaging.response_formats.rich',
      ['with ']
    );
    expect(labelsAt(source, line, character)).toEqual(
      expect.arrayContaining(['tone', 'count', 'title'])
    );
  });

  it('excludes inputs already bound by a sibling `with`', () => {
    const { source, line, character } = renderSource('@response_formats.rich', [
      'with tone = "casual"',
      'with ',
    ]);
    const labels = labelsAt(source, line, character);
    expect(labels).not.toContain('tone');
    expect(labels).toEqual(expect.arrayContaining(['count', 'title']));
  });

  it('still fires on a partial input name (`with co`)', () => {
    // The generator returns every input; the editor filters by the typed
    // prefix, so a partial must not suppress the candidate list.
    const { source, line, character } = renderSource('@response_formats.rich', [
      'with co',
    ]);
    expect(labelsAt(source, line, character)).toEqual(
      expect.arrayContaining(['tone', 'count', 'title'])
    );
  });

  it('suggests nothing for a built-in primitive format (json has no inputs)', () => {
    const { source, line, character } = renderSource('@response_formats.json', [
      'with ',
    ]);
    expect(labelsAt(source, line, character)).toEqual([]);
  });

  it('suggests nothing for an unknown format name', () => {
    const { source, line, character } = renderSource(
      '@response_formats.bogus',
      ['with ']
    );
    expect(labelsAt(source, line, character)).toEqual([]);
  });
});

describe('render-with nested field completions', () => {
  // Place the cursor at the last `|`, or at the end when no `|` is given.
  const at = (...withLines: string[]): string[] => {
    const marked = withLines.join().includes('|')
      ? withLines
      : [...withLines.slice(0, -1), `${withLines.at(-1)}|`];
    const { source: withCursor } = renderSource(
      '@response_formats.nested',
      marked
    );
    const offset = withCursor.lastIndexOf('|');
    const source = withCursor.slice(0, offset) + withCursor.slice(offset + 1);
    const before = source.slice(0, offset).split('\n');
    return labelsAt(source, before.length - 1, before.at(-1)!.length);
  };

  it.each([
    [['with apple = {core: {si'], ['size']],
    [['with rows = [{'], ['cell', 'unit']],
    [['with apple = {seed'], ['seed', 'core']],
    [['with tags = ["a"], apple = {'], ['seed', 'core']],
    // A value-less first binding can drop its value node under error recovery;
    // the dict must still pair with `apple` (its left neighbor), not `rows`.
    [['with rows =, apple = {'], ['seed', 'core']],
    [['with rows = [{"cell": "a", u'], ['unit']],
    [['with tags = ["a"], '], ['apple', 'rows']],
    // The partial under edit (`ta`) isn't counted as bound, but the later
    // sibling `apple` is — so `apple` drops and `tags` stays on offer.
    [['with ta|, apple = {}'], ['rows', 'tags']],
    [
      ['with seed = "x"', 'with apple = {'],
      ['seed', 'core'],
    ],
    [
      ['with apple = {', '    '],
      ['seed', 'core'],
    ],
    [
      ['with apple = {', '    se'],
      ['seed', 'core'],
    ],
    [['with apple = {', '    seed: "x",', '    '], ['core']],
    // Cursor on a blank line inside the dict: `core` is already a key below it,
    // so only `seed` remains.
    [['with apple = {', '    |', '    core: {}', '}'], ['seed']],
    [['with apple = {', '    core: {', '        '], ['size']],
    [
      ['with rows = [', '    {cell: "a"},', '    {', '        '],
      ['cell', 'unit'],
    ],
    [
      ['with tags = [', '    "a"', '], '],
      ['apple', 'rows'],
    ],
    [
      ['with apple = {', '    seed: "x"', '}', 'with '],
      ['rows', 'tags'],
    ],
    [['with tags = [', '    "a"', '], apple = {}', 'with '], ['rows']],
    [
      ['with apple = {  # note', '    '],
      ['seed', 'core'],
    ],
    [['with apple = {', '    seed: "x",  # note', '    '], ['core']],
  ])('`%j` suggests %j', (withLines, expected) => {
    expect(at(...withLines)).toEqual(expected);
  });

  it.each([
    [['with apple = ']],
    [['with apple = {seed: ']],
    [['with apple = {seed: "se']],
    [['with apple = {seed ']],
    [['with apple = {seed co']],
    [['with tags = ["a"], apple ']],
    [['with apple = f({']],
    [['with apple = {core: {size: 1}}']],
    [['with tags = ["a"] # ap']],
    [['with tags = {']],
    // A key inside a primitive list's element — `tags` is `list[string]`, so
    // its elements have no `fields:` to descend into.
    [['with tags = [{']],
    [['with bogus = {']],
    [['with apple = {', '    seed: ', '    ']],
    [['with apple = {', '    seed: "x"', '    ']],
    [['with rows = [', '    {cell: "a"},', '    ']],
    [['with tags = ["a"],', '    ']],
    // An unclosed `{` swallows the next `with` line as dict content, so the
    // cursor can't resolve a key there — degrade to nothing, not a wrong guess.
    [['with apple = {', 'with rows = [']],
  ])('`%j` suggests nothing', withLines => {
    expect(at(...withLines)).toEqual([]);
  });

  it.each([['with grid = [['], ['with grid = [{']])(
    'suggests nothing for a doubly-nested collection: %j',
    withLine => {
      // The `fields:` descent unwraps one level per key, so a list-of-list
      // input resolves to no fields rather than mis-suggesting the inner ones.
      const { source, line, character } = renderSource(
        '@response_formats.deep',
        [withLine]
      );
      expect(labelsAt(source, line, character)).toEqual([]);
    }
  );

  it('resolves nested `fields:` through the longform render ref', () => {
    const { source, line, character } = renderSource(
      '@connection.messaging.response_formats.nested',
      ['with apple = {core: {si']
    );
    expect(labelsAt(source, line, character)).toEqual(['size']);
  });

  // Complete at the end of `body`, written under the reasoning action binding.
  const underBinding = (...body: string[]): string[] => {
    const { source: rendered } = renderSource('@response_formats.nested', []);
    const head = rendered.split('\n').slice(0, -2);
    const lines = [...head, ...body];
    const source = lines.join('\n');
    return labelsAt(source, lines.length - 1, lines.at(-1)!.length);
  };
  const indent = (depth: number) => ' '.repeat(16 + depth * 4);

  it('finds sibling `with` lines past a closing brace at column 0', () => {
    const labels = underBinding(
      `${indent(0)}when @connection.messaging`,
      `${indent(1)}render: @response_formats.nested`,
      `${indent(2)}with apple = {`,
      `${indent(3)}seed: "x"`,
      '}',
      `${indent(2)}with `
    );
    expect(labels).toEqual(['rows', 'tags']);
  });

  it('excludes a malformed sibling `with` param (CST dedup)', () => {
    // The render path dedups via the CST, so a value-less sibling binding
    // should still drop `rows` from the top-level suggestions.
    const labels = underBinding(
      `${indent(0)}when @connection.messaging`,
      `${indent(1)}render: @response_formats.nested`,
      `${indent(2)}with rows =`,
      `${indent(2)}with `
    );
    expect(labels).toEqual(['apple', 'tags']);
  });

  it('resolves a `render:` nested in an `if` under the `when`', () => {
    const labels = underBinding(
      `${indent(0)}when @connection.messaging`,
      `${indent(1)}if @variables.x:`,
      `${indent(2)}render: @response_formats.nested`,
      `${indent(3)}with `
    );
    expect(labels).toEqual(['apple', 'rows', 'tags']);
  });

  it('leaves a binding-level `with` after a `when` block to the action', () => {
    // The `Lookup` action declares no inputs, so the action path offers none.
    const labels = underBinding(
      `${indent(0)}when @connection.messaging`,
      `${indent(1)}render: @response_formats.nested`,
      `${indent(2)}with tags = []`,
      `${indent(0)}with `
    );
    expect(labels).toEqual([]);
  });
});
