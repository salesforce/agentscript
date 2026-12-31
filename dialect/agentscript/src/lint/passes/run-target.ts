/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  AstNodeLike,
  AstRoot,
  LintPass,
  NamedMap,
  PassStore,
} from '@agentscript/language';
import {
  attachDiagnostic,
  decomposeAtMemberExpression,
  isAstNodeLike,
  isNamedMap,
  lintDiagnostic,
  recurseAstChildren,
  resolveNamespaceKeys,
  schemaContextKey,
  storeKey,
  walkAstExpressions,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';

export const RUN_UTILS_CODE = 'run-utils-unsupported';
export const SUBAGENT_UNKNOWN_ACTION_CODE = 'subagent-unknown-action';

/** The statement that replaces `run @utils.<member>`. */
const UTILS_STATEMENTS: Record<string, string> = {
  escalate: 'escalate',
  transition: 'transition to @subagent.<name>',
  setVariables: 'set @variables.<name> = <value>',
  end_session: 'end_session',
};

/**
 * Message for `run @utils.X`. `@utils` members are reasoning-action targets;
 * deterministic logic uses their statement forms instead. The compiler uses
 * the same message, so the lint and compile diagnostics merge.
 */
export function runUtilsMessage(member: string): string {
  const statement = UTILS_STATEMENTS[member];
  return statement
    ? `'run' cannot target '@utils.${member}'. Use '${statement}' instead.`
    : `'run' cannot target '@utils.${member}'. Only '@actions' can be run.`;
}

/** Statements that are a bare keyword. */
const BARE_STATEMENTS: ReadonlySet<string> = new Set([
  'escalate',
  'end_session',
]);

/** A `reasoning.actions` entry that names no action definition. */
export interface ReasoningOnlyAction {
  /**
   * Diagnostic message for a `run` targeting it. The compiler emits the same
   * text, so the lint and compile diagnostics merge.
   */
  message: string;
  /**
   * Lines of the deterministic statement(s) that replace the `run`, when one
   * concrete replacement exists and loses nothing (the quick fix applies it
   * verbatim).
   */
  replacement?: string[];
}

type Equivalent =
  { statements: string[]; quickFix: boolean } | { llmFilled: string[] };

function emitExpression(expr: unknown): string | undefined {
  if (!isAstNodeLike(expr)) return undefined;
  const emit = (expr as { __emit?: (ctx: { indent: number }) => string })
    .__emit;
  return typeof emit === 'function'
    ? emit.call(expr, { indent: 0 })
    : undefined;
}

function bodyStatements(action: AstNodeLike): AstNodeLike[] {
  const statements: unknown[] = Array.isArray(action.statements)
    ? action.statements
    : [];
  return statements.filter(isAstNodeLike);
}

function hasEllipsis(expr: unknown): boolean {
  let found = false;
  walkAstExpressions(expr, node => {
    if (isAstNodeLike(node) && node.__kind === 'Ellipsis') found = true;
  });
  return found;
}

function withAsSet(clause: AstNodeLike): string | undefined {
  const value = emitExpression(clause.value);
  return value === undefined
    ? undefined
    : `set @variables.${String(clause.param)} = ${value}`;
}

/**
 * The deterministic statement(s) equivalent to a reasoning action, or the
 * `with` params the LLM fills when there is none. Undefined when the binding
 * has no known equivalent.
 */
function reasoningActionEquivalent(
  action: AstNodeLike,
  isDefined: (name: string) => boolean
): Equivalent | undefined {
  const ref = decomposeAtMemberExpression(action.value);
  if (!ref) return undefined;
  const body = bodyStatements(action);
  if (ref.namespace === 'actions') {
    // The alias's clauses must be carried over by hand, so no quick fix.
    return isDefined(ref.property)
      ? {
          statements: [`run @actions.${ref.property}`],
          quickFix: body.length === 0,
        }
      : undefined;
  }
  if (ref.namespace !== 'utils') return undefined;
  switch (ref.property) {
    case 'escalate':
    case 'end_session':
      return { statements: [ref.property], quickFix: true };
    case 'transition': {
      const target = emitExpression(
        body.find(s => s.__kind === 'ToClause')?.target
      );
      return target
        ? { statements: [`transition to ${target}`], quickFix: true }
        : undefined;
    }
    case 'setVariables': {
      const llmFilled = body
        .filter(s => s.__kind === 'WithClause' && hasEllipsis(s.value))
        .map(s => String(s.param));
      if (llmFilled.length > 0) return { llmFilled };
      // Each `with X = v` becomes `set @variables.X = v` and `set` lines are
      // kept, in order. Anything else (`if`, `available when`, `set ... = ...`)
      // has no flat equivalent.
      const statements: string[] = [];
      for (const s of body) {
        const statement =
          s.__kind === 'WithClause'
            ? withAsSet(s)
            : s.__kind === 'SetClause' && !hasEllipsis(s.value)
              ? emitExpression(s)
              : undefined;
        if (statement === undefined) return undefined;
        statements.push(statement);
      }
      return statements.length > 0 ? { statements, quickFix: true } : undefined;
    }
    default:
      return undefined;
  }
}

function reasoningOnlyAction(
  name: string,
  action: AstNodeLike,
  isDefined: (name: string) => boolean
): ReasoningOnlyAction {
  const base = `'run' target '${name}' is not an action defined in this subagent's 'actions'.`;
  const equivalent = reasoningActionEquivalent(action, isDefined);
  if (!equivalent) {
    return {
      message: `${base} Subagents can only run their own actions, or the agent-level actions they inherit.`,
    };
  }
  if ('llmFilled' in equivalent) {
    const params = equivalent.llmFilled.map(p => `'${p}'`).join(', ');
    return {
      message: `${base} It is a tool whose input ${params} is filled by the LLM, so it has no deterministic equivalent.`,
    };
  }
  const { statements, quickFix } = equivalent;
  // A bare keyword only parses as a statement inside a `->` procedure.
  const note = statements.some(s => BARE_STATEMENTS.has(s))
    ? " (inside a procedure '->' block)"
    : '';
  const list =
    statements.length === 1
      ? `'${statements[0]}' instead${note}.`
      : `these statements instead: ${statements.map(s => `'${s}'`).join('; ')}.`;
  return {
    message: `${base} Use ${list}`,
    ...(quickFix ? { replacement: statements } : {}),
  };
}

/**
 * Subagent `reasoning.actions` entries that name no action definition: neither
 * the subagent's own `actions` nor an inherited agent-level action.
 *
 * `reasoning.actions` binds LLM-callable tools (`@utils.escalate`,
 * `@utils.transition`, `@utils.setVariables`, `@actions.X` aliases), not
 * action definitions, so a deterministic `run` may not target them. For
 * `@utils.escalate` this matters most: its `__human__` handoff only fires after
 * an LLM tool call, so a `run` on it never escalates.
 */
export function reasoningOnlyActions(
  subagent: AstNodeLike,
  topLevelActions: { has(name: string): boolean } | undefined
): Map<string, ReasoningOnlyAction> {
  const found = new Map<string, ReasoningOnlyAction>();
  const reasoning = subagent.reasoning;
  if (!isAstNodeLike(reasoning) || !isNamedMap(reasoning.actions)) {
    return found;
  }
  const ownActions = isNamedMap(subagent.actions)
    ? subagent.actions
    : undefined;
  const isDefined = (name: string) =>
    !!ownActions?.has(name) || !!topLevelActions?.has(name);
  for (const [key, action] of reasoning.actions as NamedMap<unknown>) {
    if (isDefined(key) || !isAstNodeLike(action)) continue;
    found.set(key, reasoningOnlyAction(key, action, isDefined));
  }
  return found;
}

/** Call `visit` on every `run` statement under `value`. */
function forEachRun(value: unknown, visit: (run: AstNodeLike) => void): void {
  if (isAstNodeLike(value) && value.__kind === 'RunStatement') visit(value);
  recurseAstChildren(value, (_key, child) => forEachRun(child, visit));
}

function report(
  run: AstNodeLike,
  message: string,
  code: string,
  replacement?: string[]
): void {
  const target = isAstNodeLike(run.target) ? run.target : undefined;
  const range = target?.__cst?.range ?? run.__cst?.range;
  if (!range) return;
  attachDiagnostic(
    run,
    lintDiagnostic(range, message, DiagnosticSeverity.Error, code, {
      replacement,
    })
  );
}

class RunTargetPass implements LintPass {
  readonly id = storeKey<void>('run-target');
  readonly description =
    "Rejects `run` on an `@utils` member, and a subagent's `run @actions.X` when X is a reasoning action rather than an action definition.";

  run(store: PassStore, root: AstRoot): void {
    const rootObj = root as AstNodeLike;

    forEachRun(rootObj, run => {
      const ref = decomposeAtMemberExpression(run.target);
      if (ref?.namespace === 'utils') {
        report(run, runUtilsMessage(ref.property), RUN_UTILS_CODE);
      }
    });

    const ctx = store.get(schemaContextKey);
    if (!ctx) return;
    // 'subagent' (base dialect) and 'topic' (agentforce dialect).
    const keys = new Set([
      ...resolveNamespaceKeys('subagent', ctx),
      ...resolveNamespaceKeys('topic', ctx),
    ]);
    const topLevelActions = isNamedMap(rootObj.actions)
      ? rootObj.actions
      : undefined;

    for (const key of keys) {
      const blocks = rootObj[key];
      if (!isNamedMap(blocks)) continue;
      for (const [, block] of blocks as NamedMap<unknown>) {
        if (!isAstNodeLike(block)) continue;
        const reasoningOnly = reasoningOnlyActions(block, topLevelActions);
        if (reasoningOnly.size === 0) continue;
        forEachRun(block, run => {
          const ref = decomposeAtMemberExpression(run.target);
          const hit =
            ref?.namespace === 'actions'
              ? reasoningOnly.get(ref.property)
              : undefined;
          if (hit) {
            report(
              run,
              hit.message,
              SUBAGENT_UNKNOWN_ACTION_CODE,
              hit.replacement
            );
          }
        });
      }
    }
  }
}

export function runTargetPass(): LintPass {
  return new RunTargetPass();
}
