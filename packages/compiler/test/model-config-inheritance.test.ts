/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { compile } from '../src/compile.js';
import { DiagnosticSeverity } from '../src/diagnostics.js';
import { parseSource, findNode } from './test-utils.js';

function compileSource(source: string) {
  return compile(parseSource(source));
}

function subagentWithParams(params: string) {
  return `
config:
    developer_name: "TestAgent"

subagent probe:
    description: "Probe"
    model_config:
        model: "model://gpt-4"
        params:
${params
  .split('\n')
  .map(line => (line.trim() ? `            ${line}` : line))
  .join('\n')}
    reasoning:
        instructions: ->
            | Help
`;
}

function warningsOf(source: string) {
  const { diagnostics } = compileSource(source);
  return diagnostics
    .filter(d => d.severity === DiagnosticSeverity.Warning)
    .map(d => d.message);
}

describe('SubAgent model_config inheritance', () => {
  describe('Scenario 1: Topic-only model_config', () => {
    it('should apply model_config only to topic with explicit config', () => {
      const source = `
config:
    developer_name: "TestAgent"

subagent order_management:
    description: "Order management"
    model_config:
        model: "model://gpt-4"
        params:
            temperature: 0.7
    reasoning:
        instructions: ->
            | Help with orders

subagent billing:
    description: "Billing support"
    reasoning:
        instructions: ->
            | Help with billing
`;
      const { output } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');
      const billingNode = findNode(output, 'billing', 'subagent');
      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeDefined();
      expect(orderNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(orderNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
      });

      // billing should NOT have model_config
      expect(billingNode).toBeDefined();
      expect(billingNode.model_configuration).toBeUndefined();
    });
  });

  describe('Scenario 2: Global-only model_config', () => {
    it('should apply global model_config to all SubAgent nodes', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7
        max_tokens: 2000

subagent order_management:
    description: "Order management"
    reasoning:
        instructions: ->
            | Help with orders

subagent billing:
    description: "Billing support"
    reasoning:
        instructions: ->
            | Help with billing
`;
      const { output } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');
      const billingNode = findNode(output, 'billing', 'subagent');

      // Both nodes should inherit global config
      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeDefined();
      expect(orderNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(orderNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
        max_tokens: 2000,
      });

      expect(billingNode).toBeDefined();
      expect(billingNode.model_configuration).toBeDefined();
      expect(billingNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(billingNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
        max_tokens: 2000,
      });
    });

    it('should apply global params-only config (no model) to all nodes', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    params:
        max_tokens: 2000

subagent order_management:
    description: "Order management"
    reasoning:
        instructions: ->
            | Help with orders

subagent billing:
    description: "Billing support"
    reasoning:
        instructions: ->
            | Help with billing
`;
      const { output, diagnostics } = compileSource(source);

      // Params-only global config is valid: no warning about a missing model.
      expect(diagnostics.some(d => /no model specified/i.test(d.message))).toBe(
        false
      );

      const orderNode = findNode(output, 'order_management', 'subagent');
      const billingNode = findNode(output, 'billing', 'subagent');

      // Both nodes inherit the global params with no model_ref.
      expect(orderNode.model_configuration).toBeDefined();
      expect(orderNode.model_configuration!.model_ref).toBeNull();
      expect(orderNode.model_configuration!.configuration).toEqual({
        max_tokens: 2000,
      });

      expect(billingNode.model_configuration).toBeDefined();
      expect(billingNode.model_configuration!.model_ref).toBeNull();
      expect(billingNode.model_configuration!.configuration).toEqual({
        max_tokens: 2000,
      });
    });
  });

  describe('Scenario 3: Mixed inheritance (global + overrides)', () => {
    it('should merge global and topic configs with topic winning', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7
        max_tokens: 2000

subagent order_management:
    description: "Order management"
    model_config:
        params:
            temperature: 0.9
    reasoning:
        instructions: ->
            | Help with orders

subagent billing:
    description: "Billing support"
    reasoning:
        instructions: ->
            | Help with billing
`;
      const { output } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');
      const billingNode = findNode(output, 'billing', 'subagent');

      // order_management: topic params override global (temperature), inherit max_tokens
      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeDefined();
      expect(orderNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(orderNode.model_configuration!.configuration).toEqual({
        temperature: 0.9,
        max_tokens: 2000,
      });

      // billing: inherits global config unchanged
      expect(billingNode).toBeDefined();
      expect(billingNode.model_configuration).toBeDefined();
      expect(billingNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(billingNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
        max_tokens: 2000,
      });
    });

    it('should override model_ref when topic specifies different model', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7

subagent order_management:
    description: "Order management"
    model_config:
        model: "model://gpt-3.5-turbo"
    reasoning:
        instructions: ->
            | Help with orders
`;
      const { output } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');

      // Topic model_ref overrides global
      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeDefined();
      expect(orderNode.model_configuration!.model_ref).toBe('gpt-3.5-turbo');
      // Global params still inherited
      expect(orderNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
      });
    });

    it('should handle topic params without model_ref', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7
        max_tokens: 2000

subagent order_management:
    description: "Order management"
    model_config:
        params:
            temperature: 0.5
            top_p: 0.9
    reasoning:
        instructions: ->
            | Help with orders
`;
      const { output } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');

      // Should inherit global model_ref, merge params
      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeDefined();
      expect(orderNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(orderNode.model_configuration!.configuration).toEqual({
        temperature: 0.5, // Topic override
        max_tokens: 2000, // Inherited from global
        top_p: 0.9, // New param from topic
      });
    });
  });

  describe('RouterNode compatibility', () => {
    it('should not break existing router node behavior', () => {
      const source = `
config:
    developer_name: "TestAgent"
    default_agent_user: "test@example.com"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7

start_agent router:
    description: "Router"
    model_config:
        model: "model://sfdc_ai__DefaultEinsteinHyperClassifier"
        params:
            temperature: 0.9
    reasoning:
        instructions: ->
            | Route
        actions:
            go_support: @utils.transition to @subagent.support
                description: "Go to support"

subagent support:
    description: "Support"
    reasoning:
        instructions: ->
            | Help
`;
      const { output } = compileSource(source);

      const routerNode = findNode(output, 'router', 'router');
      const supportNode = findNode(output, 'support', 'subagent');

      // Router should use its own config (override global)
      expect(routerNode).toBeDefined();
      expect(routerNode.type).toBe('router');
      expect(routerNode.model_configuration).toBeDefined();
      expect(routerNode.model_configuration!.model_ref).toBe(
        'sfdc_ai__DefaultEinsteinHyperClassifier'
      );
      expect(routerNode.model_configuration!.configuration).toEqual({
        temperature: 0.9,
      });

      // Support (SubAgent) inherits global
      expect(supportNode).toBeDefined();
      expect(supportNode.type).toBe('subagent');
      expect(supportNode.model_configuration).toBeDefined();
      expect(supportNode.model_configuration!.model_ref).toBe('gpt-4');
      expect(supportNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
      });
    });

    it('should handle router with global config but no topic override', () => {
      const source = `
config:
    developer_name: "TestAgent"
    default_agent_user: "test@example.com"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7

start_agent router:
    description: "Router"
    model_config:
        model: "model://sfdc_ai__DefaultEinsteinHyperClassifier"
    reasoning:
        instructions: ->
            | Route
        actions:
            go_support: @utils.transition to @subagent.support
                description: "Go to support"

subagent support:
    description: "Support"
    reasoning:
        instructions: ->
            | Help
`;
      const { output } = compileSource(source);

      const routerNode = findNode(output, 'router', 'router');

      // Router should use its model but inherit global params
      expect(routerNode).toBeDefined();
      expect(routerNode.model_configuration!.model_ref).toBe(
        'sfdc_ai__DefaultEinsteinHyperClassifier'
      );
      expect(routerNode.model_configuration!.configuration).toEqual({
        temperature: 0.7,
      });
    });
  });

  describe('Edge cases', () => {
    it('should return undefined when neither global nor topic has config', () => {
      const source = `
config:
    developer_name: "TestAgent"

subagent order_management:
    description: "Order management"
    reasoning:
        instructions: ->
            | Help with orders
`;
      const { output } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');

      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeUndefined();
    });

    it('should have undefined model_configuration on all nodes when no config defined', () => {
      const source = `
config:
    developer_name: "TestAgent"

subagent topic1:
    description: "Topic 1"
    reasoning:
        instructions: -> | Help 1

subagent topic2:
    description: "Topic 2"
    reasoning:
        instructions: -> | Help 2

subagent topic3:
    description: "Topic 3"
    reasoning:
        instructions: -> | Help 3
`;
      const { output } = compileSource(source);

      const topic1 = findNode(output, 'topic1', 'subagent');
      const topic2 = findNode(output, 'topic2', 'subagent');
      const topic3 = findNode(output, 'topic3', 'subagent');

      expect(topic1).toBeDefined();
      expect(topic1.model_configuration).toBeUndefined();

      expect(topic2).toBeDefined();
      expect(topic2.model_configuration).toBeUndefined();

      expect(topic3).toBeDefined();
      expect(topic3.model_configuration).toBeUndefined();
    });

    it('should reject model URI without scheme', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    model: "gpt-4"

subagent order_management:
    description: "Order management"
    reasoning:
        instructions: ->
            | Help with orders
`;
      const { output, diagnostics } = compileSource(source);

      const orderNode = findNode(output, 'order_management', 'subagent');

      // Should have undefined model_config due to validation error
      expect(orderNode).toBeDefined();
      expect(orderNode.model_configuration).toBeUndefined();

      // Should have error diagnostic
      expect(
        diagnostics.some(
          d =>
            d.message.includes('Model URI must include a scheme') &&
            d.message.includes('gpt-4')
        )
      ).toBe(true);
    });

    it('should handle multiple topics with mixed configs', () => {
      const source = `
config:
    developer_name: "TestAgent"

model_config:
    model: "model://gpt-4"
    params:
        temperature: 0.7
        max_tokens: 2000

subagent topic1:
    description: "Topic 1"
    reasoning:
        instructions: -> | Help 1

subagent topic2:
    description: "Topic 2"
    model_config:
        params:
            temperature: 0.9
    reasoning:
        instructions: -> | Help 2

subagent topic3:
    description: "Topic 3"
    model_config:
        model: "model://gpt-3.5-turbo"
        params:
            max_tokens: 1000
    reasoning:
        instructions: -> | Help 3

subagent topic4:
    description: "Topic 4"
    reasoning:
        instructions: -> | Help 4
`;
      const { output } = compileSource(source);

      const topic1 = findNode(output, 'topic1', 'subagent');
      const topic2 = findNode(output, 'topic2', 'subagent');
      const topic3 = findNode(output, 'topic3', 'subagent');
      const topic4 = findNode(output, 'topic4', 'subagent');

      // topic1: inherits global config
      expect(topic1.model_configuration).toEqual({
        model_ref: 'gpt-4',
        configuration: { temperature: 0.7, max_tokens: 2000 },
      });

      // topic2: inherits model_ref, overrides temperature, keeps max_tokens
      expect(topic2.model_configuration).toEqual({
        model_ref: 'gpt-4',
        configuration: { temperature: 0.9, max_tokens: 2000 },
      });

      // topic3: overrides model and max_tokens, inherits temperature
      expect(topic3.model_configuration).toEqual({
        model_ref: 'gpt-3.5-turbo',
        configuration: { temperature: 0.7, max_tokens: 1000 },
      });

      // topic4: inherits global config
      expect(topic4.model_configuration).toEqual({
        model_ref: 'gpt-4',
        configuration: { temperature: 0.7, max_tokens: 2000 },
      });
    });
  });
});

