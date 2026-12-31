/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * isolation + mcp_servers compilation tests.
 *
 * `config.isolation` compiles to agent_version.isolation (isolation is
 * version-specific, so the DSL places it on agent_version rather than
 * global_configuration). The top-level `mcp_servers:` collection compiles to
 * the agent_version.mcp_servers map (server name -> McpServer: target,
 * read_timeout_seconds, headers, params). Both dialect surfaces use the exact
 * agent-dsl wire values, so they pass through unchanged.
 */
import { describe, it, expect } from 'vitest';
import { compile } from '../src/compile.js';
import { snakeKeysToCamel } from '../src/snake-to-camel.js';
import { agentDslAuthoring } from '../src/types.js';
import { parseSource } from './test-utils.js';

const HEADER = `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"
`;

const AGENT = `
start_agent main:
    description: "Test agent"
`;

function errorsOf<D extends { severity: unknown }>(
  diagnostics: ReadonlyArray<D>
): D[] {
  // DiagnosticSeverity.Error === 1
  return diagnostics.filter(d => d.severity === 1);
}

describe('isolation: compilation', () => {
  it('compiles config.isolation to agent_version.isolation', () => {
    const source = `${HEADER}    isolation:
        mode: "microvm"
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    expect(output.agent_version.isolation).toEqual({ mode: 'microvm' });
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });

  it('does not place isolation on global_configuration', () => {
    const source = `${HEADER}    isolation:
        mode: "microvm"
${AGENT}`;
    const { output } = compile(parseSource(source));
    expect(
      (output.global_configuration as Record<string, unknown>).isolation
    ).toBeUndefined();
  });

  it('omits isolation when not declared', () => {
    const { output } = compile(parseSource(`${HEADER}${AGENT}`));
    expect(output.agent_version.isolation).toBeUndefined();
  });

  it('omits isolation for an unknown mode, leaving the error to lint', () => {
    const source = `${HEADER}    isolation:
        mode: "container"
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    expect(output.agent_version.isolation).toBeUndefined();
    // The dialect reports constraint-enum; the compiler adds no second error.
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });

  it('is case-sensitive: "MICROVM" is rejected', () => {
    const source = `${HEADER}    isolation:
        mode: "MICROVM"
${AGENT}`;
    const { output } = compile(parseSource(source));
    expect(output.agent_version.isolation).toBeUndefined();
  });

  it('omits an isolation block without mode, leaving the error to lint', () => {
    const source = `${HEADER}    isolation:
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    // The reasoner starts no micro virtual machine without a mode, and the
    // dialect reports missing-required-field.
    expect(output.agent_version.isolation).toBeUndefined();
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });
});

describe('mcp_servers: compilation', () => {
  it('compiles target, read_timeout_seconds, headers, and params', () => {
    const source = `${HEADER}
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
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    expect(output.agent_version.mcp_servers).toEqual({
      weather_server: {
        target: 'mcp://Weather',
        read_timeout_seconds: 30,
        headers: { 'x-trace': 'on', 'X-Unset': null },
        params: { no_tool_validation: true, max_retries: 3 },
      },
    });
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });

  it('compiles every scalar param type, keeping quoted values as strings', () => {
    const source = `${HEADER}
mcp_servers:
    s:
        target: "mcp://S"
        params:
            quoted_false: "false"
            quoted_number: "30"
            real_false: False
            negative: -5
            fraction: 0.25
            nothing: None
            template: |
                Bearer {!@variables.token}
            description: "a param named description"
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    expect(output.agent_version.mcp_servers?.s?.params).toEqual({
      quoted_false: 'false',
      quoted_number: '30',
      real_false: false,
      negative: -5,
      fraction: 0.25,
      nothing: null,
      template: 'Bearer {!@variables.token}',
      description: 'a param named description',
    });
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });

  it.each([
    ['list', '["a", "b"]'],
    ['dictionary', '{"a": "b"}'],
    ['reference', '@variables.token'],
  ])(
    'skips a %s param value, leaving the error to the dialect',
    (_label, value) => {
      const source = `${HEADER}
mcp_servers:
    s:
        target: "mcp://S"
        params:
            bad: ${value}
            ok: "v"
${AGENT}`;
      const { output, diagnostics } = compile(parseSource(source));
      expect(output.agent_version.mcp_servers?.s?.params).toEqual({ ok: 'v' });
      // The dialect's ScalarValue reports type-mismatch; no second error here.
      expect(errorsOf(diagnostics)).toHaveLength(0);
    }
  );

  it.each(['0', '-5', '1.5'])(
    'omits an invalid read_timeout_seconds of %s',
    value => {
      const source = `${HEADER}
mcp_servers:
    s:
        target: "mcp://S"
        read_timeout_seconds: ${value}
${AGENT}`;
      const { output } = compile(parseSource(source));
      expect(output.agent_version.mcp_servers?.s).toEqual({
        target: 'mcp://S',
      });
    }
  );

  it('emits authored but empty headers and params blocks as {}', () => {
    const source = `${HEADER}
mcp_servers:
    s:
        target: "mcp://S"
        headers:
        params:
${AGENT}`;
    const { output } = compile(parseSource(source));
    expect(output.agent_version.mcp_servers?.s).toEqual({
      target: 'mcp://S',
      headers: {},
      params: {},
    });
  });

  it('keeps __proto__ header and param names as own entries', () => {
    const source = `${HEADER}
mcp_servers:
    s:
        target: "mcp://S"
        headers:
            "__proto__": "h"
        params:
            "__proto__": "p"
${AGENT}`;
    const { output } = compile(parseSource(source));
    const server = output.agent_version.mcp_servers?.s;
    for (const map of [server?.headers, server?.params]) {
      expect(map).toBeDefined();
      expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    }
    // `__`-prefixed names are reserved by the dialect, so these are reported
    // as unknown fields and not compiled.
    expect(Object.keys(server?.headers ?? {})).toEqual([]);
    expect(Object.keys(server?.params ?? {})).toEqual([]);
  });

  it('compiles a single server to agent_version.mcp_servers', () => {
    const source = `${HEADER}
mcp_servers:
    weather_server:
        target: "mcp://Weather"
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    expect(output.agent_version.mcp_servers).toEqual({
      weather_server: { target: 'mcp://Weather' },
    });
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });

  it('compiles multiple servers, preserving declaration order and names', () => {
    const source = `${HEADER}
mcp_servers:
    server1:
        target: "mcp://One"
    server2:
        target: "mcp://Two"
    server3:
        target: "mcp://Three"
${AGENT}`;
    const { output } = compile(parseSource(source));
    expect(Object.keys(output.agent_version.mcp_servers ?? {})).toEqual([
      'server1',
      'server2',
      'server3',
    ]);
    expect(output.agent_version.mcp_servers?.server3).toEqual({
      target: 'mcp://Three',
    });
  });

  it('omits mcp_servers when not declared', () => {
    const { output } = compile(parseSource(`${HEADER}${AGENT}`));
    expect(output.agent_version.mcp_servers).toBeUndefined();
  });

  it('skips a server with no target and keeps the valid ones', () => {
    const source = `${HEADER}
mcp_servers:
    good_server:
        target: "mcp://Good"
    broken_server:
        description: "no target"
${AGENT}`;
    const { output, diagnostics } = compile(parseSource(source));
    expect(output.agent_version.mcp_servers).toEqual({
      good_server: { target: 'mcp://Good' },
    });
    // The dialect reports missing-required-field; no second error here.
    expect(errorsOf(diagnostics)).toHaveLength(0);
  });

  it('omits the key entirely when every server is invalid', () => {
    const source = `${HEADER}
mcp_servers:
    broken_server:
        description: "no target"
${AGENT}`;
    const { output } = compile(parseSource(source));
    expect(output.agent_version.mcp_servers).toBeUndefined();
  });

  it('keeps a server named __proto__ as an own entry instead of rewriting the prototype', () => {
    const source = `${HEADER}
mcp_servers:
    __proto__:
        target: "mcp://Proto"
    ok_server:
        target: "mcp://Ok"
${AGENT}`;
    const { output } = compile(parseSource(source));
    const servers = output.agent_version.mcp_servers as Record<string, unknown>;

    expect(Object.keys(servers).sort()).toEqual(['__proto__', 'ok_server']);
    expect(Object.getPrototypeOf(servers)).toBe(Object.prototype);
    expect(
      Object.getOwnPropertyDescriptor(servers, '__proto__')?.value
    ).toEqual({
      target: 'mcp://Proto',
    });
    // The target must not leak onto the map itself as inherited data.
    expect((servers as { target?: unknown }).target).toBeUndefined();
  });
});

