/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Tests for the agentforce `processors:` block — model settings for built-in
 * LLM steps outside the reasoning loop.
 */

import { describe, expect, test } from 'vitest';
import { resolveSchemaField } from '@agentscript/language';
import { AgentforceSchemaInfo } from '../schema.js';
import {
  parseWithDiagnostics,
  emitDocument,
  parseDocument,
} from './test-utils.js';

const processors = (...lines: string[]) =>
  ['processors:', ...lines.map(l => `    ${l}`)].join('\n');

const FULL = processors(
  'model_config:',
  '    model: "model://default"',
  'input:',
  '    short_circuit:',
  '        model_config:',
  '            model: "model://short"',
  '    concurrency_judge:',
  '        model_config:',
  '            model: "model://judge"',
  'output:',
  '    groundedness:',
  '        model_config:',
  '            model: "model://ground"',
  '            params:',
  '                temperature: 0',
  '    progress_indicators:',
  '        model_config:',
  '            model: "model://progress"'
);

describe('processors block', () => {
  test('parses every launch processor without diagnostics', () => {
    const result = parseWithDiagnostics(FULL);
    expect(result.diagnostics).toHaveLength(0);
    const p = result.value.processors;
    expect(p?.model_config?.model?.value).toBe('model://default');
    expect(p?.input?.short_circuit?.model_config?.model?.value).toBe(
      'model://short'
    );
    expect(p?.input?.concurrency_judge?.model_config?.model?.value).toBe(
      'model://judge'
    );
    expect(p?.output?.groundedness?.model_config?.model?.value).toBe(
      'model://ground'
    );
    expect(p?.output?.progress_indicators?.model_config?.model?.value).toBe(
      'model://progress'
    );
  });

  test('parses an empty processors block', () => {
    const result = parseWithDiagnostics(processors());
    expect(result.diagnostics).toHaveLength(0);
    expect(result.value.processors).toBeDefined();
  });

  test.each([
    {
      name: 'unknown processor',
      lines: [
        'input:',
        '    entity_detection:',
        '        model_config:',
        '            model: "model://x"',
      ],
      message: 'Unknown field `entity_detection` in processors input',
    },
    {
      name: 'processor in the wrong section',
      lines: [
        'input:',
        '    groundedness:',
        '        model_config:',
        '            model: "model://x"',
      ],
      message: 'Unknown field `groundedness` in processors input',
    },
    {
      name: 'section-level model_config',
      lines: ['output:', '    model_config:', '        model: "model://x"'],
      message: 'Unknown field `model_config` in processors output',
    },
    {
      name: 'unknown top-level key',
      lines: ['enabled: True'],
      message: 'Unknown field `enabled` in processors',
    },
  ])('reports unknown-field for $name', ({ lines, message }) => {
    const { diagnostics } = parseWithDiagnostics(processors(...lines));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: 'unknown-field', message });
  });

  test.each(['subagent', 'start_agent', 'topic'])(
    'is not accepted inside %s',
    kind => {
      const { diagnostics } = parseWithDiagnostics(`
${kind} main:
    description: "Main"
    processors:
        model_config:
            model: "model://x"
`);
      expect(diagnostics.map(d => d.code)).toContain('unknown-field');
    }
  );

  // Every processor shares one block, so each needs its own hover text.
  test.each([
    ['processors.model_config', 'Default model for every processor'],
    ['processors.input.short_circuit', 'Answers simple messages directly'],
    [
      'processors.input.short_circuit.model_config',
      'Model for this processor.',
    ],
    ['processors.input.concurrency_judge', 'Decides how to handle a new'],
    ['processors.output.groundedness', 'grounded in its sources'],
    ['processors.output.progress_indicators', 'Writes the progress messages'],
    ['model_config', 'Default model configuration for the agent.'],
  ])('%s has its own description', (path, expected) => {
    const resolved = resolveSchemaField(
      path.split('.'),
      AgentforceSchemaInfo.schema
    );
    expect(resolved?.field.__metadata?.description).toContain(expected);
  });

  test('round-trips through emit', () => {
    const emitted = emitDocument(parseDocument(FULL));
    expect(emitted.trim()).toBe(FULL.trim());
  });
});
