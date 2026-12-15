/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import {
  inferExpressionType,
  inferredTypeLabel,
  isWholeNumberLiteral,
  numberLiteralFitsType,
} from './expression-type.js';

describe('inferExpressionType', () => {
  it('returns "boolean" for BooleanLiteral', () => {
    expect(inferExpressionType({ __kind: 'BooleanLiteral' })).toBe('boolean');
  });

  it('returns "boolean" for ComparisonExpression', () => {
    expect(inferExpressionType({ __kind: 'ComparisonExpression' })).toBe(
      'boolean'
    );
  });

  it('returns "boolean" for and/or BinaryExpression', () => {
    expect(
      inferExpressionType({ __kind: 'BinaryExpression', operator: 'and' })
    ).toBe('boolean');
    expect(
      inferExpressionType({ __kind: 'BinaryExpression', operator: 'or' })
    ).toBe('boolean');
  });

  it('returns "number" for non-overloaded arithmetic BinaryExpression', () => {
    for (const operator of ['-', '*', '/']) {
      expect(
        inferExpressionType({ __kind: 'BinaryExpression', operator })
      ).toBe('number');
    }
  });

  it('infers `+` from its operands (concatenation vs arithmetic default)', () => {
    const num = { __kind: 'NumberLiteral' };
    const str = { __kind: 'StringLiteral' };
    // two numbers → numeric addition
    expect(
      inferExpressionType({
        __kind: 'BinaryExpression',
        operator: '+',
        left: num,
        right: num,
      })
    ).toBe('number');
    // either operand a string → concatenation
    expect(
      inferExpressionType({
        __kind: 'BinaryExpression',
        operator: '+',
        left: num,
        right: str,
      })
    ).toBe('string');
    // no string operand (untyped/unresolved) → default to arithmetic (number),
    // since `+` is never boolean and callers expect a determinable non-boolean
    expect(
      inferExpressionType({ __kind: 'BinaryExpression', operator: '+' })
    ).toBe('number');
  });

  it('returns "boolean" for not UnaryExpression', () => {
    expect(
      inferExpressionType({ __kind: 'UnaryExpression', operator: 'not' })
    ).toBe('boolean');
  });

  it('returns "number" for arithmetic UnaryExpression', () => {
    expect(
      inferExpressionType({ __kind: 'UnaryExpression', operator: '-' })
    ).toBe('number');
  });

  it('returns "string" for StringLiteral and TemplateExpression', () => {
    expect(inferExpressionType({ __kind: 'StringLiteral' })).toBe('string');
    expect(inferExpressionType({ __kind: 'TemplateExpression' })).toBe(
      'string'
    );
  });

  it('returns "number" for NumberLiteral', () => {
    expect(inferExpressionType({ __kind: 'NumberLiteral' })).toBe('number');
  });

  it('returns null for None, list/dict literals, ternaries', () => {
    expect(inferExpressionType({ __kind: 'NoneLiteral' })).toBeNull();
    expect(inferExpressionType({ __kind: 'ListLiteral' })).toBeNull();
    expect(inferExpressionType({ __kind: 'DictLiteral' })).toBeNull();
    expect(inferExpressionType({ __kind: 'TernaryExpression' })).toBeNull();
  });

  it('returns the fixed return type of a built-in call', () => {
    const call = (name: string) => ({
      __kind: 'CallExpression',
      func: { __kind: 'Identifier', name },
    });
    expect(inferExpressionType(call('lower'))).toBe('string');
    expect(inferExpressionType(call('upper'))).toBe('string');
    expect(inferExpressionType(call('concat'))).toBe('string');
    expect(inferExpressionType(call('to_json'))).toBe('string');
    expect(inferExpressionType(call('len'))).toBe('number');
  });

  it('returns null for data-dependent or unidentifiable calls', () => {
    const call = (name: string) => ({
      __kind: 'CallExpression',
      func: { __kind: 'Identifier', name },
    });
    expect(inferExpressionType(call('json_path'))).toBeNull();
    expect(inferExpressionType(call('from_json'))).toBeNull();
    expect(inferExpressionType(call('min'))).toBeNull();
    // No identifiable function (e.g. member-expression callee) → null.
    expect(inferExpressionType({ __kind: 'CallExpression' })).toBeNull();
  });

  it('returns null for non-object input', () => {
    expect(inferExpressionType(null)).toBeNull();
    expect(inferExpressionType(undefined)).toBeNull();
    expect(inferExpressionType('string')).toBeNull();
    expect(inferExpressionType(42)).toBeNull();
  });

  it('returns null for member expression without resolver', () => {
    expect(inferExpressionType({ __kind: 'MemberExpression' })).toBeNull();
    expect(inferExpressionType({ __kind: 'AtIdentifier' })).toBeNull();
  });
});

describe('inferredTypeLabel', () => {
  it('returns "a string" for "string"', () => {
    expect(inferredTypeLabel('string')).toBe('a string');
  });

  it('returns "a number" for "number"', () => {
    expect(inferredTypeLabel('number')).toBe('a number');
  });

  it('returns "a boolean" for "boolean"', () => {
    // inferExpressionType can return 'boolean' (e.g. via variable resolver),
    // so inferredTypeLabel must format it consistently with the other primitives.
    expect(inferredTypeLabel('boolean')).toBe('a boolean');
  });

  it('quotes unknown dialect types verbatim', () => {
    expect(inferredTypeLabel('list[string]')).toBe("'list[string]'");
    expect(inferredTypeLabel('CustomType')).toBe("'CustomType'");
  });
});

describe('isWholeNumberLiteral / numberLiteralFitsType', () => {
  const num = (value: number) => ({ __kind: 'NumberLiteral', value });
  const unary = (operator: string, operand: unknown) => ({
    __kind: 'UnaryExpression',
    operator,
    operand,
  });

  it('accepts whole, signed and `.0` literals', () => {
    expect(isWholeNumberLiteral(num(2))).toBe(true);
    expect(isWholeNumberLiteral(num(2.0))).toBe(true);
    expect(isWholeNumberLiteral(unary('-', num(2)))).toBe(true);
    expect(isWholeNumberLiteral(unary('+', num(2)))).toBe(true);
  });

  it('rejects fractions, non-literals and other unary operators', () => {
    expect(isWholeNumberLiteral(num(2.5))).toBe(false);
    expect(isWholeNumberLiteral(unary('-', num(2.5)))).toBe(false);
    expect(isWholeNumberLiteral(unary('not', num(2)))).toBe(false);
    expect(isWholeNumberLiteral({ __kind: 'AtIdentifier' })).toBe(false);
    expect(isWholeNumberLiteral(undefined)).toBe(false);
  });

  it('only fits integer-like declared types', () => {
    expect(numberLiteralFitsType('integer', num(2))).toBe(true);
    expect(numberLiteralFitsType('Long', num(2))).toBe(true);
    expect(numberLiteralFitsType('integer', num(2.5))).toBe(false);
    expect(numberLiteralFitsType('string', num(2))).toBe(false);
    expect(numberLiteralFitsType('number', num(2))).toBe(false);
  });
});
