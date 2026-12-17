/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { compile } from '../src/compile.js';
import { checkSchemaConformance, parseSource } from './test-utils.js';
import { agentDslAuthoring } from '../src/types.js';
import { memoryUserAgentScopedSharingConfiguration } from '../src/generated/agent-dsl.js';

function compileMemory(semanticYaml: string) {
  const source = `
config:
    agent_name: "TestBot"

context:
    memory:
        enabled: True
${semanticYaml}

start_agent main:
    description: "Test"
`;
  const result = compile(parseSource(source));
  return {
    result,
    memory: result.output.agent_version.context?.memory,
  };
}

describe('context memory semantic sharing', () => {
  it('emits user_agent_scoped enabled: true', () => {
    const { result, memory } = compileMemory(`        semantic:
            sharing:
                user_agent_scoped:
                    enabled: True`);
    expect(result.diagnostics).toHaveLength(0);
    expect(memory?.semantic).toEqual({
      sharing: { user_agent_scoped: { enabled: true } },
    });
  });

  it('emits user_agent_scoped enabled: false', () => {
    const { result, memory } = compileMemory(`        semantic:
            sharing:
                user_agent_scoped:
                    enabled: False`);
    expect(result.diagnostics).toHaveLength(0);
    expect(memory?.semantic).toEqual({
      sharing: { user_agent_scoped: { enabled: false } },
    });
  });

  it('omits sharing when user_agent_scoped has no enabled', () => {
    const { result, memory } = compileMemory(`        semantic:
            sharing:
                user_agent_scoped:`);
    // The missing field is reported by the schema's required-field lint,
    // not by the compiler.
    expect(
      result.diagnostics.some(d => d.message.includes('user_agent_scoped'))
    ).toBe(false);
    expect(memory?.semantic).not.toHaveProperty('sharing');
  });

  it('keeps an empty sharing block as authored', () => {
    const { result, memory } = compileMemory(`        semantic:
            sharing:`);
    expect(result.diagnostics).toHaveLength(0);
    expect(memory?.semantic).toEqual({ sharing: {} });
  });

  it('omits sharing when semantic has none', () => {
    const { result, memory } = compileMemory(`        semantic:
            prompts:
                curate:
                    target: "prompt://Curate"`);
    expect(result.diagnostics).toHaveLength(0);
    expect(memory?.semantic).not.toHaveProperty('sharing');
  });

  it('keeps an empty semantic block without sharing', () => {
    const { memory } = compileMemory(`        semantic:`);
    expect(memory?.semantic).toEqual({});
  });

  it('coexists with prompts', () => {
    const { result, memory } = compileMemory(`        semantic:
            sharing:
                user_agent_scoped:
                    enabled: True
            prompts:
                reconcile:
                    target: "prompt://Reconcile"`);
    expect(result.diagnostics).toHaveLength(0);
    expect(memory?.semantic).toEqual({
      sharing: { user_agent_scoped: { enabled: true } },
      prompts: {
        reconcile: {
          invocation_target_type: 'generatePromptResponse',
          invocation_target_name: 'Reconcile',
        },
      },
    });
  });

  it('compiled output conforms to the generated agent-dsl zod schema', () => {
    const { result } = compileMemory(`        semantic:
            sharing:
                user_agent_scoped:
                    enabled: False`);
    expect(agentDslAuthoring.safeParse(result.output).success).toBe(true);
    expect(checkSchemaConformance(result.output)).toEqual([]);
  });

  it('zod schema requires enabled on user_agent_scoped', () => {
    expect(
      memoryUserAgentScopedSharingConfiguration.safeParse({}).success
    ).toBe(false);
    expect(
      memoryUserAgentScopedSharingConfiguration.safeParse({ enabled: true })
        .success
    ).toBe(true);
  });
});
