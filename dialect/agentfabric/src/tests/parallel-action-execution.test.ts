/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { DiagnosticSeverity } from '@agentscript/language';
import { AgentFabricSchema } from '../schema.js';
import { parseWithDiagnostics } from './test-utils.js';

function deprecatedFields(source: string) {
  const result = parseWithDiagnostics(source, AgentFabricSchema);
  return result.diagnostics.filter(d => d.code === 'deprecated-field');
}

describe('parallel_action_execution deprecation', () => {
  it('warns when config uses parallel_tool_execution', () => {
    const deprecated = deprecatedFields(`
config:
  agent_name: "test-agent"
  parallel_tool_execution: True
`);
    expect(deprecated).toHaveLength(1);
    expect(deprecated[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(deprecated[0].message).toBe(
      "'parallel_tool_execution' is deprecated: Use parallel_action_execution."
    );
    expect(deprecated[0].data?.replacement).toBe('parallel_action_execution');
  });

  it('warns when a reasoning block uses parallel_tool_execution', () => {
    const deprecated = deprecatedFields(`
config:
  agent_name: "test-agent"

subagent main:
  description: "Main agent"
  reasoning:
    instructions: -> | Do something.
    parallel_tool_execution: True
`);
    expect(deprecated).toHaveLength(1);
    expect(deprecated[0].message).toContain('parallel_action_execution');
  });

  it('does not warn when only parallel_action_execution is used', () => {
    const deprecated = deprecatedFields(`
config:
  agent_name: "test-agent"
  parallel_action_execution: True

subagent main:
  description: "Main agent"
  reasoning:
    instructions: -> | Do something.
    parallel_action_execution: @variables.user_tier == "gold"
`);
    expect(deprecated).toHaveLength(0);
  });
});