describe('issue #101: empty model parameter values', () => {
  it('preserves nested empty values inherited from global parameters', () => {
    const { output, diagnostics } = compileSource(`
config:
    developer_name: "TestAgent"
model_config:
    model: "model://gpt-4"
    params:
        profile: {"empty": {}, "full": {"n": 1}}
start_agent main:
    description: "Entry point"
subagent support:
    description: "Support"
    reasoning:
        instructions: ->
            | Help with requests
`);

    expect(diagnostics.filter(d => d.severity === 1)).toEqual([]);
    expect(
      findNode(output, 'support', 'subagent').model_configuration
    ).toStrictEqual({
      model_ref: 'gpt-4',
      configuration: { profile: { empty: {}, full: { n: 1 } } },
    });
  });

  it('allows an empty topic parameter to override a populated global value', () => {
    const { output, diagnostics } = compileSource(`
config:
    developer_name: "TestAgent"
model_config:
    model: "model://gpt-4"
    params:
        profile: {"n": 1}
        temperature: 0.7
start_agent main:
    description: "Entry point"
subagent support:
    description: "Support"
    model_config:
        params:
            profile: {}
    reasoning:
        instructions: ->
            | Help with requests
`);

    expect(diagnostics.filter(d => d.severity === 1)).toEqual([]);
    expect(
      findNode(output, 'support', 'subagent').model_configuration
    ).toStrictEqual({
      model_ref: 'gpt-4',
      configuration: { profile: {}, temperature: 0.7 },
    });
  });
});

