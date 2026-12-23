/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { EmitContext, SyntaxNode, Parsed, AstNode } from './types.js';
import { withCst, createNode } from './types.js';
import { createDiagnostic, DiagnosticSeverity } from './diagnostics.js';
import { interpretEscape, escapeStringValue } from './string-escapes.js';
import type { Expression } from './expression-base.js';
import { ExpressionBase } from './expression-base.js';
import {
  TemplateText,
  TemplateInterpolation,
  TemplateExpression,
  parseTemplateParts,
  TEMPLATE_PART_KINDS,
  isTemplatePartKind,
} from './template.js';
import type { TemplatePart, TemplatePartKind } from './template.js';

// Re-export expression/template primitives that historically lived in this
// file. Consumers should migrate to the canonical paths over time.
export type { Expression };
export { ExpressionBase };
export {
  TemplateText,
  TemplateInterpolation,
  TemplateExpression,
  parseTemplateParts,
  TEMPLATE_PART_KINDS,
  isTemplatePartKind,
};
export type { TemplatePart, TemplatePartKind };

export class StringLiteral extends ExpressionBase {
  static readonly kind = 'StringLiteral' as const;
  readonly __kind = StringLiteral.kind;

  constructor(public value: string) {
    super();
  }

  __describe(): string {
    return `string "${this.value}"`;
  }

  __emit(_ctx: EmitContext): string {
    // Prefer CST text for round-trip fidelity (preserves original escaping).
    // For unclosed strings (CST text doesn't end with a matching quote),
    // fall through to the clean emit path to prevent newline accumulation.
    const cstText = this.__cst?.node?.text;
    if (cstText) {
      const quote = cstText[0];
      if (
        (quote === '"' || quote === "'") &&
        cstText.length > 1 &&
        cstText.endsWith(quote)
      ) {
        return cstText;
      }
      // Unclosed string — fall through to clean emit
    }

    return `"${escapeStringValue(this.value)}"`;
  }

  static parse(node: SyntaxNode): Parsed<StringLiteral> {
    let value = '';
    for (const child of node.namedChildren) {
      if (child.type === 'string_content') {
        value += child.text;
      } else if (child.type === 'escape_sequence') {
        const interpreted = interpretEscape(child.text[1]!);
        if (interpreted !== undefined) {
          value += interpreted;
        }
      }
    }
    const parsed = withCst(new StringLiteral(value), node);
    // Flag raw newlines (source spans multiple lines), but not \n escape sequences
    const hasRawNewlines = node.startRow !== node.endRow;
    if (hasRawNewlines) {
      parsed.__diagnostics = [
        createDiagnostic(
          node,
          'String literals must not contain raw newlines. Use template syntax (| ...) for multi-line content.',
          DiagnosticSeverity.Error,
          'string-contains-newline'
        ),
      ];
    }
    return parsed;
  }
}

export class NumberLiteral extends ExpressionBase {
  static readonly kind = 'NumberLiteral' as const;
  readonly __kind = NumberLiteral.kind;

  constructor(public value: number) {
    super();
  }

  __describe(): string {
    return `number ${this.value}`;
  }

  __emit(_ctx: EmitContext): string {
    // Prefer CST text for round-trip fidelity (preserves "1.0" vs "1", etc.)
    if (this.__cst) {
      return this.__cst.node.text;
    }
    const text = String(this.value);
    const e = text.indexOf('e');
    if (e === -1) return text;

    // AgentScript accepts decimals only. JS uses exponents below 1e-6 and
    // from 1e21, so the decimal point always falls outside the digits.
    const sign = this.value < 0 ? '-' : '';
    const digits = text.slice(sign.length, e).replace('.', '');
    const exponent = Number(text.slice(e + 1));
    return exponent < 0
      ? sign + '0.' + '0'.repeat(-exponent - 1) + digits
      : sign + digits.padEnd(exponent + 1, '0');
  }

  static parse(node: SyntaxNode): Parsed<NumberLiteral> {
    return withCst(new NumberLiteral(Number(node.text)), node);
  }
}

export class BooleanLiteral extends ExpressionBase {
  static readonly kind = 'BooleanLiteral' as const;
  readonly __kind = BooleanLiteral.kind;

  constructor(public value: boolean) {
    super();
  }

