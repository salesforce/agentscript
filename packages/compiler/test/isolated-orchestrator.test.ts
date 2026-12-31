/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Compiler tests for an orchestrator under `config.isolation`, where it's the
 * agent's only node for any agent type: it takes a reference to every skill
 * definition and, unless the agent is a GoalBasedAgent, the global system
 * instructions before its own.
 */
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { parseSource, checkSchemaConformance } from './test-utils.js';
import { DiagnosticSeverity } from '@agentscript/types';

const ISOLATED_CONFIG = `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    isolation:
        mode: "microvm"
`;

const SKILLS = `
skill_definitions:
    forecast:
        target: "skill://Forecast_v1"
    restock:
        instructions: "# Restock"
        description: "Reorders inventory"
`;

const ORCHESTRATOR = `
orchestrator agent:
    reasoning:
        instructions: ->
            | Determine user intent.
`;

function compileAgent(source: string) {
  const { output, diagnostics } = compile(parseSource(source));
  const errors = diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Error
  );
  const orchestrator = output.agent_version.nodes.find(
    node => node.type === 'orchestrator'
  );
  return { output, orchestrator, errors };
}

describe('isolated orchestrator compilation', () => {
  it('adds the system instructions before its own and attaches every skill', () => {
    const { output, orchestrator, errors } = compileAgent(`${ISOLATED_CONFIG}
system:
    instructions: ->
        | You are a helpful assistant.
        | Keep answers short.
${SKILLS}${ORCHESTRATOR}`);

    expect(errors).toEqual([]);
    expect(output.agent_version.initial_node).toBe('agent');
    expect(output.agent_version.nodes).toHaveLength(1);
    expect(orchestrator).toEqual({
      type: 'orchestrator',
      developer_name: 'agent',
      instructions:
        'You are a helpful assistant.\nKeep answers short.\n\nDetermine user intent.',
      skills: [
        { name: 'forecast', target: 'forecast' },
        { name: 'restock', target: 'restock' },
      ],
    });
    expect(checkSchemaConformance(output)).toEqual([]);
  });

  it.each([
    ['microvm', ISOLATED_CONFIG],
    ['an unknown', ISOLATED_CONFIG.replace('"microvm"', '"docker"')],
  ])(
    'does not ask for start_agent with %s mode and no orchestrator',
    (_mode, config) => {
      const { errors } = compileAgent(config);
      expect(errors.map(d => d.message)).not.toContain(
        'No start_agent block found'
      );
    }
  );

  it('still asks for start_agent without config.isolation', () => {
    const { errors } = compileAgent(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
`);
    expect(errors.map(d => d.message)).toContain('No start_agent block found');
  });

  it('compiles as not isolated when config.isolation has no mode', () => {
    const { output, orchestrator } = compileAgent(`
config:
    developer_name: "test_agent"
    agent_type: "GoalBasedAgent"
    isolation:

system:
    instructions: "You are a helpful assistant."
${SKILLS}${ORCHESTRATOR}`);
    expect(output.agent_version.isolation).toBeUndefined();
    expect(orchestrator).not.toHaveProperty('skills');
    expect(orchestrator?.instructions).toBe('Determine user intent.');
  });

  it('accepts a plain string system instruction', () => {
    const { orchestrator, errors } = compileAgent(`${ISOLATED_CONFIG}
system:
    instructions: "You are a helpful assistant."
${ORCHESTRATOR}`);
    expect(errors).toEqual([]);
    expect(orchestrator?.instructions).toBe(
      'You are a helpful assistant.\n\nDetermine user intent.'
    );
  });

  it('uses the system instructions alone when the orchestrator has none', () => {
    const { orchestrator } = compileAgent(`${ISOLATED_CONFIG}
system:
    instructions: "You are a helpful assistant."

orchestrator agent:
    description: "Agent"
`);
    expect(orchestrator?.instructions).toBe('You are a helpful assistant.');
  });

  it('omits skills when there are no skill definitions', () => {
    const { orchestrator, errors } = compileAgent(
      `${ISOLATED_CONFIG}${ORCHESTRATOR}`
    );
    expect(errors).toEqual([]);
    expect(orchestrator).not.toHaveProperty('skills');
    expect(orchestrator?.instructions).toBe('Determine user intent.');
  });

  it('leaves conditional system instructions out (lint reports them)', () => {
    const { orchestrator } = compileAgent(`${ISOLATED_CONFIG}
variables:
    vip: mutable boolean = False

system:
    instructions: ->
        | Be concise.
        if @variables.vip:
            | Be extra polite.
${ORCHESTRATOR}`);
    expect(orchestrator?.instructions).toBe('Determine user intent.');
  });

  it('attaches skills but not system instructions for a GoalBasedAgent', () => {
    const { orchestrator, errors } = compileAgent(`
config:
    developer_name: "test_agent"
    agent_type: "GoalBasedAgent"
    isolation:
        mode: "microvm"

system:
    instructions: "You are a helpful assistant."
${SKILLS}${ORCHESTRATOR}`);
    expect(errors).toEqual([]);
    expect(orchestrator?.instructions).toBe('Determine user intent.');
    expect(orchestrator?.skills).toEqual([
      { name: 'forecast', target: 'forecast' },
      { name: 'restock', target: 'restock' },
    ]);
  });

  it('does not add system instructions or skills without isolation', () => {
    const { orchestrator } = compileAgent(`
config:
    developer_name: "test_agent"
    agent_type: "GoalBasedAgent"

system:
    instructions: "You are a helpful assistant."
${SKILLS}${ORCHESTRATOR}`);
    expect(orchestrator?.instructions).toBe('Determine user intent.');
    expect(orchestrator).not.toHaveProperty('skills');
  });

  it('keeps a file_upload mode other than managed', () => {
    const { output, errors } = compileAgent(`
config:
    developer_name: "test_agent"
    agent_type: "AgentforceEmployeeAgent"
    file_upload:
        mode: "error"
        message: "Files aren't supported."
    isolation:
        mode: "microvm"
${ORCHESTRATOR}`);
    expect(errors).toEqual([]);
    expect(output.agent_version.file_upload).toEqual({
      mode: 'error',
      message: "Files aren't supported.",
    });
    expect(checkSchemaConformance(output)).toEqual([]);
  });
});
