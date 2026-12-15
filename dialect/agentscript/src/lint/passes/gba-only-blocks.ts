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
  PassStore,
} from '@agentscript/language';
import {
  attachDiagnostic,
  isAstNodeLike,
  isNamedMap,
  lintDiagnostic,
  schemaContextKey,
  storeKey,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';

function rangeOf(node: AstNodeLike) {
  return (
    node.__cst?.range ?? {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    }
  );
}

function getStringValue(node: unknown): string | undefined {
  if (
    !isAstNodeLike(node) ||
    !node.__kind ||
    !['StringLiteral', 'TemplateExpression'].includes(node.__kind) ||
    typeof node.value !== 'string' ||
    node.value.trim().length === 0
  ) {
    return undefined;
  }
  return node.value;
}

function attachError(node: AstNodeLike, block: string): void {
  attachDiagnostic(
    node,
    lintDiagnostic(
      rangeOf(node),
      `'${block}' is only allowed for GoalBasedAgent. Set 'agent_type: "GoalBasedAgent"' in the config block.`,
      DiagnosticSeverity.Error,
      `gba-only-${block}`
    )
  );
}

const GBA_AGENT_TYPE = 'GoalBasedAgent';

const NODE_BLOCK_KEYS = ['subagent', 'start_agent'] as const;

export interface GbaOnlyBlocksOptions {
  /**
   * Whether the agent runs in isolation. An isolated agent may use the
   * orchestrator whatever its agent type, and the dialect's isolation rules
   * report `actions`, `bundles`, `subagent` and `start_agent`, so this pass
   * leaves them alone. Defaults to never isolated.
   */
  readonly isIsolated?: (root: AstRoot) => boolean;
  /**
   * Whether the script may use an orchestrator whatever its agent type.
   * Defaults to `isIsolated`. A dialect can allow it for a wider case, such as
   * an isolation block whose mode is missing or wrong, so the author sees the
   * mode error instead of an agent_type error.
   */
  readonly allowsOrchestrator?: (root: AstRoot) => boolean;
}

class GbaOnlyBlocksPass implements LintPass {
  readonly id = storeKey('gba-only-blocks');
  readonly description =
    'Validates that GBA-exclusive blocks are only used when agent_type is GoalBasedAgent';
  readonly requires = [schemaContextKey];

  constructor(private readonly options: GbaOnlyBlocksOptions = {}) {}

  run(store: PassStore, root: AstRoot): void {
    // Skip for plugin dialects: they intentionally allow workflows/actions without a config block.
    const ctx = store.get(schemaContextKey);
    if (!ctx?.schemaNamespaces.has('config')) return;

    const rootFields = root as Record<string, unknown>;
    const configNode = fieldsOf(rootFields.config);
    const agentType = getStringValue(configNode?.agent_type);
    const isGba =
      agentType?.trim().toLowerCase() === GBA_AGENT_TYPE.toLowerCase();
    const isIsolated = this.options.isIsolated?.(root) ?? false;
    const allowsOrchestrator =
      this.options.allowsOrchestrator?.(root) ?? isIsolated;

    if (isGba) {
      // orchestrator is only valid for GBA — already passed that check.
      // subagent and start_agent are forbidden inside GBA scripts; in an
      // isolated agent the isolation rules report them.
      if (!isIsolated) checkGbaForbiddenNodes(rootFields);
      return;
    }

    checkGbaOnlyBlocks(rootFields, isIsolated, allowsOrchestrator);
    // The isolation rules report subagent / start_agent nodes in an isolated
    // agent.
    if (!isIsolated) checkNodeBundles(rootFields);
    // context.search, context.salesforce, and context.data_cloud are GBA-only,
    // isolated or not.
    checkGbaOnlyContext(fieldsOf(rootFields.context));
  }
}

type Fields = AstNodeLike & Record<string, unknown>;

function fieldsOf(value: unknown): Fields | undefined {
  return isAstNodeLike(value) ? (value as Fields) : undefined;
}

/** Report subagent and start_agent blocks in a GoalBasedAgent script. */
function checkGbaForbiddenNodes(rootFields: Record<string, unknown>): void {
  for (const block of NODE_BLOCK_KEYS) {
    const value = rootFields[block];
    if (!isNamedMap(value)) continue;
    const node = value as unknown as AstNodeLike;
    attachDiagnostic(
      node,
      lintDiagnostic(
        rangeOf(node),
        `'${block}' is not allowed in a GoalBasedAgent script. Use 'orchestrator' as the entry point.`,
        DiagnosticSeverity.Error,
        `gba-forbidden-${block}`
      )
    );
  }
}

/**
 * Report top-level blocks forbidden outside GBA. The isolation rules report
 * actions and bundles in an isolated agent, which may use the orchestrator.
 */
function checkGbaOnlyBlocks(
  rootFields: Record<string, unknown>,
  isIsolated: boolean,
  allowsOrchestrator: boolean
): void {
  const gbaOnlyBlocks = [
    ...(isIsolated ? [] : (['bundles', 'actions'] as const)),
    'workflows',
    'trigger',
    ...(allowsOrchestrator ? [] : (['orchestrator'] as const)),
  ];
  for (const block of gbaOnlyBlocks) {
    const value = rootFields[block];
    if (isNamedMap(value)) {
      attachError(value as unknown as AstNodeLike, block);
    }
  }
}

/** Report non-empty node-level bundles under subagent / start_agent. */
function checkNodeBundles(rootFields: Record<string, unknown>): void {
  for (const key of NODE_BLOCK_KEYS) {
    const nodes = rootFields[key];
    if (!isNamedMap(nodes)) continue;
    for (const [, node] of nodes) {
      const bundles = (node as Fields).bundles;
      if (isNonEmptySequence(bundles)) {
        attachError(bundles, 'bundles');
      }
    }
  }
}

function isNonEmptySequence(value: unknown): value is AstNodeLike {
  if (!isAstNodeLike(value) || value.__kind !== 'Sequence') return false;
  const { items } = value as { items?: unknown };
  return Array.isArray(items) && items.length > 0;
}

function checkGbaOnlyContext(contextNode: Fields | undefined): void {
  if (!contextNode) return;
  for (const key of ['search', 'salesforce', 'data_cloud'] as const) {
    const value = contextNode[key];
    if (isAstNodeLike(value)) {
      attachError(value, `context-${key}`);
    }
  }
}

export function gbaOnlyBlocksPass(options?: GbaOnlyBlocksOptions): LintPass {
  return new GbaOnlyBlocksPass(options);
}
