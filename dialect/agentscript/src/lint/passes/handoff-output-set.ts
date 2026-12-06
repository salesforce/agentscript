/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Hand-off output sets — a `set` on `@utils.transition to @connected_subagent`
 * runs before the target agent returns, so `@outputs` does not exist yet and
 * the compiler leaves the set out of the hand-off. Report it from lint so the
 * editor shows the error. A transition to a subagent or topic is not this
 * hand-off: that `after_response` message would not apply.
 *
 * Diagnostics: handoff-set-reads-outputs (Error)
 */

import type { LintPass } from '@agentscript/language';
import {
  defineRule,
  each,
  attachDiagnostic,
  lintDiagnostic,
  AtIdentifier,
  decomposeAtMemberExpression,
  forEachExpressionChild,
  isAstNodeLike,
} from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';
import { transitionEntriesKey } from './reasoning-actions.js';

export const HANDOFF_SET_MESSAGE =
  "A set that reads @outputs on a hand-off is not applied. Move it to the connected agent's after_response.";

type Statement = Record<string, unknown>;

/** Whether `expr` references `@outputs` anywhere. */
function readsOutputs(expr: unknown): boolean {
  if (expr instanceof AtIdentifier) return expr.name === 'outputs';
  if (!isAstNodeLike(expr)) return false;
  let found = false;
  forEachExpressionChild(expr, child => {
    found ||= readsOutputs(child);
  });
  return found;
}

/** Whether any `to` target in this transition is `@connected_subagent`. */
function targetsConnectedAgent(
  statements: readonly Statement[] | undefined
): boolean {
  if (!statements) return false;
  for (const stmt of statements) {
    const kind = stmt.__kind as string | undefined;
    if (kind === 'ToClause') {
      const ref = decomposeAtMemberExpression(stmt.target);
      if (ref?.namespace === 'connected_subagent') return true;
    } else if (kind === 'TransitionStatement') {
      if (targetsConnectedAgent(stmt.clauses as Statement[] | undefined)) {
        return true;
      }
    } else if (kind === 'IfStatement') {
      if (
        targetsConnectedAgent(stmt.body as Statement[] | undefined) ||
        targetsConnectedAgent(stmt.orelse as Statement[] | undefined)
      ) {
        return true;
      }
    }
  }
  return false;
}

function checkStatements(statements: readonly Statement[] | undefined): void {
  if (!statements) return;

  for (const stmt of statements) {
    const kind = stmt.__kind as string | undefined;
    if (kind === 'IfStatement') {
      checkStatements(stmt.body as Statement[] | undefined);
      checkStatements(stmt.orelse as Statement[] | undefined);
      continue;
    }
    if (kind !== 'SetClause' || !readsOutputs(stmt.value)) continue;

    const range = (stmt.__cst as CstMeta | undefined)?.range;
    if (!range) continue;

    attachDiagnostic(
      stmt,
      lintDiagnostic(
        range,
        HANDOFF_SET_MESSAGE,
        DiagnosticSeverity.Error,
        'handoff-set-reads-outputs'
      )
    );
  }
}

export function handoffOutputSetRule(): LintPass {
  return defineRule({
    id: 'handoff-output-set',
    description:
      'Flags a set that reads @outputs on a transition to @connected_subagent, which the hand-off does not apply',
    deps: { entry: each(transitionEntriesKey) },

    run({ entry }) {
      if (!targetsConnectedAgent(entry.statements)) return;
      checkStatements(entry.statements);
    },
  });
}
