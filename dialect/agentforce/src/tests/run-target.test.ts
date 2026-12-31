/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, expect, it } from 'vitest';
import { LintEngine } from '@agentscript/language';
import {
  RUN_UTILS_CODE,
  SUBAGENT_UNKNOWN_ACTION_CODE,
  runUtilsMessage,
} from '@agentscript/agentscript-dialect';
import { defaultRules } from '../lint/passes/index.js';
import { parseWithDiagnostics, testSchemaCtx } from './test-utils.js';

function runTargetDiagnostics(text: string) {
  const parsed = parseWithDiagnostics(text);
  return new LintEngine({ passes: defaultRules() })
    .run(parsed.value, testSchemaCtx)
    .diagnostics.filter(
      d => d.code === SUBAGENT_UNKNOWN_ACTION_CODE || d.code === RUN_UTILS_CODE
    );
}

const source = (hook: string, reasoningActions: string) => `
config:
    developer_name: "T"
start_agent main:
    description: "Main"
    ${hook}
    reasoning:
        instructions: ->
            | Help.
        actions:
${reasoningActions}
`;

const BASE =
  "'run' target 'NAME' is not an action defined in this subagent's 'actions'.";
const GENERIC = `${BASE} Subagents can only run their own actions, or the agent-level actions they inherit.`;

const ESCALATE = `            escalate_to_human: @utils.escalate
                description: "Escalate."`;

