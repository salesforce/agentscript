/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * isolation + mcp_servers through the full parse → lint → compile pipeline.
 *
 * The dialect validates every value, and the compiler drops what lint already
 * flagged without reporting it again, so each mistake surfaces as exactly one
 * error. The isolation cases use a GoalBasedAgent: a missing or invalid mode
 * leaves the agent un-isolated, and only a GoalBasedAgent can have an
 * orchestrator without isolation.
 */
import { describe, expect, it } from 'vitest';
import { compileSource } from '../src/index.js';

const HEADER = `config:
    developer_name: "test_agent"

start_agent main:
    description: "Test agent"
`;

function server(fields: string): string {
  return `${HEADER}
mcp_servers:
    s:
${fields}`;
}

describe('isolation and mcp_servers errors through compileSource', () => {
  it.each([
    [
      'an isolation block without mode',
      `config:
    developer_name: "test_agent"
    agent_type: "GoalBasedAgent"
    isolation:

orchestrator agent:
    reasoning:
        instructions: ->
            | Help the user.
`,
      'missing-required-field',
    ],
    [
      'an unknown isolation mode',
      `config:
    developer_name: "test_agent"
    agent_type: "GoalBasedAgent"
    isolation:
        mode: "container"

orchestrator agent:
    reasoning:
        instructions: ->
            | Help the user.
`,
      'constraint-enum',
    ],
    [
      'a template isolation mode',
      `config:
    developer_name: "test_agent"
    agent_type: "GoalBasedAgent"
    isolation:
        mode: | container

orchestrator agent:
    reasoning:
        instructions: ->
            | Help the user.
`,
      'type-mismatch',
    ],
    [
      'a server without target',
      server('        read_timeout_seconds: 5\n'),
      'missing-required-field',
    ],
    [
      'an empty target',
      server('        target: ""\n'),
      'constraint-min-length',
    ],
    [
      'a fractional read_timeout_seconds',
      server('        target: "mcp://S"\n        read_timeout_seconds: 1.5\n'),
      'constraint-multiple-of',
    ],
    [
      'a zero read_timeout_seconds',
      server('        target: "mcp://S"\n        read_timeout_seconds: 0\n'),
      'constraint-exclusive-minimum',
    ],
    [
      'a negative read_timeout_seconds',
      server('        target: "mcp://S"\n        read_timeout_seconds: -5\n'),
      'type-mismatch',
    ],
    [
      'a string read_timeout_seconds',
      server('        target: "mcp://S"\n        read_timeout_seconds: "30"\n'),
      'type-mismatch',
    ],
    [
      'a boolean read_timeout_seconds',
      server('        target: "mcp://S"\n        read_timeout_seconds: True\n'),
      'type-mismatch',
    ],
    [
      'a non-string header value',
      server(
        '        target: "mcp://S"\n        headers:\n            "x-a": 3\n'
      ),
      'type-mismatch',
    ],
    [
      'a list param value',
      server(
        '        target: "mcp://S"\n        params:\n            items: ["a"]\n'
      ),
      'type-mismatch',
    ],
    [
      'a reference param value',
      server(
        '        target: "mcp://S"\n        params:\n            ref: @variables.x\n'
      ),
      'type-mismatch',
    ],
  ])('reports %s once', (_label, source, code) => {
    const errors = compileSource(source).diagnostics.filter(
      d => d.severity === 1
    );
    expect(errors.map(d => d.code)).toEqual([code]);
  });
});