  __describe(): string {
    return this.value ? 'True' : 'False';
  }

  __emit(_ctx: EmitContext): string {
    return this.value ? 'True' : 'False';
  }

  static parse(node: SyntaxNode): Parsed<BooleanLiteral> {
    return withCst(new BooleanLiteral(node.text === 'True'), node);
  }
}

export type PrimitiveLiteralValue = string | number | boolean;

/**
 * Read a primitive from either its native representation or a serialized AST
 * literal. Serialized literals cross process boundaries as plain objects, so
 * callers must inspect their kind and value rather than object truthiness.
 */
export function unwrapPrimitiveLiteral(
  input: unknown
): PrimitiveLiteralValue | undefined {
  if (
    typeof input === 'string' ||
    typeof input === 'number' ||
    typeof input === 'boolean'
  ) {
    return input;
  }

  if (typeof input !== 'object' || input === null) return undefined;

  const literal = input as { __kind?: unknown; value?: unknown };
  if (
    literal.__kind === StringLiteral.kind &&
    typeof literal.value === 'string'
  ) {
    return literal.value;
  }
  if (
    literal.__kind === NumberLiteral.kind &&
    typeof literal.value === 'number'
  ) {
    return literal.value;
  }
  if (
    literal.__kind === BooleanLiteral.kind &&
    typeof literal.value === 'boolean'
  ) {
    return literal.value;
  }

  return undefined;
}

export class NoneLiteral extends ExpressionBase {
  static readonly kind = 'NoneLiteral' as const;
  readonly __kind = NoneLiteral.kind;

  __describe(): string {
    return 'None';
  }

  __emit(_ctx: EmitContext): string {
    return 'None';
  }

  static parse(node: SyntaxNode): Parsed<NoneLiteral> {
    return withCst(new NoneLiteral(), node);
  }
}

export class Identifier extends ExpressionBase {
  static readonly kind = 'Identifier' as const;
  readonly __kind = Identifier.kind;

  constructor(public name: string) {
    super();
  }

  __describe(): string {
    return `identifier "${this.name}"`;
  }

  __emit(_ctx: EmitContext): string {
    return this.name;
  }

  static parse(node: SyntaxNode): Parsed<Identifier> {
    return withCst(new Identifier(node.text), node);
  }
}

/**
 * Placeholder expression for values that failed to parse.
 * Preserves the raw source text for faithful round-trip emission.
 */
export class ErrorValue extends ExpressionBase {
  static readonly kind = 'ErrorValue' as const;
  readonly __kind = ErrorValue.kind;

  constructor(public rawText: string) {
    super();
  }

  __describe(): string {
    return `error value: ${this.rawText}`;
  }

  __emit(_ctx: EmitContext): string {
    return this.rawText;
  }
}

export class AtIdentifier extends ExpressionBase {
  static readonly kind = 'AtIdentifier' as const;
  readonly __kind = AtIdentifier.kind;

  constructor(public name: string) {
    super();
  }

  __describe(): string {
    return `reference @${this.name}`;
  }

  __emit(_ctx: EmitContext): string {
    return `@${this.name}`;
  }

  static parse(node: SyntaxNode): Parsed<AtIdentifier> {
    const idNode = node.namedChildren.find(n => n.type === 'id');
    const name = idNode?.text ?? node.text.slice(1);
    return withCst(new AtIdentifier(name), node);
  }
}

export class MemberExpression extends ExpressionBase {
  static readonly kind = 'MemberExpression' as const;
  readonly __kind = MemberExpression.kind;

  constructor(
    public object: Expression,
    public property: string
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    return `${emitOperand(this.object, ctx, PRECEDENCE.postfix)}.${this.property}`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<MemberExpression> {
    const children = node.namedChildren;
    const objectNode = children[0];
    const propertyNode = children.find(n => n.type === 'id');

    const object = parseExpr(objectNode);
    const property = propertyNode?.text ?? '';

    return withCst(new MemberExpression(object, property), node);
  }
}

export class SubscriptExpression extends ExpressionBase {
  static readonly kind = 'SubscriptExpression' as const;
  readonly __kind = SubscriptExpression.kind;

