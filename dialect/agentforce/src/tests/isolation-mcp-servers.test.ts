/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { parse } from '@agentscript/parser';
import {
  parseAndLint,
  DiagnosticSeverity,
  isNamedMap,
} from '@agentscript/language';
import { parseDocument } from './test-utils.js';
import { agentforceDialect } from '../index.js';

// ============================================================================
// config.isolation and top-level mcp_servers
//
// Validation is entirely field-level (`.required()`, `.enum()`, numeric and
// string constraints, value types), so it surfaces through the lint pipeline
// as `missing-required-field`, `constraint-*`, and `type-mismatch`. These tests
// run the full parseAndLint pipeline rather than parse-only.
// ============================================================================

function lint(source: string) {
  const { rootNode: root } = parse(source);
  const mappingNode =
    root.namedChildren.find((n: { type: string }) => n.type === 'mapping') ??
    root;
  return parseAndLint(mappingNode, agentforceDialect);
}

/** An isolated agent's only node; config.isolation requires one. */
const ORCHESTRATOR = `
orchestrator agent:
    reasoning:
        instructions: ->
            | Help the user.
`;

function errorsOf(source: string) {
  return lint(source).diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Error
  );
}

describe('config.isolation', () => {
  it('parses the isolation block structure', () => {
    const ast = parseDocument(
      `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    isolation:
        mode: "microvm"
`.trimStart()
    );
    const config = ast.config as Record<string, unknown>;
    const isolation = config.isolation as Record<string, unknown>;

    expect(isolation).toBeDefined();
    expect(isolation.__kind).toBe('IsolationConfig');
    expect(isolation.mode).toBeDefined();
  });

  it('is optional: config without isolation has no errors', () => {
    const source = `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
`.trimStart();

    expect(errorsOf(source)).toHaveLength(0);
    const config = parseDocument(source).config as Record<string, unknown>;
    expect(config.isolation).toBeUndefined();
  });

  it('produces no errors for mode "microvm"', () => {
    expect(
      errorsOf(
        `
config:
    developer_name: "test_agent"
    isolation:
        mode: "microvm"
${ORCHESTRATOR}`.trimStart()
      )
    ).toHaveLength(0);
  });

  it('flags an unknown isolation mode with constraint-enum', () => {
    const { diagnostics } = lint(
      `
config:
    developer_name: "test_agent"
    isolation:
        mode: "container"
${ORCHESTRATOR}`.trimStart()
    );
    const enumError = diagnostics.find(d => d.code === 'constraint-enum');

    expect(enumError).toBeDefined();
    expect(enumError?.severity).toBe(DiagnosticSeverity.Error);
    expect(enumError?.message).toContain('microvm');
  });

  it.each(['| container', '| microvm'])(
    'flags a template isolation mode (%s) with type-mismatch',
    value => {
      const errors = errorsOf(
        `
config:
    developer_name: "test_agent"
    isolation:
        mode: ${value}
${ORCHESTRATOR}`.trimStart()
      );
      // A template mode isn't "microvm", so the agent isn't isolated. The
      // orchestrator is still allowed, so only the mode is reported.
      expect(errors.map(d => d.code)).toEqual(['type-mismatch']);
    }
  );

  it('requires mode in an isolation block', () => {
    const errors = errorsOf(
      `
config:
    developer_name: "test_agent"
    isolation:
${ORCHESTRATOR}`.trimStart()
    );
    // Without a mode the agent isn't isolated, but the orchestrator is still
    // allowed, so only the missing mode is reported.
    expect(errors.map(d => d.code)).toEqual(['missing-required-field']);
    expect(errors[0].message).toContain('mode');
  });
});

