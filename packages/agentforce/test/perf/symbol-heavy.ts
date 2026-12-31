/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Synthetic symbol-heavy agent for the performance guard.
 *
 * The fixture corpus holds at most a few hundred symbols per script, so it
 * cannot surface costs that grow super-linearly with symbol count (e.g. a
 * name lookup that scans every entry). This generates one script with many
 * variables and actions, each referenced from instructions, `with` bindings
 * and `set` statements, so lookup and reference-resolution cost dominates.
 *
 * Deterministic: the same `count` always yields the same source.
 */

export const SYMBOL_HEAVY_COUNT = 2000;

export function generateSymbolHeavySource(count = SYMBOL_HEAVY_COUNT): string {
  const ids = Array.from({ length: count }, (_, i) => i);
  return [
    'system:',
    '  instructions: "You are a helpful assistant."',
    '  messages:',
    '    welcome: "Hello"',
    '    error: "Sorry, something went wrong."',
    '',
    'config:',
    '  developer_name: "SymbolHeavyAgent"',
    '  agent_type: "AgentforceServiceAgent"',
    '',
    'access:',
    '  default_agent_user: "agent_user@example.com"',
    '',
    'variables:',
    ...ids.map(i => `  var_${i}: mutable string = ""`),
    '',
    'start_agent main:',
    '  description: "Agent with many variables and actions"',
    '',
    '  actions:',
    ...ids.flatMap(i => [
      `    action_${i}:`,
      `      description: "Action ${i}"`,
      '      inputs:',
      '        value: string',
      '      outputs:',
      '        result: string',
      `      target: "flow://action_${i}"`,
    ]),
    '',
    '  reasoning:',
    '    instructions: ->',
    ...ids.map(
      i => `      ${i === 0 ? '|' : ' '} Value ${i}: {!@variables.var_${i}}`
    ),
    '',
    '    actions:',
    ...ids.flatMap(i => [
      `      call_${i}: @actions.action_${i}`,
      `        with value=@variables.var_${i}`,
      `        set @variables.var_${i} = @outputs.result`,
    ]),
    '',
  ].join('\n');
}