  constructor(
    public object: Expression,
    public index: Expression | SliceExpression
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    return `${emitOperand(this.object, ctx, PRECEDENCE.postfix)}[${this.index.__emit(ctx)}]`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<SubscriptExpression> {
    const children = node.namedChildren;
    const object = parseExpr(children[0]);
    const indexNode = children[1];
    const index =
      indexNode.type === 'slice_expression'
        ? SliceExpression.parse(indexNode, parseExpr)
        : parseExpr(indexNode);

    return withCst(new SubscriptExpression(object, index), node);
  }
}

/**
 * A Python-style slice used inside a subscript: `[a:b]`, `[a:]`, `[:b]`,
 * `[a:b:c]`. Slices are only meaningful in subscript position and are not
 * standalone expressions. At least one of `start`/`stop`/`step` must be
 * present — bare `[:]` (Python's shallow-copy) is rejected at parse time;
 * other missing bounds default to open (beginning or end).
 */
export class SliceExpression extends ExpressionBase {
  static readonly kind = 'SliceExpression' as const;
  readonly __kind = SliceExpression.kind;

  constructor(
    public start: Expression | undefined,
    public stop: Expression | undefined,
    public step: Expression | undefined
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    const start = this.start ? this.start.__emit(ctx) : '';
    const stop = this.stop ? this.stop.__emit(ctx) : '';
    if (this.step) {
      return `${start}:${stop}:${this.step.__emit(ctx)}`;
    }
    return `${start}:${stop}`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<SliceExpression> {
    const startNode = node.childForFieldName('start');
    const stopNode = node.childForFieldName('stop');
    const stepNode = node.childForFieldName('step');
    return withCst(
      new SliceExpression(
        startNode ? parseExpr(startNode) : undefined,
        stopNode ? parseExpr(stopNode) : undefined,
        stepNode ? parseExpr(stepNode) : undefined
      ),
      node
    );
  }
}

/**
 * Operator precedence, matching the Pratt parser in `@agentscript/parser-javascript`
 * (higher binds tighter).
 */
const PRECEDENCE = {
  ternary: 0,
  or: 1,
  and: 2,
  not: 3,
  comparison: 4,
  additive: 5,
  multiplicative: 6,
  unarySign: 7,
  postfix: 8,
  atom: 9,
} as const;

function binaryPrecedence(operator: BinaryOperator): number {
  switch (operator) {
    case 'or':
      return PRECEDENCE.or;
    case 'and':
      return PRECEDENCE.and;
    case '+':
    case '-':
      return PRECEDENCE.additive;
    case '*':
    case '/':
      return PRECEDENCE.multiplicative;
  }
}

function unaryPrecedence(operator: UnaryOperator): number {
  return operator === 'not' ? PRECEDENCE.not : PRECEDENCE.unarySign;
}

function expressionPrecedence(expr: Expression): number {
  if (expr instanceof TernaryExpression) return PRECEDENCE.ternary;
  if (expr instanceof BinaryExpression) return binaryPrecedence(expr.operator);
  if (expr instanceof ComparisonExpression) return PRECEDENCE.comparison;
  if (expr instanceof UnaryExpression) return unaryPrecedence(expr.operator);
  return PRECEDENCE.atom;
}

/**
 * Emit a child expression, adding parentheses when it binds looser than
 * `minPrecedence` and the source did not already group it (grouped nodes
 * emit their own parentheses). A prefix operator that is the whole trailing
 * operand needs no grouping because nothing follows it: `a == not b` parses
 * back to the same tree. A non-trailing operand is grouped when it ends in a
 * prefix operator that would absorb the parent's operator (see
 * `endsInLooseUnary`).
 */
function emitOperand(
  child: Expression,
  ctx: EmitContext,
  minPrecedence: number,
  trailing = false
): string {
  const text = child.__emit(ctx);
  if (child.__parenthesized) return text;
  if (trailing && child instanceof UnaryExpression) return text;
  const loose =
    expressionPrecedence(child) < minPrecedence ||
    (!trailing && endsInLooseUnary(child, minPrecedence));
  return loose ? `(${text})` : text;
}

/**
 * True when the rightmost operand of `expr` is an ungrouped prefix operator
 * that would swallow a following operator of `precedence`:
 * `(a * not b) + c` must not emit as `a * not b + c`.
 */
function endsInLooseUnary(expr: Expression, precedence: number): boolean {
  if (expr.__parenthesized) return false;
  if (expr instanceof UnaryExpression) {
    return (
      unaryPrecedence(expr.operator) < precedence ||
      endsInLooseUnary(expr.operand, precedence)
    );
  }
  if (
    expr instanceof BinaryExpression ||
    expr instanceof ComparisonExpression
  ) {
    return endsInLooseUnary(expr.right, precedence);
  }
  return false;
}

export type BinaryOperator = '+' | '-' | '*' | '/' | 'and' | 'or';

export class BinaryExpression extends ExpressionBase {
  static readonly kind = 'BinaryExpression' as const;
  readonly __kind = BinaryExpression.kind;

