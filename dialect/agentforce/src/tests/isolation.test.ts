/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { parse } from '@agentscript/parser';
import { parseAndLint, DiagnosticSeverity } from '@agentscript/language';
import { agentforceDialect } from '../index.js';
import { ISOLATION_BETA_NOTICE } from '../lint/passes/isolation.js';

// ============================================================================
// config.isolation rules: an isolated agent's only node is its orchestrator,
// whatever the agent type, and it can't use actions, bundles, managed file_upload,
// strip_salesforce_instructions or conditional system instructions.
// ============================================================================

function diagnosticsOf(source: string) {
  const { rootNode: root } = parse(source);
  const mappingNode =
    root.namedChildren.find((n: { type: string }) => n.type === 'mapping') ??
    root;
  return parseAndLint(mappingNode, agentforceDialect).diagnostics;
}

function errorsOf(source: string) {
  return diagnosticsOf(source).filter(
    d => d.severity === DiagnosticSeverity.Error
  );
}

function betaNoticesOf(source: string) {
  return diagnosticsOf(source).filter(d => d.code === 'isolation-beta-notice');
}

function codesOf(source: string): string[] {
  return errorsOf(source)
    .map(d => d.code)
    .filter((code): code is string => typeof code === 'string');
}

function isolated(agentType: string, body: string): string {
  return `
config:
    developer_name: "test_agent"
    agent_type: "${agentType}"
    isolation:
        mode: "microvm"
${body}`.trimStart();
}

const ORCHESTRATOR = `
orchestrator agent:
    reasoning:
        instructions: ->
            | Help the user.
`;

