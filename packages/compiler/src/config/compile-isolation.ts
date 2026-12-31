/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { extractStringValue } from '../ast-helpers.js';

/**
 * Isolation configuration matching agent-dsl IsolationConfig.
 *
 * The dialect surface uses the exact agent-dsl `isolationMode` enum value, so
 * the parsed mode passes through to AgentJSON unchanged. The dialect requires
 * `mode`, because the reasoner only starts a micro virtual machine for it.
 */
export interface IsolationConfiguration {
  mode: 'microvm';
}

const ISOLATION_MODES: ReadonlyArray<IsolationConfiguration['mode']> = [
  'microvm',
];

function isIsolationMode(mode: string): mode is IsolationConfiguration['mode'] {
  return (ISOLATION_MODES as ReadonlyArray<string>).includes(mode);
}

/**
 * Compile the isolation block (nested under config) from AST to AgentJSON format.
 *
 * Isolation is version-specific, so the output maps to agent_version.isolation
 * rather than global_configuration (see compileAgentVersion). A missing or
 * unknown mode is already reported by the dialect (`missing-required-field`,
 * `constraint-enum`), so the block is omitted here without a second error
 * rather than emitted as an isolation that starts no micro virtual machine.
 */
export function compileIsolation(
  isolationBlock: unknown | undefined
): IsolationConfiguration | undefined {
  if (!isolationBlock) return undefined;

  const block = isolationBlock as Record<string, unknown>;
  const mode = extractStringValue(block.mode);
  return mode !== undefined && isIsolationMode(mode) ? { mode } : undefined;
}