describe('run target', () => {
  it.each(['before_reasoning', 'after_reasoning'])(
    'rejects run on an @utils.escalate reasoning action in %s',
    hook => {
      const diagnostics = runTargetDiagnostics(
        source(`${hook}:\n        run @actions.escalate_to_human`, ESCALATE)
      );
      expect(diagnostics.map(d => d.message)).toEqual([
        `${BASE.replace('NAME', 'escalate_to_human')} Use 'escalate' instead (inside a procedure '->' block).`,
      ]);
    }
  );

  const T = (name: string, rest: string) =>
    `${BASE.replace('NAME', name)} ${rest}`;
  it.each([
    [
      'a single setVariables clause',
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = False',
      T('set_flag', "Use 'set @variables.flag = False' instead."),
      ['set @variables.flag = False'],
    ],
    [
      'several setVariables clauses',
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = True\n                with other = "x"',
      T(
        'set_flag',
        `Use these statements instead: 'set @variables.flag = True'; 'set @variables.other = "x"'.`
      ),
      ['set @variables.flag = True', 'set @variables.other = "x"'],
    ],
    [
      'an LLM-filled setVariables clause',
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = ...',
      T(
        'set_flag',
        "It is a tool whose input 'flag' is filled by the LLM, so it has no deterministic equivalent."
      ),
      undefined,
    ],
    [
      'a transition',
      'set_flag: @utils.transition to @subagent.other\n                description: "d"',
      T('set_flag', "Use 'transition to @subagent.other' instead."),
      ['transition to @subagent.other'],
    ],
    [
      'end_session',
      'set_flag: @utils.end_session\n                description: "d"',
      T(
        'set_flag',
        "Use 'end_session' instead (inside a procedure '->' block)."
      ),
      ['end_session'],
    ],
    [
      'an action alias',
      'set_flag: @actions.Lookup',
      T('set_flag', "Use 'run @actions.Lookup' instead."),
      ['run @actions.Lookup'],
    ],
    [
      'an alias with with-clauses (no quick fix)',
      'set_flag: @actions.Lookup\n                with q = "x"',
      T('set_flag', "Use 'run @actions.Lookup' instead."),
      undefined,
    ],
    [
      'an alias with a set line (no quick fix)',
      'set_flag: @actions.Lookup\n                set @variables.flag = True',
      T('set_flag', "Use 'run @actions.Lookup' instead."),
      undefined,
    ],
    [
      'an alias with a transition (no quick fix)',
      'set_flag: @actions.Lookup\n                transition to @subagent.other',
      T('set_flag', "Use 'run @actions.Lookup' instead."),
      undefined,
    ],
    [
      'setVariables set and with lines, in order',
      'set_flag: @utils.setVariables\n                description: "d"\n                set @variables.other = "x"\n                with flag = True',
      T(
        'set_flag',
        `Use these statements instead: 'set @variables.other = "x"'; 'set @variables.flag = True'.`
      ),
      ['set @variables.other = "x"', 'set @variables.flag = True'],
    ],
    [
      'a setVariables set line',
      'set_flag: @utils.setVariables\n                description: "d"\n                set @variables.flag = True',
      T('set_flag', "Use 'set @variables.flag = True' instead."),
      ['set @variables.flag = True'],
    ],
    [
      "a setVariables set to '...'",
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = True\n                set @variables.other = ...',
      GENERIC.replace('NAME', 'set_flag'),
      undefined,
    ],
    [
      'a setVariables with an if',
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = True\n                if @variables.flag:\n                    set @variables.other = "x"',
      GENERIC.replace('NAME', 'set_flag'),
      undefined,
    ],
    [
      'a setVariables with available when',
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = True\n                available when @variables.flag',
      GENERIC.replace('NAME', 'set_flag'),
      undefined,
    ],
    [
      'an LLM-filled setVariables with available when',
      'set_flag: @utils.setVariables\n                description: "d"\n                with flag = ...\n                available when @variables.flag',
      T(
        'set_flag',
        "It is a tool whose input 'flag' is filled by the LLM, so it has no deterministic equivalent."
      ),
      undefined,
    ],
    [
      'an alias of an undefined action',
      'set_flag: @actions.Missing',
      GENERIC.replace('NAME', 'set_flag'),
      undefined,
    ],
    [
      'a setVariables without clauses',
      'set_flag: @utils.setVariables\n                description: "d"',
      GENERIC.replace('NAME', 'set_flag'),
      undefined,
    ],
  ])(
    'suggests the replacement for %s',
    (_label, action, message, replacement) => {
      const diagnostics = runTargetDiagnostics(
        `
config:
    developer_name: "T"
start_agent main:
    description: "Main"
    actions:
        Lookup:
            description: "Look up"
            target: "flow://Lookup"
    before_reasoning:
        run @actions.set_flag
    reasoning:
        instructions: ->
            | Help.
        actions:
            ${action}
subagent other:
    description: "Other"
`
      );
      expect(diagnostics.map(d => d.message)).toEqual([message]);
      expect(diagnostics[0].data?.replacement).toEqual(replacement);
    }
  );

  it('rejects run on any reasoning-only key, not just escalate', () => {
    const diagnostics = runTargetDiagnostics(
      source(
        'before_reasoning:\n        run @actions.go_next',
        `            go_next: @utils.transition to @subagent.other\n                description: "Go"`
      )
    );
    expect(diagnostics.map(d => d.message)).toEqual([
      T('go_next', "Use 'transition to @subagent.other' instead."),
    ]);
  });

  it('rejects run on a reasoning-only key nested in a reasoning action', () => {
    const diagnostics = runTargetDiagnostics(
      source(
        '',
        `${ESCALATE}
            lookup: @actions.Lookup
                run @actions.escalate_to_human`
      )
    );
    expect(diagnostics.map(d => d.message)).toEqual([
      T(
        'escalate_to_human',
        "Use 'escalate' instead (inside a procedure '->' block)."
      ),
    ]);
  });

  it.each([
    ['escalate', 'escalate'],
    ['transition', 'transition to @subagent.<name>'],
    ['setVariables', 'set @variables.<name> = <value>'],
    ['end_session', 'end_session'],
  ])(
    'rejects run @utils.%s and points to its statement form',
    (member, statement) => {
      const diagnostics = runTargetDiagnostics(
        source(`before_reasoning:\n        run @utils.${member}`, ESCALATE)
      );
      expect(diagnostics.map(d => d.message)).toEqual([
        runUtilsMessage(member),
      ]);
      expect(diagnostics[0].message).toContain(`Use '${statement}' instead.`);
    }
  );

  it('rejects run @utils nested in a reasoning action', () => {
    const diagnostics = runTargetDiagnostics(
      source(
        '',
        `${ESCALATE}
            lookup: @actions.Lookup
                run @utils.escalate`
      )
    );
    expect(diagnostics.map(d => d.code)).toEqual([RUN_UTILS_CODE]);
  });

  it('rejects run on an unknown @utils member', () => {
    const diagnostics = runTargetDiagnostics(
      source('before_reasoning:\n        run @utils.foo', ESCALATE)
    );
    expect(diagnostics.map(d => d.message)).toEqual([
      "'run' cannot target '@utils.foo'. Only '@actions' can be run.",
    ]);
  });

  it('rejects run @utils inside a workflow step', () => {
    const diagnostics = runTargetDiagnostics(`
config:
    developer_name: "T"
start_agent main:
    description: "Main"
    reasoning:
        instructions: ->
            | Route.
        actions:
            go_flow: @utils.transition to @workflow.flow
workflow flow:
    description: "Flow"
    step a: ->
        run @utils.escalate
`);
    expect(diagnostics.map(d => d.message)).toEqual([
      runUtilsMessage('escalate'),
    ]);
  });

  it('accepts run on an action defined in the subagent actions', () => {
    const text = `
config:
    developer_name: "T"
start_agent main:
    description: "Main"
    actions:
        Lookup:
            description: "Look up"
            target: "flow://Lookup"
    before_reasoning:
        run @actions.Lookup
    reasoning:
        instructions: ->
            | Help.
        actions:
            lookup: @actions.Lookup
`;
    expect(runTargetDiagnostics(text)).toEqual([]);
  });

  it('accepts run on an inherited agent-level action with a same-named reasoning key', () => {
    const text = `
config:
    developer_name: "T"
    agent_type: "GoalBasedAgent"
actions:
    Log:
        description: "Log"
        target: "flow://Log"
start_agent main:
    description: "Main"
    reasoning:
        instructions: ->
            | Route.
subagent worker:
    description: "Worker"
    before_reasoning:
        run @actions.Log
    reasoning:
        instructions: ->
            | Help.
        actions:
            Log: @actions.Log
`;
    expect(runTargetDiagnostics(text)).toEqual([]);
  });
});
