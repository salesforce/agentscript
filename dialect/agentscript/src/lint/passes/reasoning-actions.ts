/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Reasoning action analyzer — resolves all reasoning action references and
 * their action signatures for downstream validation passes.
 *
 * Currently handles @actions.X and @connected_subagent.X references explicitly.
 * TODO: Generalize to resolve any invocable namespace (based on schema
 * capabilities) instead of special-casing each namespace here.
 *
 * Store key: 'reasoning-actions'
 *
 * Diagnostic codes:
 *   missing-action-reference (Error)
 */

import type { AstNodeLike, AstRoot, NamedMap } from '@agentscript/language';
import {
  storeKey,
  schemaContextKey,
  resolveNamespaceKeys,
  resolveColinearAction,
  decomposeAtMemberExpression,
  isNamedMap,
  attachDiagnostic,
  lintDiagnostic,
} from '@agentscript/language';
import type { LintPass, PassStore } from '@agentscript/language';
import type { CstMeta, Range } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';
import { typeMapKey } from './type-map.js';
import type {
  ActionSignature,
  ConnectedAgentInfo,
  ParamInfo,
} from './type-map.js';

export interface ReasoningActionEntry {
  topicName: string;
  /** Referenced action name (from @actions.X or @connected_subagent.X). */
  refActionName: string;
  /** Which namespace the reference targets ('actions' or 'connected_subagent'). */
  namespace: 'actions' | 'connected_subagent';
  sig: ActionSignature;
  /** The ReasoningActionBlock AST node. */
  ra: Record<string, unknown>;
  statements: Array<Record<string, unknown>> | undefined;
  /** Range of the @actions.X expression (for missing-input diagnostics). */
  actionRefRange: Range | undefined;
}

interface RawReasoningAction {
  topicName: string;
  refActionName: string;
  /** Which namespace the reference targets ('actions' or 'connected_subagent'). */
  namespace: 'actions' | 'connected_subagent';
  ra: Record<string, unknown>;
  statements: Array<Record<string, unknown>> | undefined;
  actionRefRange: Range | undefined;
}

export const reasoningActionsKey =
  storeKey<ReasoningActionEntry[]>('reasoning-actions');

interface ReasoningActionBlockInfo {
  topicName: string;
  /** The ReasoningActionBlock AST node. */
  ra: Record<string, unknown>;
  /** Statements within the reasoning action block. */
  statements: Array<Record<string, unknown>> | undefined;
  /** Range of the reasoning action's colinear expression. */
  actionRefRange: Range | undefined;
}

export type SetVariablesEntry = ReasoningActionBlockInfo;

export const setVariablesEntriesKey = storeKey<SetVariablesEntry[]>(
  'set-variables-entries'
);

export type TransitionEntry = ReasoningActionBlockInfo;

export const transitionEntriesKey =
  storeKey<TransitionEntry[]>('transition-entries');

function* iterateReasoningActions(
  root: AstNodeLike,
  nodeKeys: Iterable<string>
): Generator<ReasoningActionBlockInfo> {
  for (const nodeKey of nodeKeys) {
    const nodeMap = root[nodeKey];
    if (!nodeMap || !isNamedMap(nodeMap)) continue;

    for (const [topicName, block] of nodeMap as NamedMap<unknown>) {
      if (!block || typeof block !== 'object') continue;
      const reasoning = (block as AstNodeLike).reasoning;
      if (!reasoning || typeof reasoning !== 'object') continue;

      const actions = (reasoning as Record<string, unknown>).actions;
      if (!actions || !isNamedMap(actions)) continue;

      for (const [, actionBlock] of actions as NamedMap<unknown>) {
        if (!actionBlock || typeof actionBlock !== 'object') continue;
        const ra = actionBlock as Record<string, unknown>;
        if (ra.__kind !== 'ReasoningActionBlock') continue;

        const valueCst = (ra.value as Record<string, unknown> | undefined)
          ?.__cst as CstMeta | undefined;
        yield {
          topicName,
          ra,
          statements: ra.statements as
            Array<Record<string, unknown>> | undefined,
          actionRefRange:
            valueCst?.range ?? (ra.__cst as CstMeta | undefined)?.range,
        };
      }
    }
  }
}

class ReasoningActionsAnalyzer implements LintPass {
  readonly id = reasoningActionsKey;
  readonly description =
    'Pre-resolves reasoning action references and their action signatures';
  readonly finalizeAfter = [typeMapKey];

