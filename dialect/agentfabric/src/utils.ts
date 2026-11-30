/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  BinaryExpression,
  BooleanLiteral,
  ListLiteral,
  NoneLiteral,
  TernaryExpression,
  inferExpressionType,
} from '@agentscript/language';

/**
 * Shared utilities used by both lint rules and the compiler.
 * These are pure functions with no compiler-specific logic.
 */

/**
 * Iterate key/value pairs from a dialect collection block.
 * Parsed collections are `NamedMap` (iterable, not `instanceof Map`) or native `Map`.
 */
export function iterateCollection(
  block: unknown
): [string, Record<string, unknown>][] {
  if (block == null) return [];
  if (block instanceof Map) {
    return [...block.entries()] as [string, Record<string, unknown>][];
  }
  if (typeof block === 'object' && Symbol.iterator in block) {
    return [...(block as Iterable<[string, unknown]>)] as [
      string,
      Record<string, unknown>,
    ][];
  }
  return [];
}

/**
 * Normalize a kebab-case identifier to snake_case (valid Python identifier).
 */
export function normalizeId(name: string): string {
  return name ? name.replace(/-/g, '_') : name;
}

/**
 * Input parameter names declared on an action_definition `inputs:` map (declaration order).
 */
export function listActionDefInputNames(
  actionDef: Record<string, unknown>
): string[] {
  const names: string[] = [];
  for (const [name] of iterateCollection(actionDef.inputs)) {
    if (name) names.push(name);
  }
  return names;
}

/**
 * Implicit parameter names allowed in `with` clauses without being declared
 * in the action's `inputs:` map.
 */
export const IMPLICIT_WITH_PARAMS = new Set(['http_headers']);

export function isDefinitelyNonObject(expr: unknown): boolean {
  if (expr instanceof NoneLiteral || expr instanceof ListLiteral) return true;
  if (expr instanceof TernaryExpression) {
    if (expr.condition instanceof BooleanLiteral) {
      return isDefinitelyNonObject(
        expr.condition.value ? expr.consequence : expr.alternative
      );
    }
    return (
      isDefinitelyNonObject(expr.consequence) &&
      isDefinitelyNonObject(expr.alternative)
    );
  }
  if (
    expr instanceof BinaryExpression &&
    (expr.operator === 'and' || expr.operator === 'or')
  ) {
    if (expr.left instanceof BooleanLiteral) {
      const selectsRight =
        expr.operator === 'and' ? expr.left.value : !expr.left.value;
      return isDefinitelyNonObject(selectsRight ? expr.right : expr.left);
    }
    return (
      isDefinitelyNonObject(expr.left) && isDefinitelyNonObject(expr.right)
    );
  }
  const type = inferExpressionType(expr);
  return type === 'string' || type === 'number' || type === 'boolean';
}
