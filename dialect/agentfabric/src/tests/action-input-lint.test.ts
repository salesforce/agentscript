/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  collectDiagnostics,
  isNamedMap,
  type Diagnostic,
} from '@agentscript/language';
import { describe, expect, it } from 'vitest';
import { createLintEngine, type ParsedDocument } from '../index.js';
import {
  parseAndLintSource,
  parseDocument,
  testSchemaCtx,
} from './test-utils.js';

const headerCode = 'action-implicit-http-headers-definition';
const messageCode = 'a2a-implicit-input-definition';
const unsupportedCode = 'a2a-unsupported-input-definition';
const mismatchCode = 'a2a-message-input-type-mismatch';
const migrationCodes = [headerCode, messageCode, unsupportedCode, mismatchCode];
const objectMessage = 'a2a.message({parts: [a2a.textPart("hello")]})';
const stringMessage = '"hello"';

type Mode = 'executor' | 'subagent' | 'orchestrator';

function action(name: string, inputs?: string[], kind = 'a2a:send_message') {
  const mcp = kind === 'mcp:tool';
  return `  ${name}:
    target: "${mcp ? 'mcp' : 'a2a'}://${name}"
    kind: "${kind}"
${mcp ? `    tool_name: "${name}"\n` : ''}${inputs ? ['    inputs:', ...inputs.map(input => `      ${input}`), ''].join('\n') : ''}`;
}