  finalize(store: PassStore, root: AstRoot): void {
    const typeMap = store.get(typeMapKey);
    if (!typeMap) return;

    const ctx = store.get(schemaContextKey);
    if (!ctx) return;

    const raw: RawReasoningAction[] = [];
    const setVarEntries: SetVariablesEntry[] = [];
    const transitionEntries: TransitionEntry[] = [];
    const rootObj = root as AstNodeLike;

    // Support both 'subagent' (base dialect) and 'topic' (agentforce dialect).
    // Orchestrator reasoning actions use name-only action references, so they
    // must not run through the target-reference validation below.
    const reasoningNodeKeys = new Set([
      ...resolveNamespaceKeys('subagent', ctx),
      ...resolveNamespaceKeys('topic', ctx),
    ]);
    for (const entry of iterateReasoningActions(rootObj, reasoningNodeKeys)) {
      const { topicName, ra, statements, actionRefRange } = entry;

      // Check if the reasoning action has any colinear value at all.
      // A missing value means the author wrote something like:
      //   actions Find_Products:
      // without a target like @actions.X, @utils.transition, etc.
      if (!ra.value) {
        const raCst = ra.__cst as CstMeta | undefined;
        if (raCst) {
          attachDiagnostic(
            ra,
            lintDiagnostic(
              raCst.range,
              `Reasoning action is missing a target reference (e.g., @actions.Name, @utils.transition, @utils.setVariables)`,
              DiagnosticSeverity.Error,
              'missing-action-reference'
            )
          );
        }
        continue;
      }

      // Try @actions.X first
      const refActionName = resolveColinearAction(ra);
      if (refActionName) {
        raw.push({
          topicName,
          refActionName,
          namespace: 'actions',
          ra,
          statements,
          actionRefRange,
        });
        continue;
      }

      // Try @connected_subagent.X
      const decomposed = decomposeAtMemberExpression(ra.value);
      if (decomposed && decomposed.namespace === 'connected_subagent') {
        raw.push({
          topicName,
          refActionName: decomposed.property,
          namespace: 'connected_subagent',
          ra,
          statements,
          actionRefRange,
        });
      } else if (
        decomposed &&
        decomposed.namespace === 'utils' &&
        decomposed.property === 'setVariables'
      ) {
        setVarEntries.push(entry);
      } else if (
        decomposed &&
        decomposed.namespace === 'utils' &&
        decomposed.property === 'transition'
      ) {
        transitionEntries.push(entry);
      }
    }

    const orchestratorKeys = new Set(resolveNamespaceKeys('orchestrator', ctx));
    for (const entry of iterateReasoningActions(rootObj, orchestratorKeys)) {
      const decomposed = decomposeAtMemberExpression(entry.ra.value);
      if (decomposed?.namespace !== 'utils') continue;
      if (decomposed.property === 'setVariables') {
        setVarEntries.push(entry);
      } else if (decomposed.property === 'transition') {
        transitionEntries.push(entry);
      }
    }

    const entries: ReasoningActionEntry[] = [];
    for (const r of raw) {
      let sig: ActionSignature | undefined;

      if (r.namespace === 'actions') {
        sig = typeMap.actions.get(r.topicName)?.get(r.refActionName);
      } else if (r.namespace === 'connected_subagent') {
        const agentInfo = typeMap.connectedAgents.get(r.refActionName);
        if (agentInfo) {
          sig = connectedAgentSignature(agentInfo);
        }
      }

      if (!sig) continue;

      entries.push({
        topicName: r.topicName,
        refActionName: r.refActionName,
        namespace: r.namespace,
        sig,
        ra: r.ra,
        statements: r.statements,
        actionRefRange: r.actionRefRange,
      });
    }

    store.set(reasoningActionsKey, entries);
    store.set(setVariablesEntriesKey, setVarEntries);
    store.set(transitionEntriesKey, transitionEntries);
  }
}

export function reasoningActionsAnalyzer(): LintPass {
  return new ReasoningActionsAnalyzer();
}

/**
 * Build an ActionSignature from a connected agent's input and output
 * declarations. Definition-time defaults (e.g. `order_id: string =
 * @variables.Order_Id`) are treated as bound defaults — inputs with defaults
 * are optional at invocation.
 *
 * `outputs` is copied from the `outputs:` line, keeping each entry's type.
 * The map stays empty only when the block declares no outputs.
 */
function connectedAgentSignature(info: ConnectedAgentInfo): ActionSignature {
  const inputs = new Map<string, ParamInfo>();
  for (const [name, inputInfo] of info.inputs) {
    // Connected agent inputs without a default are always required.
    inputs.set(name, {
      type: inputInfo.type,
      hasDefault: inputInfo.hasDefault,
      isRequired: true,
    });
  }
  const outputs = new Map(info.outputs);
  return { inputs, outputs };
}