describe('mcp_servers block', () => {
  it('parses multiple named servers with a target each', () => {
    const ast = parseDocument(
      `
mcp_servers:
    server1:
        target: "mcp://One"
    server2:
        target: "mcp://Two"
    server3:
        target: "mcp://Three"
`.trimStart()
    );
    const servers = ast.mcp_servers;

    expect(isNamedMap(servers)).toBe(true);
    expect([...servers!.keys()]).toEqual(['server1', 'server2', 'server3']);
    const first = servers!.get('server1') as unknown as Record<string, unknown>;
    expect(first.__kind).toBe('McpServerBlock');
    expect(first.target).toBeDefined();
  });

  it('is optional: a document without mcp_servers has no errors', () => {
    expect(
      errorsOf(
        `
config:
    developer_name: "test_agent"
`.trimStart()
      )
    ).toHaveLength(0);
  });

  it('produces no errors for well-formed servers', () => {
    expect(
      errorsOf(
        `
config:
    developer_name: "test_agent"

mcp_servers:
    weather_server:
        target: "mcp://Weather"
    inventory_server:
        target: "mcp://Inventory"
`.trimStart()
      )
    ).toHaveLength(0);
  });

  it('flags a server missing target with missing-required-field', () => {
    const { diagnostics } = lint(
      `
config:
    developer_name: "test_agent"

mcp_servers:
    weather_server:
        target: "mcp://Weather"
    broken_server:
`.trimStart()
    );
    expect(diagnostics.some(d => d.code === 'missing-required-field')).toBe(
      true
    );
  });

  it('accepts read_timeout_seconds, headers, and params', () => {
    const source = `
config:
    developer_name: "test_agent"

mcp_servers:
    weather_server:
        target: "mcp://Weather"
        read_timeout_seconds: 30
        headers:
            "x-trace": "on"
            "X-Unset": None
        params:
            no_tool_validation: True
            max_retries: 3
            ratio: -0.5
            region: "us"
            nothing: None
`.trimStart();

    expect(errorsOf(source)).toHaveLength(0);
    const server = parseDocument(source).mcp_servers!.get(
      'weather_server'
    ) as unknown as Record<string, Record<string, unknown>>;
    expect(server.headers.__kind).toBe('McpServerHeadersBlock');
    expect(server.params.__kind).toBe('McpServerParamsBlock');
    expect(
      Object.keys(server.headers).filter(k => !k.startsWith('__'))
    ).toEqual(['x-trace', 'X-Unset']);
    expect(Object.keys(server.params).filter(k => !k.startsWith('__'))).toEqual(
      ['no_tool_validation', 'max_retries', 'ratio', 'region', 'nothing']
    );
  });

  it('flags an empty target with constraint-min-length', () => {
    const { diagnostics } = lint(
      `
mcp_servers:
    weather_server:
        target: ""
`.trimStart()
    );
    expect(diagnostics.some(d => d.code === 'constraint-min-length')).toBe(
      true
    );
  });

  it.each([
    ['zero', '0', 'constraint-exclusive-minimum'],
    ['a fraction', '1.5', 'constraint-multiple-of'],
    ['a negative number', '-5', 'type-mismatch'],
    ['a string', '"30"', 'type-mismatch'],
    ['a boolean', 'True', 'type-mismatch'],
  ])(
    'flags a read_timeout_seconds of %s once with %s',
    (_label, value, expectedCode) => {
      const errors = errorsOf(
        `
mcp_servers:
    weather_server:
        target: "mcp://Weather"
        read_timeout_seconds: ${value}
`.trimStart()
      );
      expect(errors.map(d => d.code)).toEqual([expectedCode]);
    }
  );

  it.each([
    ['a number', '3'],
    ['a boolean', 'True'],
    ['a template', '| Bearer {!@variables.token}'],
  ])('flags a header value that is %s with type-mismatch', (_label, value) => {
    const { diagnostics } = lint(
      `
mcp_servers:
    weather_server:
        target: "mcp://Weather"
        headers:
            "x-trace": ${value}
`.trimStart()
    );
    expect(diagnostics.some(d => d.code === 'type-mismatch')).toBe(true);
  });

  it('accepts a template param value', () => {
    expect(
      errorsOf(
        `
mcp_servers:
    weather_server:
        target: "mcp://Weather"
        params:
            auth: | Bearer {!@variables.token}
`.trimStart()
      )
    ).toHaveLength(0);
  });

  it.each([
    ['a list', '["a", "b"]', 'list ["a", "b"]'],
    ['a dictionary', '{"a": "b"}', 'dictionary {"a": "b"}'],
    ['a reference', '@variables.token', 'expression @variables.token'],
    ['an expression', '1 + 2', 'expression 1 + 2'],
    ['a negated non-number', '-"x"', 'expression -"x"'],
  ])(
    'flags a param value that is %s with one type-mismatch',
    (_label, value, described) => {
      const errors = errorsOf(
        `
mcp_servers:
    weather_server:
        target: "mcp://Weather"
        params:
            bad: ${value}
            ok: "v"
`.trimStart()
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe('type-mismatch');
      expect(errors[0].message).toBe(
        `Expected a string, a number, True or False, or None, got ${described}`
      );
      expect(errors[0].range.start).toEqual({ line: 4, character: 17 });
    }
  );

  it('reports an authored "__kind" key as unknown without overwriting __kind', () => {
    const source = `
mcp_servers:
    weather_server:
        target: "mcp://Weather"
        headers:
            "__kind": "x"
        params:
            "__kind": "y"
`.trimStart();
    const { ast, diagnostics } = lint(source);
    const server = (ast.mcp_servers as Map<string, unknown>).get(
      'weather_server'
    ) as Record<string, Record<string, unknown>>;

    expect(
      diagnostics.filter(d => d.code === 'unknown-field').map(d => d.message)
    ).toEqual([
      expect.stringContaining('`__kind`'),
      expect.stringContaining('`__kind`'),
    ]);
    expect(server.headers.__kind).toBe('McpServerHeadersBlock');
    expect(server.params.__kind).toBe('McpServerParamsBlock');
  });

  it('combines with config.isolation in one document', () => {
    expect(
      errorsOf(
        `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    isolation:
        mode: "microvm"

mcp_servers:
    server1:
        target: "mcp://One"
${ORCHESTRATOR}`.trimStart()
      )
    ).toHaveLength(0);
  });
});