function document(
  actions: string[],
  node = '',
  target = 'echo.done',
  variables = ''
) {
  return `# @dialect: AGENTFABRIC=1.0-BETA
config:
  agent_name: "action-input-lint"
${variables}llm:
  main:
    target: "llm://openai"
    kind: "OpenAI"
    model: "gpt-4o-mini"
actions:
${actions.join('')}trigger t:
  kind: "a2a"
  target: "brokers://action-input-lint/a2a"
  on_message: ->
    transition to @${target}
${node}echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
}

function invoking(
  actions: string[],
  mode: Mode,
  calls: string[],
  variables = ''
) {
  const node =
    mode === 'executor'
      ? 'executor step:\n  do: ->\n'
      : `${mode} step:
  description: "Use actions"
  llm: @llm.main
  reasoning:
    instructions: ->
      | Use actions.
    actions:
`;
  return document(
    actions,
    `${node}${calls.join('\n')}
  on_exit: ->
    transition to @echo.done
`,
    `${mode}.step`,
    variables
  );
}

function call(mode: Mode, actionName: string, ...bindings: string[]) {
  return (
    mode === 'executor'
      ? [
          `    run @actions.${actionName}`,
          ...bindings.map(binding => `      ${binding}`),
        ]
      : [
          `      ${actionName}: @actions.${actionName}`,
          ...bindings.map(binding => `        ${binding}`),
        ]
  ).join('\n');
}

type Finding = [
  Diagnostic['code'],
  Diagnostic['severity'],
  Diagnostic['source'],
  number,
];

function migrationFindings(diagnostics: Diagnostic[]): Finding[] {
  return diagnostics
    .filter(d => typeof d.code === 'string' && migrationCodes.includes(d.code))
    .map(d => [d.code, d.severity, d.source, d.range.start.line]);
}

function finding(
  source: string,
  line: string,
  code: string,
  severity: number
): Finding {
  const lineNumber = source.split('\n').findIndex(text => text.trim() === line);
  expect(lineNumber, line).toBeGreaterThanOrEqual(0);
  return [code, severity, 'agentfabric-lint', lineNumber];
}

function warning(source: string, line: string, code = messageCode) {
  return finding(source, line, code, 2);
}

function mismatch(source: string, value: string) {
  return finding(source, `with message = ${value}`, mismatchCode, 1);
}

function lint(source: string, expected: Finding[], warningOnly = false) {
  const result = parseAndLintSource(source);
  expect(result.diagnostics.filter(d => d.source === 'parser')).toEqual([]);
  const actual = migrationFindings(result.diagnostics);
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected));
  if (warningOnly)
    expect(result.diagnostics.filter(d => d.severity === 1)).toEqual([]);
  return { ...result, ast: result.ast as ParsedDocument };
}

const modes = ['executor', 'subagent', 'orchestrator'] as const;

describe('action input lint', () => {
  it('warns on unused A2A declarations without removing or changing them', () => {
    const source = document([
      action('send', ['message: string', 'http_headers: object']),
    ]);
    const { ast } = lint(
      source,
      [
        warning(source, 'message: string'),
        warning(source, 'http_headers: object', headerCode),
      ],
      true
    );
    const actions = ast.actions;
    expect(isNamedMap(actions)).toBe(true);
    const actionDef = isNamedMap(actions) ? actions.get('send') : undefined;
    const inputs =
      actionDef && 'inputs' in actionDef ? actionDef.inputs : undefined;
    expect(isNamedMap(inputs)).toBe(true);
    if (!isNamedMap(inputs)) throw new Error('Missing A2A inputs map');
    expect([...inputs.entries()]).toEqual([
      [
        'message',
        expect.objectContaining({
          type: expect.objectContaining({ name: 'string' }),
        }),
      ],
      [
        'http_headers',
        expect.objectContaining({
          type: expect.objectContaining({ name: 'object' }),
        }),
      ],
    ]);
  });

  it.each(['string', 'object'])(
    'explains the implicit message input for a %s declaration',
    declared => {
      const input = `message: ${declared}`;
      const messageDeclarationSource = document([action('send', [input])]);
      const { diagnostics } = lint(
        messageDeclarationSource,
        [warning(messageDeclarationSource, input)],
        true
      );
      const message = diagnostics.find(d => d.code === messageCode)?.message;
      expect(message).toContain("Remove the 'message' input declaration");
      expect(message).toContain('already implicit');
      expect(message).toContain('a2a.message');
      expect(message).toContain('with message');
    }
  );

  describe.each(['a2a:send_message', 'mcp:tool'])(
    '%s header declarations',
    kind => {
      it.each(['object', 'string', 'integer'])(
        'warns about an explicit %s header input without changing it',
        declared => {
          const input = `http_headers: ${declared}`;
          const headerDeclarationSource = document([
            action('send', [input], kind),
          ]);
          const { ast, diagnostics } = lint(
            headerDeclarationSource,
            [warning(headerDeclarationSource, input, headerCode)],
            true
          );
          const message = diagnostics.find(d => d.code === headerCode)?.message;
          expect(message).toContain(
            "Remove the 'http_headers' input declaration"
          );
          expect(message).toContain('already implicit');
          expect(message).toContain('expects an object');
          expect(message).toContain('with http_headers');
          if (declared === 'object') {
            expect(message).not.toContain('Declared type');
            expect(message).not.toContain('not the expected object type');
          } else {
            expect(message).toContain(`Declared type '${declared}'`);
            expect(message).toContain('not the expected object type');
          }
          const actionDef = isNamedMap(ast.actions)
            ? ast.actions.get('send')
            : undefined;
          const inputs =
            actionDef && 'inputs' in actionDef ? actionDef.inputs : undefined;
          if (!isNamedMap(inputs)) throw new Error('Missing action inputs map');
          expect([...inputs.entries()]).toEqual([
            [
              'http_headers',
              expect.objectContaining({
                type: expect.objectContaining({ name: declared }),
              }),
            ],
          ]);
        }
      );
    }
  );

  it('only warns about headers on an MCP action, even with a string message binding', () => {
    const source = invoking(
      [
        action(
          'lookup',
          ['http_headers: object', 'message: object', 'ticket_id: string'],
          'mcp:tool'
        ),
      ],
      'executor',
      [
        call(
          'executor',
          'lookup',
          'with message = "hello"',
          'with ticket_id = "42"'
        ),
      ]
    );
    lint(source, [warning(source, 'http_headers: object', headerCode)], true);
  });

  it.each(modes)('allows implicit header bindings in %s', mode => {
    const headers = 'with http_headers = {"X-Test": "value"}';
    const source = invoking(
      [
        action('send', ['message: string']),
        action('lookup', ['ticket_id: string'], 'mcp:tool'),
      ],
      mode,
      [
        call(mode, 'send', 'with message = "hello"', headers),
        call(mode, 'lookup', 'with ticket_id = "42"', headers),
      ]
    );
    const { diagnostics } = lint(
      source,
      [warning(source, 'message: string')],
      true
    );
    expect(
      diagnostics.filter(
        d =>
          d.code === 'execute-undeclared-input' ||
          d.code === 'action-binding-undeclared-input'
      )
    ).toEqual([]);
  });

  it('rejects unsupported A2A declarations even when unused', () => {
    const source = document([action('send', ['email_id: string'])]);
    lint(source, [finding(source, 'email_id: string', unsupportedCode, 1)]);
  });

  describe.each(modes)('%s message bindings', mode => {
    it.each([
      ['string', objectMessage],
      ['string', '{"parts": []}'],
      ['object', stringMessage],
    ])('rejects %s declared with %s', (declared, value) => {
      const input = `message: ${declared}`;
      const source = invoking([action('send', [input])], mode, [
        call(mode, 'send', `with message = ${value}`),
      ]);
      const { diagnostics } = lint(source, [
        warning(source, input),
        mismatch(source, value),
      ]);
      expect(diagnostics.filter(d => d.code === 'type-mismatch')).toEqual([]);
    });

    it.each([
      ['string', stringMessage],
      ['object', objectMessage],
    ])('accepts matching %s usage', (type, value) => {
      const input = `message: ${type}`;
      const source = invoking([action('send', [input])], mode, [
        call(mode, 'send', `with message = ${value}`),
      ]);
      lint(source, [warning(source, input)], true);
    });
  });

  const variables = `variables:
  text: mutable string = "hello"
  payload: mutable object = {"text": "hello"}
`;

  it.each([
    ['string', 'text', 'payload'],
    ['object', 'payload', 'text'],
  ])(
    'uses the declared type of an exact variable reference for %s',
    (declared, matching, mismatching) => {
      const input = `message: ${declared}`;
      const value = `@variables.${mismatching}`;
      const source = invoking(
        [action('send', [input])],
        'executor',
        [
          call('executor', 'send', `with message = @variables.${matching}`),
          call('executor', 'send', `with message = ${value}`),
        ],
        variables
      );
      lint(source, [warning(source, input), mismatch(source, value)]);
    }
  );

  it.each(['string', 'object'])(
    'does not guess expression types against %s',
    declared => {
      const input = `message: ${declared}`;
      const unknown = [
        '@variables.payload.text',
        '@request.payload',
        '@executor.step.output',
        'parse_json("{}")',
        '@variables.payload["text"]',
        '"hello" if True else {}',
        '"prefix" + @request.payload',
        '1 + @request.payload',
        '[{}]',
        'None',
        '@variables.missing',
        '...',
      ];
      const source = invoking(
        [action('send', [input])],
        'executor',
        unknown.map(value =>
          call('executor', 'send', `with message = ${value}`)
        ),
        variables
      );
      lint(source, [warning(source, input)]);
    }
  );

  it('accepts unbound and ellipsis LLM action inputs', () => {
    const source = invoking([action('send', ['message: object'])], 'subagent', [
      call('subagent', 'send'),
      '      unbound: @actions.send\n        with message = ...',
    ]);
    lint(source, [warning(source, 'message: object')], true);
  });

  it('reports each mismatching call without repeating the declaration warning', () => {
    const source = invoking([action('send', ['message: string'])], 'executor', [
      call('executor', 'send', `with message = ${objectMessage}`),
      call('executor', 'send', 'with message = {}'),
    ]);
    lint(source, [
      warning(source, 'message: string'),
      mismatch(source, objectMessage),
      mismatch(source, '{}'),
    ]);
  });

  it('checks a nested run against its own action and not its enclosing reasoning binding', () => {
    const source = invoking(
      [
        action('outer', ['message: string']),
        action('inner', ['message: object']),
      ],
      'subagent',
      [
        call(
          'subagent',
          'outer',
          'with message = "outer"',
          'run @actions.inner\n          with message = "inner"',
          'run @actions.inner\n          with message = {}'
        ),
      ]
    );
    lint(source, [
      warning(source, 'message: string'),
      warning(source, 'message: object'),
      mismatch(source, '"inner"'),
    ]);
  });

  it('adds no migration diagnostics for absent or empty inputs', () => {
    const source = invoking(
      [action('absent'), action('empty', [])],
      'executor',
      [
        call('executor', 'absent', 'with message = "hello"'),
        call('executor', 'empty', 'with message = {}'),
      ]
    );
    const { ast, diagnostics } = lint(source, []);
    expect(diagnostics.filter(d => d.severity === 1).map(d => d.code)).toEqual([
      'empty-block',
    ]);
    const actions = ast.actions;
    const actionDef = isNamedMap(actions) ? actions.get('empty') : undefined;
    const inputs =
      actionDef && 'inputs' in actionDef ? actionDef.inputs : undefined;
    expect(isNamedMap(inputs) ? [...inputs.keys()] : null).toEqual([]);
  });

  it.each(['date', 'integer'])(
    'only warns about a %s message declaration',
    declared => {
      const input = `message: ${declared}`;
      const source = invoking([action('send', [input])], 'executor', [
        call('executor', 'send', `with message = ${objectMessage}`),
      ]);
      const { diagnostics } = lint(source, [warning(source, input)], true);
      const message = diagnostics.find(d => d.code === messageCode)?.message;
      expect(message).toContain("Remove the 'message' input declaration");
      expect(message).toContain('already implicit');
      expect(message).not.toContain('a2a.message');
    }
  );

  it('does not multiply or retain pending invocations when reusing an engine', () => {
    const engine = createLintEngine();
    const source = invoking([action('send', ['message: string'])], 'executor', [
      call('executor', 'send', 'with message = {}'),
    ]);
    const ast = parseDocument(source);
    const expected = [
      warning(source, 'message: string'),
      mismatch(source, '{}'),
    ];
    for (let run = 0; run < 2; run++) {
      const { diagnostics } = engine.run(ast, testSchemaCtx);
      expect(migrationFindings(diagnostics)).toEqual(
        expect.arrayContaining(expected)
      );
      expect(migrationFindings(diagnostics)).toHaveLength(2);
    }
    const next = document([action('send', ['message: string'])]);
    const diagnostics = engine.run(
      parseDocument(next),
      testSchemaCtx
    ).diagnostics;
    expect(migrationFindings(diagnostics)).toEqual([
      warning(next, 'message: string'),
    ]);
    // A stale invocation would attach a second error to the previous AST, not the new one.
    expect(migrationFindings(collectDiagnostics(ast))).toHaveLength(2);
  });
});
