/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * `enabled` on `context.memory.semantic.sharing.user_agent_scoped` is required,
 * so a scope block without it reports a missing-required-field error.
 */

import { describe, expect, it } from 'vitest';
import { LintEngine } from '@agentscript/language';
import { defaultRules } from '../lint/passes/index.js';
import { parseWithDiagnostics, testSchemaCtx } from './test-utils.js';

function missingEnabled(scopeLines: string[]) {
  const text = [
    'context:',
    '    memory:',
    '        enabled: True',
    '        semantic:',
    '            sharing:',
    '                user_agent_scoped:',
    ...scopeLines,
  ].join('\n');
  const parsed = parseWithDiagnostics(text);
  return new LintEngine({ passes: defaultRules() })
    .run(parsed.value, testSchemaCtx)
    .diagnostics.filter(
      d => d.code === 'missing-required-field' && d.message.includes('enabled')
    );
}

describe('memory sharing user_agent_scoped', () => {
  it('errors when enabled is omitted', () => {
    expect(missingEnabled([]).length).toBeGreaterThan(0);
  });

  it('accepts a block with enabled', () => {
    expect(missingEnabled(['                    enabled: True'])).toHaveLength(
      0
    );
  });
});
