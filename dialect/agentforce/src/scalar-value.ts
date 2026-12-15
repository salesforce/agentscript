/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * A field holding a single scalar: a string (quoted or template), a number
 * (including a negative one such as `-0.5`), `True`/`False`, or `None`.
 *
 * Anything else (a list, a dictionary, a reference, an operator expression) is
 * a type-mismatch at parse time, so the compiler never has to re-check it.
 */

import type {
  Dialect,
  EmitContext,
  Expression,
  FieldType,
  Parsed,
  ParseResult,
} from '@agentscript/language';
import {
  BooleanLiteral,
  NoneLiteral,
  NumberLiteral,
  StringLiteral,
  TemplateExpression,
  UnaryExpression,
  addBuilderMethods,
  parseResult,
  typeMismatchDiagnostic,
  withCst,
} from '@agentscript/language';
import type { SyntaxNode } from '@agentscript/types';
import { toRange } from '@agentscript/types';

function isFiniteNumber(expr: Expression): boolean {
  if (expr instanceof NumberLiteral) return Number.isFinite(expr.value);
  return (
    expr instanceof UnaryExpression &&
    expr.operator === '-' &&
    expr.operand instanceof NumberLiteral &&
    Number.isFinite(expr.operand.value)
  );
}

/** Whether `expr` is a value {@link ScalarValue} accepts. */
export function isScalarValue(expr: Expression): boolean {
  return (
    expr instanceof StringLiteral ||
    expr instanceof TemplateExpression ||
    expr instanceof BooleanLiteral ||
    expr instanceof NoneLiteral ||
    isFiniteNumber(expr)
  );
}

export const ScalarValue = addBuilderMethods({
  __fieldKind: 'Primitive' as const,
  __accepts: [
    'StringLiteral',
    'TemplateExpression',
    'NumberLiteral',
    'BooleanLiteral',
    'NoneLiteral',
  ],
  parse(node: SyntaxNode, dialect: Dialect): ParseResult<Expression> {
    const expr = dialect.parseExpression(node);
    const parsed = expr.__cst
      ? (expr as Parsed<Expression>)
      : withCst(expr, node);
    // A syntax error inside the expression is already reported from the CST.
    if (expr.__diagnostics.length > 0 || isScalarValue(expr)) {
      return parseResult(parsed, []);
    }
    return parseResult(parsed, [
      typeMismatchDiagnostic(
        toRange(node),
        `Expected a string, a number, True or False, or None, got ${expr.__describe()}`,
        'string | number | boolean | None',
        expr.__kind
      ),
    ]);
  },
  emit: (value: Expression, ctx: EmitContext): string => value.__emit(ctx),
} satisfies FieldType<Expression>);