  constructor(
    public left: Expression,
    public operator: BinaryOperator,
    public right: Expression
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    // Emit the left spine iteratively (see `parse`): `emitOperand` on an
    // ungrouped binary left operand would recurse once per chain link.
    const spine: BinaryExpression[] = [this];
    for (
      let left = this.left;
      left instanceof BinaryExpression && !left.__parenthesized;
      left = left.left
    ) {
      spine.push(left);
    }

    const emitLink = (node: BinaryExpression, left: string) => {
      const prec = binaryPrecedence(node.operator);
      const right = emitOperand(node.right, ctx, prec + 1, true);
      return node.__group(`${left} ${node.operator} ${right}`);
    };
    const bottom = spine[spine.length - 1];
    let text = emitLink(
      bottom,
      emitOperand(bottom.left, ctx, binaryPrecedence(bottom.operator))
    );
    for (let i = spine.length - 2; i >= 0; i--) {
      // Same grouping `emitOperand` applies to an ungrouped, non-trailing
      // binary operand.
      const child = spine[i + 1];
      const prec = binaryPrecedence(spine[i].operator);
      const loose =
        binaryPrecedence(child.operator) < prec ||
        endsInLooseUnary(child, prec);
      text = emitLink(spine[i], loose ? `(${text})` : text);
    }
    return text;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<BinaryExpression> {
    // Binary operators are left-associative, so `a or b or c` nests down the
    // left operand: ((a or b) or c). Walk that spine iteratively — recursing
    // once per operand overflows the stack on chains of a few thousand terms.
    const spine = [node];
    for (let n = leftBinaryOperand(node); n; n = leftBinaryOperand(n)) {
      spine.push(n);
    }

    // Build bottom-up, parsing operands in the same left-to-right order as
    // the recursive form.
    const build = (n: SyntaxNode, left: Expression) =>
      withCst(
        new BinaryExpression(
          left,
          binaryOperator(n),
          parseExpr(n.namedChildren[1])
        ),
        n
      );
    let left = parseExpr(spine[spine.length - 1].namedChildren[0]);
    for (let i = spine.length - 1; i > 0; i--) left = build(spine[i], left);
    return build(node, left);
  }
}

const BINARY_OPERATORS: readonly BinaryOperator[] = [
  '+',
  '-',
  '*',
  '/',
  'and',
  'or',
];

function binaryOperator(node: SyntaxNode): BinaryOperator {
  for (const child of node.children) {
    if (child.isNamed) continue;
    const matched = BINARY_OPERATORS.find(op => op === child.text);
    if (matched) return matched;
  }
  return '+';
}

/**
 * The left operand of a `binary_expression` when it is itself a
 * `binary_expression` behind plain `expression` wrappers — the nodes
 * `Dialect.parseExpression` would unwrap straight through. Anything else
 * (parentheses, ERROR/MISSING nodes, other expression kinds) ends the spine
 * and is parsed normally.
 */
function leftBinaryOperand(node: SyntaxNode): SyntaxNode | undefined {
  let left: SyntaxNode | undefined = node.namedChildren[0];
  while (
    left?.type === 'expression' &&
    !left.isMissing &&
    !left.isError &&
    left.namedChildren.length > 0
  ) {
    left = left.namedChildren[0];
  }
  return left?.type === 'binary_expression' && !left.isMissing && !left.isError
    ? left
    : undefined;
}

export type UnaryOperator = 'not' | '+' | '-';

export class UnaryExpression extends ExpressionBase {
  static readonly kind = 'UnaryExpression' as const;
  readonly __kind = UnaryExpression.kind;

