/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { AstRoot, FieldType, AstNodeLike } from '../core/types.js';
import { DiagnosticSeverity, attachDiagnostic } from '../core/diagnostics.js';
import {
  storeKey,
  schemaContextKey,
  type LintPass,
  type PassStore,
} from '../core/analysis/lint-engine.js';
import { lintDiagnostic, blockHeaderRange } from './lint-utils.js';
import { walkSchema } from '../core/analysis/schema-walker.js';

function isRequired(fieldType: FieldType): boolean {
  return fieldType.__metadata?.required === true;
}

class RequiredFieldPass implements LintPass {
  readonly id = storeKey('required-fields');
  readonly description =
    'Validates that blocks contain all required fields from their schema';
  readonly requires = [schemaContextKey];

  run(store: PassStore, root: AstRoot): void {
    const ctx = store.get(schemaContextKey);
    if (!ctx) return;

    walkSchema(root, ctx.info.schema, {
      visitField(
        value: unknown,
        fieldType: FieldType,
        fieldName: string,
        instance: AstNodeLike
      ) {
        if (isRequired(fieldType) && value === undefined) {
          attachDiagnostic(
            instance,
            lintDiagnostic(
              blockHeaderRange(instance),
              `Missing required field '${fieldName}'`,
              DiagnosticSeverity.Error,
              'missing-required-field'
            )
          );
        }
      },
    });
  }
}

export function requiredFieldPass(): LintPass {
  return new RequiredFieldPass();
}
