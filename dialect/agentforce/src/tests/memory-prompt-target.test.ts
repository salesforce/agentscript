/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Tests for the memory prompt reference scheme lint pass
 * (memoryPromptTargetSchemeRule). `context.memory.semantic.prompts.curate.target`
 * and `.reconcile.target` are `type://name` references, like an action's
 * `target` — authored with the same `prompt://` scheme used to reference a
 * prompt template from an action: the schema accepts any string, and the
 * supported-scheme allow-list is enforced here at authoring time.
 */

import { describe, expect, it } from 'vitest';
import { LintEngine } from '@agentscript/language';
import { defaultRules } from '../lint/passes/index.js';
import { parseWithDiagnostics, testSchemaCtx } from './test-utils.js';

const CODE = 'invalid-memory-prompt-target';

function memoryPromptDiagnostics(prompts: string[]) {
  // Each entry is a `field: "reference"` line; the reference lives under a nested
  // `target`, so expand `curate: "x"` into `curate:` + `    target: "x"`.
  const promptLines = prompts.flatMap(line => {
    const sep = line.indexOf(':');
    const field = line.slice(0, sep).trim();
    const value = line.slice(sep + 1).trim();
    return [
      `                ${field}:`,
      `                    target: ${value}`,
    ];
  });
  const text = [
    'context:',
    '    memory:',
    '        enabled: True',
    '        semantic:',
    '            prompts:',
    ...promptLines,
  ].join('\n');
  const parsed = parseWithDiagnostics(text);
  return new LintEngine({ passes: defaultRules() })
    .run(parsed.value, testSchemaCtx)
    .diagnostics.filter(d => d.code === CODE);
}

describe('memory prompt target scheme', () => {
  it('accepts prompt:// references for curate and reconcile', () => {
    const diagnostics = memoryPromptDiagnostics([
      'curate: "prompt://Custom_Curation_Prompt"',
      'reconcile: "prompt://Custom_Reconciliation_Prompt"',
    ]);
    expect(diagnostics).toHaveLength(0);
  });

  it('accepts references with surrounding whitespace (trimmed like the compiler)', () => {
    const diagnostics = memoryPromptDiagnostics([
      'curate: "  prompt://Custom_Curation_Prompt  "',
    ]);
    expect(diagnostics).toHaveLength(0);
  });

  it('flags a mixed-case scheme (scheme match is case-sensitive)', () => {
    const diagnostics = memoryPromptDiagnostics([
      'curate: "Prompt://Custom_Curation_Prompt"',
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain(
      'Memory prompt \'curate\' uses unsupported target scheme "Prompt://".'
    );
  });

  it('flags an unsupported scheme and lists the supported ones', () => {
    const diagnostics = memoryPromptDiagnostics(['curate: "random://test"']);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain(
      'Memory prompt \'curate\' uses unsupported target scheme "random://".'
    );
    expect(diagnostics[0].message).toContain('Supported schemes: prompt://.');
  });

  it('flags a bare name with no scheme as an invalid reference', () => {
    const diagnostics = memoryPromptDiagnostics([
      'reconcile: "Custom_Reconciliation_Prompt"',
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain(
      "Memory prompt 'reconcile' has an invalid reference"
    );
    expect(diagnostics[0].message).toContain(
      'Expected a URI with a supported scheme: prompt://.'
    );
  });

  it('flags a supported scheme with an empty name', () => {
    const diagnostics = memoryPromptDiagnostics(['curate: "prompt://"']);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain(
      'Memory prompt \'curate\' reference "prompt://" is missing a name'
    );
    expect(diagnostics[0].message).toContain("Expected 'prompt://<name>'.");
  });

  it('flags a supported scheme with a whitespace-only name', () => {
    const diagnostics = memoryPromptDiagnostics(['curate: "prompt://   "']);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain(
      "Memory prompt 'curate' reference"
    );
    expect(diagnostics[0].message).toContain('is missing a name');
  });

  it('flags curate and reconcile independently', () => {
    const diagnostics = memoryPromptDiagnostics([
      'curate: "random://a"',
      'reconcile: "flow://b"',
    ]);
    expect(diagnostics).toHaveLength(2);
  });

  it('does not flag when the prompts block is absent', () => {
    const text = ['context:', '    memory:', '        enabled: True'].join(
      '\n'
    );
    const parsed = parseWithDiagnostics(text);
    const diagnostics = new LintEngine({ passes: defaultRules() })
      .run(parsed.value, testSchemaCtx)
      .diagnostics.filter(d => d.code === CODE);
    expect(diagnostics).toHaveLength(0);
  });

  it('errors when a prompt block omits target (target is required)', () => {
    // A `curate:` with no `target` previously passed lint and compiled to an
    // empty prompts block without feedback; `target` is now required, so the
    // schema reports a missing-required-field error.
    const text = [
      'context:',
      '    memory:',
      '        enabled: True',
      '        semantic:',
      '            prompts:',
      '                curate:',
    ].join('\n');
    const parsed = parseWithDiagnostics(text);
    const diagnostics = new LintEngine({ passes: defaultRules() })
      .run(parsed.value, testSchemaCtx)
      .diagnostics.filter(
        d => d.code === 'missing-required-field' && d.message.includes('target')
      );
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});
