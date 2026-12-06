/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * A field holding a JSON array written inline, e.g.
 * `components: [ { "id": "root", "component": "Card" } ]`.
 *
 * The bracketed literal is read with the expression parser and converted to a
 * plain JSON value at parse time. Later passes read `JsonLiteral.value` and
 * never see JSON's `true`/`false`/`null` as bare AgentScript identifiers.
 * Anything that isn't JSON (AgentScript `True`/`None`, `@references`, unquoted
 * keys, operators) is a type-mismatch at its own range. Emit pretty-prints the
 * value as indented JSON.
 */

import type {
  Dialect,
  EmitContext,
  Expression,
  FieldType,
  ParseResult,
} from '@agentscript/language';
import {
  AstNodeBase,
  DictLiteral,
  Identifier,
  ListLiteral,
  NumberLiteral,
  StringLiteral,
  UnaryExpression,
  addBuilderMethods,
  emitIndent,
  escapeStringValue,
  parseResult,
  typeMismatchDiagnostic,
  withCst,
} from '@agentscript/language';
import type { Diagnostic, SyntaxNode } from '@agentscript/types';
import { toRange } from '@agentscript/types';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

const JSON_KEYWORDS: ReadonlyMap<string, JsonValue> = new Map([
  ['true', true],
  ['false', false],
  ['null', null],
]);

export class JsonLiteral extends AstNodeBase {
  static readonly kind = 'JsonLiteral' as const;
  readonly __kind = JsonLiteral.kind;

  constructor(public value: JsonValue) {
    super();
  }

  __emit(ctx: EmitContext): string {
    return emitJson(this.value, emitIndent(ctx), ' '.repeat(ctx.tabSize ?? 4));
  }
}

function emitJson(value: JsonValue, indent: string, step: string): string {
  const inner = indent + step;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map(v => inner + emitJson(v, inner, step));
    return `[\n${items.join(',\n')}\n${indent}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    const items = entries.map(
      ([k, v]) =>
        `${inner}"${escapeStringValue(k)}": ${emitJson(v, inner, step)}`
    );
    return `{\n${items.join(',\n')}\n${indent}}`;
  }
  if (typeof value === 'string') return `"${escapeStringValue(value)}"`;
  return String(value);
}

/**
 * Converts a parsed expression to JSON, pushing a diagnostic for each part that
 * isn't JSON. The expression tree is discarded, so diagnostics attached to it
 * are carried over, except syntax errors, which the dialect already reports
 * from the CST.
 */
function toJson(
  expr: Expression,
  node: SyntaxNode,
  diagnostics: Diagnostic[]
): JsonValue {
  if (expr.__diagnostics.length > 0) {
    diagnostics.push(...expr.__diagnostics.filter(d => d.source !== 'parser'));
    return null;
  }
  if (expr instanceof StringLiteral || expr instanceof NumberLiteral) {
    return expr.value;
  }
  if (
    expr instanceof UnaryExpression &&
    expr.operator === '-' &&
    expr.operand instanceof NumberLiteral
  ) {
    return -expr.operand.value;
  }
  if (expr instanceof Identifier && JSON_KEYWORDS.has(expr.name)) {
    return JSON_KEYWORDS.get(expr.name) ?? null;
  }
  if (expr instanceof ListLiteral) {
    return expr.elements.map(e => toJson(e, node, diagnostics));
  }
  if (expr instanceof DictLiteral) {
    const entries: [string, JsonValue][] = [];
    for (const { key, value } of expr.entries) {
      if (key instanceof StringLiteral) {
        entries.push([key.value, toJson(value, node, diagnostics)]);
      } else {
        diagnostics.push(mismatch(key, node, 'a quoted JSON key'));
      }
    }
    // fromEntries defines own properties, so a "__proto__" key stays data.
    return Object.fromEntries(entries);
  }
  diagnostics.push(mismatch(expr, node, 'a JSON value'));
  return null;
}

function mismatch(
  expr: Expression,
  node: SyntaxNode,
  expected: string
): Diagnostic {
  return typeMismatchDiagnostic(
    expr.__cst?.range ?? toRange(node),
    `Expected ${expected}, got ${expr.__describe()}`,
    expected,
    expr.__kind
  );
}

export const JsonArrayValue = addBuilderMethods({
  __fieldKind: 'Primitive' as const,
  parse(node: SyntaxNode, dialect: Dialect): ParseResult<JsonLiteral> {
    const expr = dialect.parseExpression(node);
    const diagnostics: Diagnostic[] = [];
    if (!(expr instanceof ListLiteral) && expr.__diagnostics.length === 0) {
      diagnostics.push(mismatch(expr, node, 'a JSON array'));
      return parseResult(withCst(new JsonLiteral([]), node), diagnostics);
    }
    const value = toJson(expr, node, diagnostics);
    return parseResult(withCst(new JsonLiteral(value), node), diagnostics);
  },
  emit: (value: JsonLiteral, ctx: EmitContext): string => value.__emit(ctx),
} satisfies FieldType<JsonLiteral>);