describe('isolation + mcp_servers: wire format', () => {
  const source = `${HEADER}    isolation:
        mode: "microvm"

mcp_servers:
    weather_server:
        target: "mcp://Weather"
        read_timeout_seconds: 30
        headers:
            "x-trace": "on"
            X_Unset: None
        params:
            no_tool_validation: True
            max_retries: 3
    inventory_server:
        target: "mcp://Inventory"
${AGENT}`;

  it('validates against the generated agent-dsl zod schema', () => {
    const { output } = compile(parseSource(source));
    const result = agentDslAuthoring.safeParse(output);
    expect(result.success).toBe(true);
  });

  it('camelCase output renames the fields but leaves server, header, and param names untouched', () => {
    const { output, ranges } = compile(parseSource(source));
    const camel = snakeKeysToCamel(output, ranges, agentDslAuthoring).value as {
      agentVersion: Record<string, unknown>;
    };

    // The wire field is renamed...
    expect(camel.agentVersion.mcpServers).toBeDefined();
    expect(camel.agentVersion.mcp_servers).toBeUndefined();
    expect(camel.agentVersion.isolation).toEqual({ mode: 'microvm' });

    // ...but server, header, and param names are user-controlled map keys and
    // must not be mangled (a naive deep camelCase walk would turn
    // weather_server into weatherServer).
    expect(camel.agentVersion.mcpServers).toEqual({
      weather_server: {
        target: 'mcp://Weather',
        readTimeoutSeconds: 30,
        headers: { 'x-trace': 'on', X_Unset: null },
        params: { no_tool_validation: true, max_retries: 3 },
      },
      inventory_server: { target: 'mcp://Inventory' },
    });
  });
});
