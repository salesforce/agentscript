/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * processors compilation tests — the top-level `processors:` block compiles
 * into agent_version.processors (agent-dsl ProcessorsConfiguration).
 */
import { describe, it, expect } from 'vitest';
import { compile } from '../src/compile.js';
import { snakeKeysToCamel } from '../src/snake-to-camel.js';
import { agentDslAuthoring } from '../src/types.js';
import { parseSource } from './test-utils.js';

const agent = (block: string) => `
config:
    developer_name: "test_agent"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"
model_config:
    model: "model://reasoning"
${block}
start_agent main:
    description: "Test agent"
`;

const FULL = `
processors:
    model_config:
        model: "model://default"
    input:
        short_circuit:
            model_config:
                model: "model://short"
        concurrency_judge:
            model_config:
                params:
                    temperature: 0.2
                    max_tokens: 100
    output:
        groundedness:
            model_config:
                model: "model://ground"
        progress_indicators:
            model_config:
                model: "model://progress"
`;

describe('processors: compilation', () => {
  it('compiles the default and every launch processor', () => {
    const { output, diagnostics } = compile(parseSource(agent(FULL)));
    expect(diagnostics.filter(d => d.severity === 1)).toEqual([]);
    expect(output.agent_version.processors).toEqual({
      model_configuration: { model_ref: 'default' },
      input: {
        short_circuit: { model_configuration: { model_ref: 'short' } },
        concurrency_judge: {
          model_configuration: {
            model_ref: null,
            configuration: { temperature: 0.2, max_tokens: 100 },
          },
        },
      },
      output: {
        groundedness: { model_configuration: { model_ref: 'ground' } },
        progress_indicators: { model_configuration: { model_ref: 'progress' } },
      },
    });
  });

  it('never folds the root model_config into processors', () => {
    const { output } = compile(
      parseSource(
        agent(`
processors:
    output:
        groundedness:
            model_config:
                model: "model://ground"
`)
      )
    );
    expect(output.agent_version.processors).toEqual({
      output: {
        groundedness: { model_configuration: { model_ref: 'ground' } },
      },
    });
  });

  it('omits processors when no block is authored', () => {
    const { output } = compile(parseSource(agent('')));
    expect('processors' in output.agent_version).toBe(false);
  });

  it.each([
    { name: 'empty block', block: 'processors:\n' },
    {
      name: 'empty sections',
      block: 'processors:\n    input:\n    output:\n',
    },
    {
      name: 'processor without model_config',
      block: 'processors:\n    output:\n        groundedness:\n',
    },
  ])('omits processors for $name', ({ block }) => {
    const { output } = compile(parseSource(agent(block)));
    expect('processors' in output.agent_version).toBe(false);
  });

  it('reports a model URI without a scheme', () => {
    const { diagnostics } = compile(
      parseSource(
        agent(`
processors:
    model_config:
        model: "no-scheme"
`)
      )
    );
    expect(
      diagnostics.some(
        d => d.severity === 1 && d.message.includes('must include a scheme')
      )
    ).toBe(true);
  });

  it('output validates against the agent-dsl schema', () => {
    const { output } = compile(parseSource(agent(FULL)));
    expect(agentDslAuthoring.safeParse(output).success).toBe(true);
  });

  it('maps model_config to modelConfiguration.modelRef in camelCase output', () => {
    const result = compile(parseSource(agent(FULL)));
    const camel = snakeKeysToCamel(
      result.output,
      result.ranges,
      agentDslAuthoring
    ).value as { agentVersion: { processors?: Record<string, unknown> } };
    expect(camel.agentVersion.processors).toEqual({
      modelConfiguration: { modelRef: 'default' },
      input: {
        shortCircuit: { modelConfiguration: { modelRef: 'short' } },
        concurrencyJudge: {
          // Param keys are author data and keep their spelling.
          modelConfiguration: {
            modelRef: null,
            configuration: { temperature: 0.2, max_tokens: 100 },
          },
        },
      },
      output: {
        groundedness: { modelConfiguration: { modelRef: 'ground' } },
        progressIndicators: { modelConfiguration: { modelRef: 'progress' } },
      },
    });
  });
});
