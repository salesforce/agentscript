/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Flags statements under `@utils.transition` that the compiler ignores.
 *
 * Diagnostics:
 *   handoff-set-reads-outputs (Error)
 *   transition-set-ignored (Warning)
 *   transition-statement-ignored (Warning)
 */

import type { LintPass } from '@agentscript/language';
import {
  AtIdentifier,
  attachDiagnostic,
  decomposeAtMemberExpression,
  defineRule,
  each,
  forEachExpressionChild,
  isAstNodeLike,
  lintDiagnostic,
} from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';
import { transitionEntriesKey } from './reasoning-actions.js';

const HANDOFF_SET_MESSAGE =
  "A set that reads @outputs on a hand-off is not applied. Move it to the connected agent's after_response.";
const TRANSITION_SET_IGNORED_MESSAGE =
  'A `set` under `@utils.transition` is not supported and will not be applied.';
const TRANSITION_STATEMENT_IGNORED_MESSAGE =
  'A statement under `@utils.transition` is not supported and will not be applied.';

type Statement = Record<string, unknown>;

function asStatementList(value: unknown): readonly Statement[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (candidate): candidate is Statement =>
      typeof candidate === 'object' && candidate !== null
  );
}

function nestedStatementLists(
  statement: Statement
): readonly (readonly Statement[])[] {
  switch (statement.__kind) {
    case 'IfStatement':
      return [
        asStatementList(statement.body),
        asStatementList(statement.orelse),
      ];
    case 'RenderStatement':
    case 'RunStatement':
    case 'WhenStatement':
      return [asStatementList(statement.body)];
    default:
      return [];
  }
}

function readsOutputs(expression: unknown): boolean {
  if (expression instanceof AtIdentifier) return expression.name === 'outputs';
  if (!isAstNodeLike(expression)) return false;

  let found = false;
  forEachExpressionChild(expression, child => {
    found ||= readsOutputs(child);
  });
  return found;
}

/** Whether the transition has a compiler-recognized connected-agent target. */
function targetsConnectedAgent(
  statements: readonly Statement[] | undefined
): boolean {
  if (!statements) return false;

  for (const statement of statements) {
    if (statement.__kind === 'ToClause') {
      const target = decomposeAtMemberExpression(statement.target);
      if (target?.namespace === 'connected_subagent') return true;
    } else if (statement.__kind === 'TransitionStatement') {
      for (const clause of asStatementList(statement.clauses)) {
        if (clause.__kind !== 'ToClause') continue;
        const target = decomposeAtMemberExpression(clause.target);
        if (target?.namespace === 'connected_subagent') return true;
      }
    }
  }

  return false;
}

function attachIgnoredStatementWarning(statement: Statement): void {
  const cst = statement.__cst as CstMeta | undefined;
  const range = cst?.range;
  if (!range) return;

  const firstLine = cst.node?.text?.split(/\r?\n/, 1)[0];
  const headerRange =
    range.start.line === range.end.line || firstLine === undefined
      ? range
      : {
          start: range.start,
          end: {
            line: range.start.line,
            character: range.start.character + firstLine.length,
          },
        };

  attachDiagnostic(
    statement,
    lintDiagnostic(
      headerRange,
      TRANSITION_STATEMENT_IGNORED_MESSAGE,
      DiagnosticSeverity.Warning,
      'transition-statement-ignored'
    )
  );
}

function attachIgnoredSetDiagnostic(
  statement: Statement,
  isConnectedAgentTransition: boolean
): void {
  const range = (statement.__cst as CstMeta | undefined)?.range;
  if (!range) return;

  const isUnreadableHandoffOutput =
    isConnectedAgentTransition && readsOutputs(statement.value);
  attachDiagnostic(
    statement,
    lintDiagnostic(
      range,
      isUnreadableHandoffOutput
        ? HANDOFF_SET_MESSAGE
        : TRANSITION_SET_IGNORED_MESSAGE,
      isUnreadableHandoffOutput
        ? DiagnosticSeverity.Error
        : DiagnosticSeverity.Warning,
      isUnreadableHandoffOutput
        ? 'handoff-set-reads-outputs'
        : 'transition-set-ignored'
    )
  );
}

/** Find ignored sets inside a statement the compiler drops as a whole. */
function checkNestedSets(
  statements: readonly Statement[],
  readsHandoffOutputs: boolean
): void {
  if (!statements) return;

  for (const statement of statements) {
    if (statement.__kind === 'SetClause') {
      attachIgnoredSetDiagnostic(statement, readsHandoffOutputs);
    }

    const nestedReadsHandoffOutputs =
      readsHandoffOutputs && statement.__kind !== 'RunStatement';
    for (const nested of nestedStatementLists(statement)) {
      checkNestedSets(nested, nestedReadsHandoffOutputs);
    }
  }
}

function checkTransitionStatements(
  statements: readonly Statement[] | undefined
): void {
  if (!statements) return;

  const isConnectedAgentTransition = targetsConnectedAgent(statements);
  for (const statement of statements) {
    switch (statement.__kind) {
      case 'ToClause':
      case 'AvailableWhen':
      case 'UnknownStatement':
        break;
      case 'SetClause':
        attachIgnoredSetDiagnostic(statement, isConnectedAgentTransition);
        break;
      case 'TransitionStatement':
        for (const clause of asStatementList(statement.clauses)) {
          if (clause.__kind === 'WithClause') {
            attachIgnoredStatementWarning(clause);
          }
        }
        break;
      default: {
        attachIgnoredStatementWarning(statement);
        const nestedReadsHandoffOutputs =
          isConnectedAgentTransition && statement.__kind !== 'RunStatement';
        for (const nested of nestedStatementLists(statement)) {
          checkNestedSets(nested, nestedReadsHandoffOutputs);
        }
        break;
      }
    }
  }
}

export function transitionIgnoredStatementsRule(): LintPass {
  return defineRule({
    id: 'transition-ignored-statements',
    description:
      'Reports statements under @utils.transition that are ignored at runtime',
    deps: { entry: each(transitionEntriesKey) },

    run({ entry }) {
      checkTransitionStatements(entry.statements);
    },
  });
}
