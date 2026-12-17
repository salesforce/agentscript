/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Shared utility functions for Agentforce lint passes.
 */

import type {
  AstNodeLike,
  AstRoot,
  SchemaContext,
} from '@agentscript/language';
import {
  isAstNodeLike,
  isNamedMap,
  resolveNamespaceKeys,
} from '@agentscript/language';
import type { CstMeta, Range, SyntaxNode } from '@agentscript/types';
import { toRange } from '@agentscript/types';

/** Fallback range when no CST info is available. */
const ZERO_RANGE: Range = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 0 },
};

/**
 * Extract a string value from a raw AST field.
 * Handles plain strings, StringLiteral nodes, and sourced wrappers.
 */
export function extractStringValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value == null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.value === 'string') return record.value;
  return undefined;
}

/**
 * Extract a boolean from a BooleanValue/BooleanLiteral node or raw boolean.
 */
export function extractBooleanValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value == null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (
    (record.__kind === 'BooleanValue' || record.__kind === 'BooleanLiteral') &&
    typeof record.value === 'boolean'
  ) {
    return record.value;
  }
  return undefined;
}

/**
 * Return the raw items of a parsed sequence node, or [] if not a sequence.
 */
export function extractSequenceItems(value: unknown): unknown[] {
  if (value == null || typeof value !== 'object') return [];
  const items = (value as { items?: unknown[] }).items;
  return Array.isArray(items) ? items : [];
}

/**
 * Extract string values from a parsed expression sequence.
 */
export function extractStringSequence(value: unknown): string[] {
  if (value == null || typeof value !== 'object') return [];
  const items = (value as { items?: unknown[] }).items;
  if (!Array.isArray(items)) return [];
  return items
    .map(item => {
      const stringValue = extractStringValue(item);
      if (stringValue !== undefined) return stringValue;
      if (
        item != null &&
        typeof item === 'object' &&
        typeof (item as { name?: unknown }).name === 'string'
      ) {
        return (item as { name: string }).name;
      }
      return undefined;
    })
    .filter((item): item is string => item !== undefined);
}

/**
 * Get the CST range for an AST node or value.
 * Falls back to ZERO_RANGE when no CST metadata is available.
 */
export function getBlockRange(node: unknown): Range {
  if (node && typeof node === 'object') {
    const cst = (node as { __cst?: CstMeta }).__cst;
    if (cst?.range) return cst.range;
  }
  return ZERO_RANGE;
}

/**
 * Get the range of the entire `key: value` field line for an AST value node.
 *
 * A value node's own CST range covers only the value token (e.g. `True`), so a
 * diagnostic ranged on it underlines just the value. This walks up the CST to
 * the enclosing `mapping_element` — the field's own line — so the range spans
 * key through value. The value node sits a few levels below its
 * `mapping_element` (atom -> expression -> ... -> mapping_element), so the walk
 * must loop rather than take a single parent hop.
 *
 * Falls back to the node's own range, then ZERO_RANGE.
 */
export function getFieldLineRange(node: unknown): Range {
  if (node && typeof node === 'object') {
    const cst = (node as { __cst?: CstMeta }).__cst;
    if (cst?.node) {
      let current: SyntaxNode | null = cst.node;
      while (current) {
        if (current.type === 'mapping_element') return toRange(current);
        current = current.parent;
      }
    }
    if (cst?.range) return cst.range;
  }
  return ZERO_RANGE;
}

/**
 * Get the range of the key of the `key: value` field that holds an AST node,
 * such as `subagent orders` or `file_upload`, so a diagnostic underlines the
 * field name rather than its whole body.
 *
 * Falls back to the node's own range, then ZERO_RANGE.
 */
export function getFieldKeyRange(node: unknown): Range {
  if (node && typeof node === 'object') {
    const cst = (node as { __cst?: CstMeta }).__cst;
    let current: SyntaxNode | null = cst?.node ?? null;
    while (current) {
      if (current.type === 'mapping_element') {
        const key = current.childForFieldName('key');
        if (key) return toRange(key);
        break;
      }
      current = current.parent;
    }
  }
  return getBlockRange(node);
}

/** An action declaration together with the block that declares it. */
export interface OwnedAction {
  readonly actionName: string;
  readonly actBlock: AstNodeLike;
  /** The topic/subagent/orchestrator/workflow block instance that owns this action. */
  readonly ownerBlock: AstNodeLike;
}

/**
 * Yields every action declared across all action-bearing blocks — topic,
 * subagent (including start_agent, which aliases to subagent), orchestrator,
 * and workflow — together with the block instance that owns it.
 *
 * Root-level `actions:` (the base agent-level ActionsBlock) is intentionally
 * excluded: its outputs don't support `filter_from_agent` / `is_displayable`,
 * so rules built on this helper have nothing to check there.
 */
export function* iterateActionsWithOwner(
  root: AstRoot,
  ctx: SchemaContext
): Generator<OwnedAction> {
  const blockKeys = new Set([
    ...resolveNamespaceKeys('topic', ctx),
    ...resolveNamespaceKeys('subagent', ctx),
    'orchestrator',
    'workflow',
  ]);

  for (const blockKey of blockKeys) {
    const blockMap = root[blockKey];
    if (!isNamedMap(blockMap)) continue;

    for (const [, ownerBlock] of blockMap) {
      if (!isAstNodeLike(ownerBlock)) continue;

      const actionsMap = ownerBlock.actions;
      if (!isNamedMap(actionsMap)) continue;

      for (const [actionName, actBlock] of actionsMap) {
        if (!isAstNodeLike(actBlock)) continue;
        yield { actionName: String(actionName), actBlock, ownerBlock };
      }
    }
  }
}