  constructor(
    public operator: UnaryOperator,
    public operand: Expression
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    const prec = unaryPrecedence(this.operator);
    const operand = emitOperand(this.operand, ctx, prec + 1, true);
    return this.__group(
      this.operator === 'not' ? `not ${operand}` : `${this.operator}${operand}`
    );
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<UnaryExpression> {
    const children = node.namedChildren;
    const operand = parseExpr(children[0]);

    let operator: UnaryOperator = 'not';
    if (node.text.startsWith('not ')) operator = 'not';
    else if (node.text.startsWith('-')) operator = '-';
    else if (node.text.startsWith('+')) operator = '+';

    return withCst(new UnaryExpression(operator, operand), node);
  }
}

export type ComparisonOperator =
  '==' | '!=' | '<' | '>' | '<=' | '>=' | 'is' | 'is not';

export class ComparisonExpression extends ExpressionBase {
  static readonly kind = 'ComparisonExpression' as const;
  readonly __kind = ComparisonExpression.kind;

  constructor(
    public left: Expression,
    public operator: ComparisonOperator,
    public right: Expression
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    const left = emitOperand(this.left, ctx, PRECEDENCE.comparison);
    // `x is (not y)` must not collapse into the `is not` operator.
    const right =
      this.operator === 'is' &&
      this.right instanceof UnaryExpression &&
      this.right.operator === 'not' &&
      !this.right.__parenthesized
        ? `(${this.right.__emit(ctx)})`
        : emitOperand(this.right, ctx, PRECEDENCE.comparison + 1, true);
    return this.__group(`${left} ${this.operator} ${right}`);
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<ComparisonExpression> {
    // Filter out ERROR nodes from named children to get left/right operands
    const operands = node.namedChildren.filter(c => !c.isError);
    const left = parseExpr(operands[0]);
    const right = operands.length > 1 ? parseExpr(operands[1]) : left;

    // Detect operator from the non-expression children between left and right.
    // Anonymous children are operator tokens (e.g. `==`, or `is` + `not`).
    // ERROR children contain invalid operators (e.g. bare `=`) that we
    // preserve for round-trip fidelity.
    const opParts: string[] = [];
    for (const child of node.children) {
      // Skip the left and right expression operands
      if (child === operands[0] || child === operands[1]) continue;
      if (child.isError) {
        // ERROR nodes wrap invalid tokens — collect their text
        opParts.push(child.text.trim());
      } else if (!child.isNamed) {
        opParts.push(child.text.trim());
      }
    }
    const opText = opParts.filter(p => p.length > 0).join(' ');
    const operator: ComparisonOperator = (opText || '==') as ComparisonOperator;

    return withCst(new ComparisonExpression(left, operator, right), node);
  }
}

export class ListLiteral extends ExpressionBase {
  static readonly kind = 'ListLiteral' as const;
  readonly __kind = ListLiteral.kind;

  constructor(public elements: Expression[]) {
    super();
  }

  __describe(): string {
    return `list ${this.__emit({ indent: 0 })}`;
  }

  __emit(ctx: EmitContext): string {
    const items = this.elements.map(e => e.__emit(ctx)).join(', ');
    return `[${items}]`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<ListLiteral> {
    const elements: Expression[] = [];
    for (const child of node.namedChildren) {
      elements.push(parseExpr(child));
    }
    return withCst(new ListLiteral(elements), node);
  }
}

export class DictLiteral extends ExpressionBase {
  static readonly kind = 'DictLiteral' as const;
  readonly __kind = DictLiteral.kind;

  constructor(
    public entries: Array<AstNode<{ key: Expression; value: Expression }>>
  ) {
    super();
  }

  __describe(): string {
    return `dictionary ${this.__emit({ indent: 0 })}`;
  }

  __emit(ctx: EmitContext): string {
    const items = this.entries
      .map(e => `${e.key.__emit(ctx)}: ${e.value.__emit(ctx)}`)
      .join(', ');
    return `{${items}}`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<DictLiteral> {
    const entries: DictLiteral['entries'] = [];
    for (const child of node.namedChildren) {
      if (child.type === 'dictionary_pair') {
        const rawKeyNode = child.childForFieldName('key');
        // Tree-sitter wraps dict keys in a `key` node (e.g., `(key (string))`).
        // Unwrap it so we parse the actual literal/identifier inside.
        const keyNode =
          rawKeyNode?.type === 'key' && rawKeyNode.namedChildren.length > 0
            ? rawKeyNode.namedChildren[0]
            : rawKeyNode;
        const valueNode = child.childForFieldName('value');
        if (keyNode && valueNode) {
          entries.push(
            withCst(
              { key: parseExpr(keyNode), value: parseExpr(valueNode) },
              child
            )
          );
        }
      }
    }
    return withCst(new DictLiteral(entries), node);
  }
}

/**
 * A function call expression, e.g. len(x)
 */
export class CallExpression extends ExpressionBase {
  static readonly kind = 'CallExpression' as const;
  readonly __kind = CallExpression.kind;

