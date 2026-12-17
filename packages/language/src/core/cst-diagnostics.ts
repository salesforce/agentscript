/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { SyntaxNode, Range } from './types.js';
import { toRange } from './types.js';
import type { Diagnostic } from './diagnostics.js';
import {
  createDiagnostic,
  createParserDiagnostic,
  DiagnosticSeverity,
} from './diagnostics.js';

/** Warns on a statement where only fields or entries belong; the compiler ignores it. */
export function strayStatementDiagnostic(node: SyntaxNode): Diagnostic {
  // A template has no keyword: quote its first line, span all of it.
  if (node.type === 'template') {
    const firstLine = node.text.trim().split('\n')[0];
    return createDiagnostic(
      node,
      `Unexpected template \`${firstLine.length > 40 ? firstLine.slice(0, 40) + '…' : firstLine}\`. This statement is ignored.`,
      DiagnosticSeverity.Warning,
      'stray-statement'
    );
  }
  // Keyword tokens (e.g. `available`, `when`) precede the first operand or `:`: collect them.
  const keywordTokens: SyntaxNode[] = [];
  for (const token of node.children) {
    if (token.isNamed || token.text === ':') break;
    keywordTokens.push(token);
  }
  // A keyword-only statement (e.g. `escalate`) may have no tokens: fall back to its text.
  const keyword = keywordTokens.map(t => t.text).join(' ') || node.text;
  return createDiagnostic(
    {
      start: toRange(node).start,
      end: toRange(keywordTokens.at(-1) ?? node).end,
    },
    `Unexpected keyword \`${keyword}\`. This statement is ignored.`,
    DiagnosticSeverity.Warning,
    'stray-statement'
  );
}

/**
 * Compute a diagnostic range for a MISSING CST node.
 *
 * MISSING nodes are zero-width and sit where the parser gave up, which is
 * often the start of the *next* line (after consuming the newline). Anchor
 * the range to the previous sibling's end so the squiggly appears on the
 * line where the token was actually expected.
 */
export function missingNodeRange(node: SyntaxNode): Range {
  const range = toRange(node);
  const prev = node.previousSibling;
  if (
    prev &&
    range.start.line === range.end.line &&
    range.start.character === range.end.character &&
    prev.endPosition.row < node.startPosition.row
  ) {
    const end = prev.endPosition;
    return {
      start: { line: end.row, character: end.column },
      end: { line: end.row, character: end.column },
    };
  }
  return range;
}

/**
 * Collect diagnostics for ERROR and MISSING direct children of a CST node.
 *
 * Called at each AST parse boundary (mapping elements, expressions,
 * statements, root) so that diagnostics are attached to the AST node
 * that owns that CST region — consistent with how all other diagnostics
 * flow through `__diagnostics` → `collectDiagnostics()`.
 *
 * Checks ALL children (named + anonymous) since MISSING nodes for
 * punctuation tokens (`:`, `=`, quotes) are anonymous.
 */
export function collectAllCstDiagnostics(root: SyntaxNode): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  // Pre-order walk with an explicit stack (children pushed in reverse) rather
  // than recursion, so deeply nested CSTs — e.g. a long `a or b or c ...`
  // chain — can't overflow the call stack.
  const stack: Array<{ node: SyntaxNode; parent: SyntaxNode }> = [];
  const pushChildren = (parent: SyntaxNode) => {
    const children = parent.children;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], parent });
    }
  };

  pushChildren(root);
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const { node: child, parent } = entry;
    if (child.isMissing) {
      diagnostics.push(
        createParserDiagnostic(
          missingNodeRange(child),
          `Missing ${child.type}`,
          'missing-token'
        )
      );
      continue;
    }
    // Skip ERROR nodes inside run_statement — RunStatement.parse
    // produces a more specific diagnostic for `with ...` errors.
    if (child.isError && parent.type !== 'run_statement') {
      const text = child.text?.trim();
      diagnostics.push(
        createParserDiagnostic(
          child,
          text
            ? `Syntax error: unexpected \`${text.length > 40 ? text.slice(0, 40) + '…' : text}\``
            : 'Syntax error',
          'syntax-error'
        )
      );
    }
    // Descend into everything but MISSING nodes — including ERROR nodes, to
    // catch nested MISSING/ERROR nodes.
    pushChildren(child);
  }
  return diagnostics;
}