describe('Unsupported model_config params values', () => {
  // An identifier is not a literal the compiler can evaluate, so it is
  // dropped. This must be true whether it sits directly under `params` or
  // inside a list or dict there: in every position the author loses a value
  // and the warning is the only thing that tells them.
  const UNSUPPORTED = 'Unsupported parameter value type "Identifier"';

  it('warns when a top-level param value is unsupported', () => {
    const warnings = warningsOf(
      subagentWithParams('temperature: 0.7\nstop: some_variable')
    );
    expect(warnings).toEqual([expect.stringContaining(UNSUPPORTED)]);
  });

  it('warns when an unsupported value sits inside a list param', () => {
    const source = subagentWithParams('stop: [some_variable, "x"]');
    const warnings = warningsOf(source);

    expect(warnings).toEqual([expect.stringContaining(UNSUPPORTED)]);

    // The supported element is still emitted; only the unsupported one goes.
    const node = findNode(compileSource(source).output, 'probe', 'subagent');
    expect(node.model_configuration?.configuration).toEqual({ stop: ['x'] });
  });

  it('warns when an unsupported value sits inside a dict param', () => {
    const source = subagentWithParams('extra: {a: some_variable, b: 1}');
    const warnings = warningsOf(source);

    expect(warnings).toEqual([expect.stringContaining(UNSUPPORTED)]);

    const node = findNode(compileSource(source).output, 'probe', 'subagent');
    expect(node.model_configuration?.configuration).toEqual({
      extra: { b: 1 },
    });
  });

  it('warns once per unsupported value, however deep', () => {
    const source = subagentWithParams(
      'a: [some_variable, 1]\nb: {k: [some_variable]}'
    );
    const warnings = warningsOf(source);

    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toContain(UNSUPPORTED);
    }
  });

  it('does not warn for supported nested values', () => {
    // Booleans are `True`/`False` in AgentScript; a lowercase `true` is an
    // identifier, and so would (correctly) be reported as unsupported.
    const warnings = warningsOf(
      subagentWithParams('stop: ["a", "b"]\nextra: {k: [1, 2, True]}')
    );
    expect(warnings).toEqual([]);
  });
});
