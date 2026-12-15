/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * setVariables `set` form validation — `@utils.setVariables` assigns variables
 * through `with` clauses. A `set @variables.X = ...` statement inside it is
 * also accepted by the compiler, but:
 *
 * - `set @variables.X = ...` assigns the literal string "..." and never asks the
 *   LLM for a value (`...` is only meaningful in a `with` clause), so it is an
 *   error.
 * - Any other `set @variables.X = <value>` works, but `with X = <value>` is the
 *   canonical form, so it gets an Information diagnostic with a replacement.
 *
 * Covers setVariables actions in `subagent`, `topic`, and `orchestrator`
 * reasoning blocks. The ellipsis error is mirrored in
 * `packages/compiler/src/nodes/compile-set-variables.ts` as a safety net for
 * callers of raw `compile()`, which skips lint. Both emit the identical message
 * so `dedupeDiagnostics` collapses them to one diagnostic.
 *
 * Diagnostics: set-variables-set-ellipsis (Error),
 *              set-variables-prefer-with (Information)
 */

import type { LintPass } from '@agentscript/language';
import {
  defineRule,
  each,
  attachDiagnostic,
  extractVariableRef,
  lintDiagnostic,
} from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';
import { setVariablesEntriesKey } from './reasoning-actions.js';

type Node = Record<string, unknown>;

export function setVariablesSetFormRule(): LintPass {
  return defineRule({
    id: 'set-variables-set-form',
    description:
      "Flags 'set @variables.X = ...' in @utils.setVariables and prefers the 'with' form",
    deps: { entry: each(setVariablesEntriesKey) },

    run({ entry }) {
      for (const stmt of entry.statements ?? []) {
        if (stmt.__kind !== 'SetClause') continue;
        const range = (stmt.__cst as CstMeta | undefined)?.range;
        const varName = extractVariableRef(stmt.target);
        const value = stmt.value as Node | undefined;
        if (!range || !varName || !value) continue;

        if (value.__kind === 'Ellipsis') {
          attachDiagnostic(
            stmt,
            lintDiagnostic(
              range,
              `'...' can only be used in a 'with' clause. Use 'with ${varName} = ...' instead.`,
              DiagnosticSeverity.Error,
              'set-variables-set-ellipsis',
              { replacement: [`with ${varName} = ...`] }
            )
          );
          continue;
        }

        const valueText = (value.__cst as CstMeta | undefined)?.node.text;
        if (!valueText) continue;
        const replacement = `with ${varName} = ${valueText}`;
        attachDiagnostic(
          stmt,
          lintDiagnostic(
            range,
            `Prefer '${replacement}' over 'set' in @utils.setVariables.`,
            DiagnosticSeverity.Information,
            'set-variables-prefer-with',
            { replacement: [replacement] }
          )
        );
      }
    },
  });
}