describe('config.isolation', () => {
  it.each(['AgentforceEmployeeAgent', 'EinsteinSDR', 'GoalBasedAgent'])(
    'accepts an orchestrator as the only node for %s',
    agentType => {
      expect(errorsOf(isolated(agentType, ORCHESTRATOR))).toEqual([]);
    }
  );

  it('requires an orchestrator', () => {
    const errors = errorsOf(isolated('AgentforceEmployeeAgent', ''));
    expect(errors.map(d => d.code)).toEqual(['isolation-missing-orchestrator']);
    // Underlines the `isolation` key.
    expect(errors[0].range.start).toEqual({ line: 3, character: 4 });
    expect(errors[0].range.end).toEqual({ line: 3, character: 13 });
  });

  it('reports the beta notice on config.isolation', () => {
    const notices = betaNoticesOf(
      isolated('AgentforceEmployeeAgent', ORCHESTRATOR)
    );
    expect(notices).toHaveLength(1);
    expect(notices[0].severity).toBe(DiagnosticSeverity.Information);
    expect(notices[0].message).toBe(ISOLATION_BETA_NOTICE);
    // Underlines the `isolation` key.
    expect(notices[0].range.start).toEqual({ line: 3, character: 4 });
    expect(notices[0].range.end).toEqual({ line: 3, character: 13 });
  });

  it('does not report the beta notice without mode microvm', () => {
    expect(
      betaNoticesOf(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    isolation:
${ORCHESTRATOR}`)
    ).toEqual([]);
    expect(
      betaNoticesOf(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
${ORCHESTRATOR}`)
    ).toEqual([]);
  });

  it('is a no-op without config.isolation', () => {
    const codes = codesOf(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"

start_agent main:
    description: "Entry"
`);
    expect(codes.filter(code => code.startsWith('isolation-'))).toEqual([]);
  });

  it.each([
    ['no mode', '    isolation:\n'],
    ['an unknown mode', '    isolation:\n        mode: "docker"\n'],
  ])(
    'reports only the mode, not the agent type, for an orchestrator with %s',
    (_case, isolation) => {
      const codes = codesOf(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
${isolation}${ORCHESTRATOR}`);
      expect(codes).not.toContain('gba-only-orchestrator');
      expect(codes.filter(code => code.startsWith('isolation-'))).toEqual([]);
      expect(codes.length).toBeGreaterThan(0);
    }
  );

  it('is a no-op when config.isolation has no mode', () => {
    const codes = codesOf(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    isolation:

start_agent main:
    description: "Entry"
`);
    // No micro virtual machine starts without a mode, so the agent keeps its
    // usual shape; only the missing mode is reported.
    expect(codes.filter(code => code.startsWith('isolation-'))).toEqual([]);
    expect(codes).toContain('missing-required-field');
  });

  it.each([
    ['start_agent', 'start_agent main:\n    description: "Entry"'],
    ['subagent', 'subagent helper:\n    description: "Helper"'],
    [
      'connected_subagent',
      'connected_subagent remote:\n    target: "agent://Remote_Agent"\n    description: "Remote"',
    ],
    ['topic', 'topic legacy:\n    description: "Legacy"'],
    ['workflow', 'workflow flow:\n    description: "Flow"'],
  ])('flags a %s block', (block, source) => {
    const errors = errorsOf(
      isolated('AgentforceEmployeeAgent', `${ORCHESTRATOR}\n${source}\n`)
    );
    const forbidden = errors.filter(
      d => d.code === `isolation-forbidden-${block}`
    );
    expect(forbidden).toHaveLength(1);
    expect(forbidden[0].message).toContain(`'${block} `);
    // Underlines the `<block> <name>` key.
    expect(forbidden[0].range.start.character).toBe(0);
    expect(forbidden[0].range.end.character).toBe(source.split(':')[0].length);
  });

  it('flags top-level actions without the GoalBasedAgent-only error', () => {
    const codes = codesOf(
      isolated(
        'AgentforceEmployeeAgent',
        `${ORCHESTRATOR}
actions:
    lookup:
        description: "Lookup"
        target: "flow://Lookup"
`
      )
    );
    expect(codes).toContain('isolation-forbidden-actions');
    expect(codes).not.toContain('gba-only-actions');
  });

  it('flags orchestrator actions', () => {
    const errors = errorsOf(
      isolated(
        'GoalBasedAgent',
        `
orchestrator agent:
    actions:
        lookup:
            description: "Lookup"
            target: "flow://Lookup"
    reasoning:
        instructions: ->
            | Help the user.
`
      )
    );
    const forbidden = errors.filter(
      d => d.code === 'isolation-forbidden-actions'
    );
    expect(forbidden).toHaveLength(1);
    expect(forbidden[0].message).toContain("Orchestrator 'agent'");
    expect(forbidden[0].range.start).toEqual({ line: 7, character: 4 });
    expect(forbidden[0].range.end).toEqual({ line: 7, character: 11 });
  });

  it('flags bundles without the GoalBasedAgent-only error', () => {
    const codes = codesOf(
      isolated(
        'AgentforceEmployeeAgent',
        `${ORCHESTRATOR}
bundles:
    outreach:
        target: "bundle://outreach"
`
      )
    );
    expect(codes).toContain('isolation-forbidden-bundles');
    expect(codes).not.toContain('gba-only-bundles');
  });

  it('allows an orchestrator for a non-GoalBasedAgent', () => {
    const codes = codesOf(isolated('AgentforceEmployeeAgent', ORCHESTRATOR));
    expect(codes).not.toContain('gba-only-orchestrator');
  });

  it('flags config.file_upload with mode managed', () => {
    const errors = errorsOf(
      `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    file_upload:
        mode: "managed"
    isolation:
        mode: "microvm"
${ORCHESTRATOR}`.trimStart()
    );
    const forbidden = errors.filter(
      d => d.code === 'isolation-forbidden-file_upload'
    );
    expect(forbidden).toHaveLength(1);
    expect(forbidden[0].message).toContain(
      "Use 'auto', 'disabled' or 'error'."
    );
    expect(forbidden[0].range.start).toEqual({ line: 4, character: 8 });
    expect(forbidden[0].range.end).toEqual({ line: 4, character: 12 });
  });

  it.each(['auto', 'disabled', 'error'])(
    'allows config.file_upload with mode %s',
    mode => {
      const codes = codesOf(
        `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    file_upload:
        mode: "${mode}"
    isolation:
        mode: "microvm"
${ORCHESTRATOR}`.trimStart()
      );
      expect(codes).not.toContain('isolation-forbidden-file_upload');
    }
  );

  it('flags system.strip_salesforce_instructions', () => {
    const codes = codesOf(
      isolated(
        'AgentforceEmployeeAgent',
        `${ORCHESTRATOR}
system:
    strip_salesforce_instructions: True
    instructions: "Be concise."
`
      )
    );
    expect(codes).toContain(
      'isolation-forbidden-strip_salesforce_instructions'
    );
  });

  it('accepts static system instructions', () => {
    const source = isolated(
      'AgentforceEmployeeAgent',
      `${ORCHESTRATOR}
system:
    instructions: ->
        | Be concise.
`
    );
    expect(errorsOf(source)).toEqual([]);
  });

  it('flags if in system.instructions', () => {
    const codes = codesOf(
      isolated(
        'AgentforceEmployeeAgent',
        `
variables:
    vip: mutable boolean = False
${ORCHESTRATOR}
system:
    instructions: ->
        | Be concise.
        if @variables.vip:
            | Be extra polite.
`
      )
    );
    expect(
      codes.filter(code => code === 'isolation-conditional-system-instructions')
    ).toHaveLength(1);
  });

  it.each(['AgentforceEmployeeAgent', 'GoalBasedAgent'])(
    'flags if in connection additional_system_instructions for %s',
    agentType => {
      const errors = errorsOf(
        isolated(
          agentType,
          `
variables:
    vip: mutable boolean = False
${ORCHESTRATOR}
connection service_email:
    additional_system_instructions: ->
        | Always confirm identity.
        if @variables.vip:
            | Be extra polite.
`
        )
      ).filter(
        d => d.code === 'isolation-conditional-connection-system-instructions'
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain("Connection 'service_email'");
      // Underlines the `if` block.
      expect(errors[0].range.start.line).toBe(17);
    }
  );

  it('accepts static connection additional_system_instructions', () => {
    const codes = codesOf(
      isolated(
        'AgentforceEmployeeAgent',
        `${ORCHESTRATOR}
connection service_email:
    additional_system_instructions: ->
        | Always confirm identity.
`
      )
    );
    expect(codes).not.toContain(
      'isolation-conditional-connection-system-instructions'
    );
  });

  it('allows if in system.instructions for a GoalBasedAgent', () => {
    // A GoalBasedAgent's orchestrator doesn't take the system instructions.
    const codes = codesOf(
      isolated(
        'GoalBasedAgent',
        `
variables:
    vip: mutable boolean = False
${ORCHESTRATOR}
system:
    instructions: ->
        | Be concise.
        if @variables.vip:
            | Be extra polite.
`
      )
    );
    expect(codes).not.toContain('isolation-conditional-system-instructions');
  });

  it.each(['search', 'salesforce', 'data_cloud'])(
    'keeps context.%s GoalBasedAgent-only',
    key => {
      const codes = codesOf(
        isolated(
          'AgentforceEmployeeAgent',
          `${ORCHESTRATOR}
context:
    ${key}:
        enabled: True
`
        )
      );
      expect(codes).toContain(`gba-only-context-${key}`);
    }
  );
});