  constructor(
    public func: Expression,
    public args: Expression[]
  ) {
    super();
  }

  __describe(): string {
    return `call ${this.__emit({ indent: 0 })}`;
  }

  __emit(ctx: EmitContext): string {
    const argsStr = this.args.map(a => a.__emit(ctx)).join(', ');
    return `${emitOperand(this.func, ctx, PRECEDENCE.postfix)}(${argsStr})`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<CallExpression> {
    const funcNode = node.childForFieldName('function');
    const func = funcNode ? parseExpr(funcNode) : new Identifier('');
    const args: Expression[] = [];
    // Collect all 'argument' field children
    for (const child of node.childrenForFieldName('argument')) {
      args.push(parseExpr(child));
    }
    return withCst(new CallExpression(func, args), node);
  }
}

/**
 * Python-style ternary: consequence if condition else alternative
 */
export class TernaryExpression extends ExpressionBase {
  static readonly kind = 'TernaryExpression' as const;
  readonly __kind = TernaryExpression.kind;

  constructor(
    public consequence: Expression,
    public condition: Expression,
    public alternative: Expression
  ) {
    super();
  }

  __emit(ctx: EmitContext): string {
    // Right-associative: only the alternative may be an ungrouped ternary.
    const consequence = emitOperand(this.consequence, ctx, PRECEDENCE.or);
    const condition = emitOperand(this.condition, ctx, PRECEDENCE.or);
    const alternative = emitOperand(this.alternative, ctx, PRECEDENCE.ternary);
    return this.__group(`${consequence} if ${condition} else ${alternative}`);
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<TernaryExpression> {
    const consequenceNode = node.childForFieldName('consequence');
    const conditionNode = node.childForFieldName('condition');
    const alternativeNode = node.childForFieldName('alternative');

    const consequence = consequenceNode
      ? parseExpr(consequenceNode)
      : new Identifier('');
    const condition = conditionNode
      ? parseExpr(conditionNode)
      : new Identifier('');
    const alternative = alternativeNode
      ? parseExpr(alternativeNode)
      : new Identifier('');

    return withCst(
      new TernaryExpression(consequence, condition, alternative),
      node
    );
  }
}

export class Ellipsis extends ExpressionBase {
  static readonly kind = 'Ellipsis' as const;
  readonly __kind = Ellipsis.kind;

  __describe(): string {
    return 'ellipsis (...)';
  }

  __emit(_ctx: EmitContext): string {
    return '...';
  }

  static parse(node: SyntaxNode): Parsed<Ellipsis> {
    return withCst(new Ellipsis(), node);
  }
}

/**
 * A spread/unpack expression, e.g. *items or *@variables.artifacts
 * Python-style iterable unpacking in function calls and list literals.
 */
export class SpreadExpression extends ExpressionBase {
  static readonly kind = 'SpreadExpression' as const;
  readonly __kind = SpreadExpression.kind;

  constructor(public expression: Expression) {
    super();
  }

  __describe(): string {
    return `spread *${this.expression.__describe()}`;
  }

  __emit(ctx: EmitContext): string {
    return `*${emitOperand(this.expression, ctx, PRECEDENCE.postfix)}`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<SpreadExpression> {
    const exprNode = node.childForFieldName('expression');
    if (exprNode) {
      return withCst(new SpreadExpression(parseExpr(exprNode)), node);
    }
    const inner = withCst(new ErrorValue(''), node);
    inner.__diagnostics.push(
      createDiagnostic(
        node,
        'Spread operator `*` requires an expression to unpack',
        DiagnosticSeverity.Error,
        'spread-missing-expression'
      )
    );
    return withCst(new SpreadExpression(inner), node);
  }
}

/** A keyword call argument, e.g. `sep=', '`. */
export class KeywordArgument extends ExpressionBase {
  static readonly kind = 'KeywordArgument' as const;
  readonly __kind = KeywordArgument.kind;

