/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { isIdentifier, isSubscriptExpression } from '@agentscript/language';

/**
 * Script type name → agent-dsl `StateVariableType` for a connected-agent
 * output. `id` stays `id`. State-variable compilation maps `id` to `string`,
 * which does not match `Output.type`.
 */
export const SCRIPT_TYPE_TO_OUTPUT_TYPE = {
  string: 'string',
  number: 'number',
  boolean: 'boolean',
  object: 'object',
  currency: 'currency',
  date: 'date',
  datetime: 'timestamp',
  timestamp: 'timestamp',
  id: 'id',
} as const;

export type ScriptOutputType =
  (typeof SCRIPT_TYPE_TO_OUTPUT_TYPE)[keyof typeof SCRIPT_TYPE_TO_OUTPUT_TYPE];

const OUTPUT_TYPE_BY_SCRIPT_TYPE: Record<string, ScriptOutputType> =
  SCRIPT_TYPE_TO_OUTPUT_TYPE;

/** Compiled output type for a script scalar, or undefined when it is not emitted. */
export function scriptOutputType(scalar: string): ScriptOutputType | undefined {
  return OUTPUT_TYPE_BY_SCRIPT_TYPE[scalar.toLowerCase()];
}

/**
 * Type name written on an `outputs:` entry.
 * `list[string]` yields `{ scalar: 'string', isList: true }`.
 * A quoted string or a numeric literal is not a type name.
 */
export function outputDeclarationType(
  type: unknown
): { scalar: string; isList: boolean } | undefined {
  if (isIdentifier(type)) return { scalar: type.name, isList: false };
  if (isSubscriptExpression(type)) {
    if (isIdentifier(type.index)) {
      return { scalar: type.index.name, isList: true };
    }
    if (isIdentifier(type.object)) {
      return { scalar: type.object.name, isList: true };
    }
  }
  return undefined;
}