  constructor(
    public name: string,
    public value: Expression
  ) {
    super();
  }

  __describe(): string {
    return `keyword argument ${this.name}=${this.value.__describe()}`;
  }

  __emit(ctx: EmitContext): string {
    return `${this.name}=${this.value.__emit(ctx)}`;
  }

  static parse(
    node: SyntaxNode,
    parseExpr: (n: SyntaxNode) => Expression
  ): Parsed<KeywordArgument> {
    const nameNode = node.childForFieldName('name');
    const valueNode = node.childForFieldName('value');
    const name = nameNode ? nameNode.text : '';
    if (valueNode) {
      return withCst(new KeywordArgument(name, parseExpr(valueNode)), node);
    }
    const inner = withCst(new ErrorValue(''), node);
    inner.__diagnostics.push(
      createDiagnostic(
        node,
        `Keyword argument '${name}' requires a value`,
        DiagnosticSeverity.Error,
        'keyword-argument-missing-value'
      )
    );
    return withCst(new KeywordArgument(name, inner), node);
  }
}

export function createExpression<T extends Expression>(expr: T): AstNode<T> {
  return createNode(expr);
}

export function isMemberExpression(expr: unknown): expr is MemberExpression {
  return expr instanceof MemberExpression;
}

export function isAtIdentifier(expr: unknown): expr is AtIdentifier {
  return expr instanceof AtIdentifier;
}

export interface AtMemberDecomposition {
  namespace: string;
  property: string;
}

/**
 * Decompose a `namespace.property` member expression into its parts.
 * Matches `@namespace.property` (AtIdentifier) unconditionally.
 * Also matches bare `namespace.property` (Identifier) when the name
 * appears in the optional {@link knownNamespaces} set.
 */
export function decomposeMemberExpression(
  expr: unknown,
  knownNamespaces?: ReadonlySet<string>
): AtMemberDecomposition | null {
  if (!isMemberExpression(expr)) return null;
  if (!expr.property) return null;
  if (isAtIdentifier(expr.object)) {
    return { namespace: expr.object.name, property: expr.property };
  }
  if (
    knownNamespaces &&
    expr.object instanceof Identifier &&
    knownNamespaces.has(expr.object.name)
  ) {
    return { namespace: expr.object.name, property: expr.property };
  }
  return null;
}

/**
 * Decompose an `@namespace.property` expression into its parts.
 * Returns null if the expression is not a MemberExpression with an AtIdentifier object.
 */
export function decomposeAtMemberExpression(
  expr: unknown
): AtMemberDecomposition | null {
  return decomposeMemberExpression(expr);
}

export interface AtMemberChain {
  namespace: string;
  /** Member path after the namespace, e.g. `['last_reply','interrupted']`. */
  path: string[];
}

/**
 * Decompose an `@namespace.a.b.c` member expression into its namespace and the
 * full chain of member names that follow it. Handles arbitrary nesting depth by
 * walking the chain of {@link MemberExpression} nodes down to the root
 * {@link AtIdentifier}. Returns null if the expression is not an at-rooted
 * member chain.
 *
 * Unlike {@link decomposeAtMemberExpression} (which only reads the innermost
 * `@ns.member` and ignores deeper access), this captures every level — used to
 * validate nested global-scope members like `@system_variables.last_reply.interrupted`.
 */
export function decomposeAtMemberChain(expr: unknown): AtMemberChain | null {
  if (!isMemberExpression(expr)) return null;
  const path: string[] = [];
  let current: unknown = expr;
  while (isMemberExpression(current)) {
    if (!current.property) return null;
    path.unshift(current.property);
    current = current.object;
  }
  if (!isAtIdentifier(current)) return null;
  return { namespace: current.name, path };
}

/**
 * All expression classes -- single source of truth for kinds.
 * ExpressionKind and EXPRESSION_KINDS are derived automatically; user-facing
 * labels are declared separately in {@link KIND_LABELS} below.
 */
const ALL_EXPRESSION_CLASSES = [
  StringLiteral,
  TemplateExpression,
  NumberLiteral,
  BooleanLiteral,
  NoneLiteral,
  Identifier,
  AtIdentifier,
  MemberExpression,
  SubscriptExpression,
  SliceExpression,
  BinaryExpression,
  UnaryExpression,
  ComparisonExpression,
  TernaryExpression,
  CallExpression,
  ListLiteral,
  DictLiteral,
  Ellipsis,
  SpreadExpression,
  KeywordArgument,
] as const;

export type ExpressionKind = (typeof ALL_EXPRESSION_CLASSES)[number]['kind'];

export const EXPRESSION_KINDS: ReadonlySet<ExpressionKind> = new Set(
  ALL_EXPRESSION_CLASSES.map(C => C.kind)
);

/**
 * User-facing labels for each expression kind. Consumed by primitives.ts
 * when formatting type-mismatch errors (e.g., "Expected a number, got ...").
 */
export const KIND_LABELS: ReadonlyMap<ExpressionKind, string> = new Map([
  [StringLiteral.kind, 'a string'],
  [TemplateExpression.kind, 'a template'],
  [NumberLiteral.kind, 'a number'],
  [BooleanLiteral.kind, 'True or False'],
  [NoneLiteral.kind, 'None'],
  [Identifier.kind, 'an identifier'],
  [AtIdentifier.kind, 'a reference (e.g., @Foo)'],
  [MemberExpression.kind, 'a reference (e.g., @Foo.Bar)'],
  [SubscriptExpression.kind, 'a subscript expression'],
  [SliceExpression.kind, 'a slice'],
  [BinaryExpression.kind, 'a binary expression'],
  [UnaryExpression.kind, 'a unary expression'],
  [ComparisonExpression.kind, 'a comparison'],
  [TernaryExpression.kind, 'a ternary expression'],
  [CallExpression.kind, 'a function call'],
  [ListLiteral.kind, 'a list'],
  [DictLiteral.kind, 'a dictionary'],
  [Ellipsis.kind, 'an ellipsis (...)'],
  [SpreadExpression.kind, 'a spread expression'],
  [KeywordArgument.kind, 'a keyword argument'],
]);

const EXPRESSION_KIND_STRINGS: ReadonlySet<string> = EXPRESSION_KINDS;
export function isExpressionKind(kind: string): kind is ExpressionKind {
  return EXPRESSION_KIND_STRINGS.has(kind);
}

type ParseExprFn = (node: SyntaxNode) => Expression;

type ExpressionParser =
  | ((node: SyntaxNode) => Expression)
  | ((node: SyntaxNode, parseExpr: ParseExprFn) => Expression);

/**
 * Expression parser dispatch table.
 * Maps CST node types to their parser functions.
 */
export const expressionParsers = {
  string: (node: SyntaxNode) => StringLiteral.parse(node),
  template: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    TemplateExpression.parse(node, parseExpr),
  number: (node: SyntaxNode) => NumberLiteral.parse(node),
  True: (node: SyntaxNode) => BooleanLiteral.parse(node),
  False: (node: SyntaxNode) => BooleanLiteral.parse(node),
  None: (node: SyntaxNode) => NoneLiteral.parse(node),
  ellipsis: (node: SyntaxNode) => Ellipsis.parse(node),

  id: (node: SyntaxNode) => Identifier.parse(node),
  at_id: (node: SyntaxNode) => AtIdentifier.parse(node),

  member_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    MemberExpression.parse(node, parseExpr),
  subscript_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    SubscriptExpression.parse(node, parseExpr),
  slice_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    SliceExpression.parse(node, parseExpr),
  binary_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    BinaryExpression.parse(node, parseExpr),
  unary_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    UnaryExpression.parse(node, parseExpr),
  comparison_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    ComparisonExpression.parse(node, parseExpr),
  ternary_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    TernaryExpression.parse(node, parseExpr),
  call_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    CallExpression.parse(node, parseExpr),
  list: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    ListLiteral.parse(node, parseExpr),
  dictionary: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    DictLiteral.parse(node, parseExpr),
  spread_expression: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    SpreadExpression.parse(node, parseExpr),
  keyword_argument: (node: SyntaxNode, parseExpr: ParseExprFn) =>
    KeywordArgument.parse(node, parseExpr),
} satisfies Record<string, ExpressionParser>;
