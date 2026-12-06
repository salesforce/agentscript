/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Validates render rule syntax on reasoning actions:
 * - Error when a `when` block is on a reasoning action not bound to
 *   `@actions.<name>` (e.g. `@utils.escalate`, `@connected_subagent.X`).
 * - Error when the `when` block's reference is not `@connection.<surface>`.
 * - Error when a `when @connection.X` block has no `render:` clause.
 * - Error when a `render:` clause appears outside a `when` block.
 * - Error when a `show_and_return:` clause appears outside a `render:` body.
 * - Error when a `when @connection` clause appears outside a reasoning action
 *   body (e.g. at the top level, or nested in an `if`/`run`/another `when`).
 * - Error when a `when` body has more than one `render:` clause.
 * - Error when two `when @connection.X` blocks under the same action target the
 *   same connection (a connection may have at most one render rule per action).
 * - Error when a `render:` body has more than one `show_and_return:` clause.
 * - Error when a `render:` body contains anything other than `with` bindings
 *   and `show_and_return:` (e.g. `if`/`set`/`run`/`escalate`).
 * - Error when a `when @connection` body contains anything other than a
 *   `render:` clause.
 * - Error when `render:` value is not `@response_formats.<name>` or
 *   `@connection.<X>.response_formats.<name>`.
 * - Error when a longform format ref names a different connection than the
 *   enclosing `when @connection.X`.
 * - Error when a format ref names a response_format that is neither a
 *   reserved built-in name (`json`) nor declared in the enclosing
 *   connection's `response_formats:` sub-map.
 * - Error when a connection declares a `response_formats:` entry using a
 *   reserved built-in name (e.g. `json`).
 * - Error when `show_and_return:` value is not a boolean literal.
 *
 * Diagnostic codes:
 *   when-non-action-binding (Error)
 *   render-rule-empty-when (Error)
 *   render-outside-when (Error)
 *   show-and-return-outside-render (Error)
 *   when-connection-outside-action (Error)
 *   render-rule-multiple-render (Error)
 *   render-rule-duplicate-connection (Error)
 *   render-rule-multiple-show-and-return (Error)
 *   render-rule-unsupported-statement (Error)
 *   render-rule-unsupported-when-statement (Error)
 *   when-non-connection-ref (Error)
 *   render-rule-invalid-format-ref (Error)
 *   render-rule-format-not-in-connection (Error)
 *   render-rule-format-connection-mismatch (Error)
 *   render-rule-show-and-return-not-bool (Error)
 *   response-format-reserved-name (Error)
 */

import type {
  AstNodeLike,
  AstRoot,
  LintPass,
  NamedMap,
  PassStore,
} from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';
import {
  attachDiagnostic,
  constraintValidationKey,
  lintDiagnostic,
  decomposeAtMemberChain,
  isAstNodeLike,
  isNamedMap,
  recurseAstChildren,
  resolveColinearAction,
  resolveNamespaceKeys,
  schemaContextKey,
  storeKey,
  RESERVED_BUILT_IN_RESPONSE_FORMATS,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';

type StmtNode = Record<string, unknown>;

/**
 * Index of connection-scoped response_format names — populated per document by
 * {@link connectionFormatsAnalyzer}. Keys are connection names (as authored in
 * `connection <name>:`); values are the ordered list of response_format names
 * declared in that connection's `response_formats:` sub-map.
 *
 * Empty when the active schema has no `connection` namespace (e.g. pure
 * agentscript). The render-rules pass treats an empty map as "unknown" and
 * skips ownership checks — mirrors the reasoning-actions analyzer pattern.
 *
 * Ordering matters: the empty-`when` render-rule fallback uses the first
 * element to name the concrete format that will be used at runtime.
 */
export const connectionFormatsIndexKey = storeKey<Map<string, string[]>>(
  'connection-formats-index'
);

class ConnectionFormatsAnalyzer implements LintPass {
  readonly id = connectionFormatsIndexKey;
  readonly description =
    'Indexes each connection’s response_formats sub-map for render-rule ownership checks';

  finalize(store: PassStore, root: AstRoot): void {
    const ctx = store.get(schemaContextKey);
    if (!ctx) return;

    const index = new Map<string, string[]>();
    const rootObj = root as AstNodeLike;
    const connectionKeys = resolveNamespaceKeys('connection', ctx);

    for (const key of connectionKeys) {
      const connections = rootObj[key];
      if (!isNamedMap(connections)) continue;
      for (const [connName, block] of connections as NamedMap<unknown>) {
        if (!block || typeof block !== 'object') continue;
        const formats = (block as AstNodeLike).response_formats;
        const names: string[] = [];
        if (isNamedMap(formats)) {
          for (const [
            formatName,
            formatBlock,
          ] of formats as NamedMap<unknown>) {
            names.push(formatName);
            if (RESERVED_BUILT_IN_RESPONSE_FORMATS.includes(formatName)) {
              const range = rangeOf(formatBlock);
              if (range) {
                attachDiagnostic(
                  formatBlock as AstNodeLike,
                  lintDiagnostic(
                    range,
                    `'${formatName}' is a reserved built-in response format name and cannot be declared as a user response format`,
                    DiagnosticSeverity.Error,
                    'response-format-reserved-name'
                  )
                );
              }
            }
          }
        }
        index.set(connName, names);
      }
    }

    store.set(connectionFormatsIndexKey, index);
  }
}

export function connectionFormatsAnalyzer(): LintPass {
  return new ConnectionFormatsAnalyzer();
}

function isKind(stmt: unknown, kind: string): stmt is StmtNode {
  return (
    typeof stmt === 'object' &&
    stmt !== null &&
    (stmt as { __kind?: string }).__kind === kind
  );
}

const RENDER_BODY_ALLOWED_KINDS = new Set([
  'ShowAndReturnStatement',
  'WithClause',
]);

/**
 * Emit `render-rule-unsupported-*` for one statement, naming its verbatim
 * leading keyword (the first CST token — `if`, `set`, `with`, …) in the message.
 */
function flagUnsupportedStatement(
  stmt: unknown,
  message: (what: string) => string,
  code: string
): void {
  const range = rangeOf(stmt);
  if (!range) return;
  const keyword = (
    stmt as { __cst?: CstMeta }
  ).__cst?.node?.children?.[0]?.text?.trim();
  const what = keyword ? `'${keyword}'` : 'this statement';
  attachDiagnostic(
    stmt as AstNodeLike,
    lintDiagnostic(range, message(what), DiagnosticSeverity.Error, code)
  );
}

function rangeOf(stmt: unknown): CstMeta['range'] | undefined {
  const cst = (stmt as { __cst?: CstMeta } | null)?.__cst;
  return cst?.range;
}

/**
 * A normalized format reference parsed from a `render:` value.
 * `connection` is set only for the longform `@connection.X.response_formats.Y`;
 * shortform refs (`@response_formats.Y`) leave it undefined and rely on the
 * enclosing `when @connection.X` for scope.
 */
export interface ParsedFormatRef {
  connection: string | undefined;
  name: string;
}

export function parseFormatRef(expr: unknown): ParsedFormatRef | null {
  const chain = decomposeAtMemberChain(expr);
  if (!chain) return null;
  const { namespace, path } = chain;

  if (namespace === 'response_formats' && path.length === 1) {
    return { connection: undefined, name: path[0] };
  }
  // @connection.<X>.response_formats.<Y>
  if (
    namespace === 'connection' &&
    path.length === 3 &&
    path[1] === 'response_formats'
  ) {
    return { connection: path[0], name: path[2] };
  }
  return null;
}

export function renderRulesRule(): LintPass {
  return new RenderRulesPass();
}

/**
 * Flags `when` blocks used on a reasoning action not bound to `@actions.<name>`.
 *
 * `when` attaches to a specific action invocation, so it's only valid on an
 * `@actions.<name>` binding — not `@utils.X`, `@connected_subagent.X`, etc.
 * `render:` / `show_and_return:` only nest inside `when`, so flagging the `when`
 * covers them too.
 */
function reportWhenOnNonActionBinding(
  statements: Array<Record<string, unknown>> | undefined
): void {
  if (!statements) return;
  for (const stmt of statements) {
    if ((stmt as { __kind?: string }).__kind !== 'WhenStatement') continue;
    // Squiggle the header line only (`when` keyword → end of subject), not the
    // whole multi-line block, so it marks the `when` clause and not its body.
    const stmtRange = (stmt.__cst as CstMeta | undefined)?.range;
    const subjectRange = (stmt as { subject?: { __cst?: CstMeta } }).subject
      ?.__cst?.range;
    const range =
      stmtRange && subjectRange
        ? { start: stmtRange.start, end: subjectRange.end }
        : stmtRange;
    if (!range) continue;
    attachDiagnostic(
      stmt,
      lintDiagnostic(
        range,
        "'when' is only supported on reasoning actions bound to '@actions.<name>'",
        DiagnosticSeverity.Error,
        'when-non-action-binding'
      )
    );
  }
}

/**
 * Visits every reasoning action in the document:
 * - any block type
 * - regardless of whether the action's signature resolves
 */
class RenderRulesPass implements LintPass {
  readonly id = storeKey('render-rules');
  readonly description =
    'Validates render: and show_and_return: clauses on reasoning actions';
  readonly requires = [connectionFormatsIndexKey];

  private reasoningActions: AstNodeLike[] = [];

  init(): void {
    this.reasoningActions = [];
  }

  enterNode(_key: string, value: unknown, _parent: unknown): void {
    if (isAstNodeLike(value) && value.__kind === 'ReasoningActionBlock') {
      this.reasoningActions.push(value);
    }
  }

  run(store: PassStore, _root: AstRoot): void {
    const connectionFormats = store.get(connectionFormatsIndexKey);
    if (!connectionFormats) return;

    for (const ra of this.reasoningActions) {
      const statements = ra.statements as
        | Array<Record<string, unknown>>
        | undefined;
      if (!statements) continue;

      // A bare reasoning action binds to the action of the same name.
      // A non-`actions` target (e.g. `@utils.escalate`, a connected_subagent)
      // can't carry render rules: flag its `when` blocks and skip content
      // validation so we don't pile redundant diagnostics onto them.
      if (ra.value && resolveColinearAction({ value: ra.value }) === null) {
        reportWhenOnNonActionBinding(statements);
        continue;
      }

      // Track which connections already have a `when @connection.X` block
      const seenConnections = new Set<string>();

      for (const stmt of statements) {
        // Placement of misplaced render:/show_and_return: (siblings of the
        // action, not nested in a when/render) is owned by RenderRuleScopePass,
        // which walks every node regardless of target resolution. Here we only
        // validate the content of well-placed `when @connection` blocks.
        if (!isKind(stmt, 'WhenStatement')) continue;

        // Enforce that the `when` block's subject is `@connection.<surface>`.
        // Accept only a single-level `@connection.<name>` — nested chains here
        // are ill-formed as a when-subject.
        const subject = (stmt as { subject?: unknown }).subject;
        const subjectChain = subject
          ? decomposeAtMemberChain(subject as never)
          : null;
        const whenConnection =
          subjectChain &&
          subjectChain.namespace === 'connection' &&
          subjectChain.path.length === 1
            ? subjectChain.path[0]
            : undefined;
        if (!whenConnection) {
          const refRange = rangeOf(subject) ?? rangeOf(stmt);
          if (refRange) {
            attachDiagnostic(
              stmt,
              lintDiagnostic(
                refRange,
                "'when' must reference '@connection.<connection>' (e.g. '@connection.messaging')",
                DiagnosticSeverity.Error,
                'when-non-connection-ref'
              )
            );
          }
          // Skip further checks — the shape is already broken.
          continue;
        }

        // A connection may have at most one render rule per action. Flag every
        // `when @connection.X` block after the first. Do not `continue` — the
        // block still runs through the checks below so independent authoring
        // errors (missing/duplicate `render:`, bad format ref, bad
        // `show_and_return:`)
        // are reported alongside the duplicate, not hidden by it.
        if (seenConnections.has(whenConnection)) {
          const refRange = rangeOf(subject) ?? rangeOf(stmt);
          if (refRange) {
            attachDiagnostic(
              stmt,
              lintDiagnostic(
                refRange,
                `Duplicate 'when @connection.${whenConnection}': an action can have only one per connection`,
                DiagnosticSeverity.Error,
                'render-rule-duplicate-connection'
              )
            );
          }
        }
        seenConnections.add(whenConnection);

        const body = (stmt as { body?: unknown[] }).body ?? [];
        const renderStmts = body.filter(s => isKind(s, 'RenderStatement'));

        // Only `render:` may sit directly under `when`. A `show_and_return:`
        // sibling here is a misplacement owned by RenderRuleScopePass; any other
        // statement is flagged as unsupported.
        for (const child of body) {
          if (isKind(child, 'RenderStatement')) continue;
          if (isKind(child, 'ShowAndReturnStatement')) continue;
          flagUnsupportedStatement(
            child,
            what =>
              `Invalid ${what} in 'when @connection.${whenConnection}': only 'render:' is allowed`,
            'render-rule-unsupported-when-statement'
          );
        }

        if (renderStmts.length === 0) {
          const range = rangeOf(stmt);
          if (range) {
            attachDiagnostic(
              stmt,
              lintDiagnostic(
                range,
                `'when @connection.${whenConnection}' requires a 'render:' statement`,
                DiagnosticSeverity.Error,
                'render-rule-empty-when'
              )
            );
          }
        } else if (renderStmts.length > 1) {
          for (const extra of renderStmts.slice(1)) {
            const range = rangeOf(extra);
            if (range) {
              attachDiagnostic(
                extra,
                lintDiagnostic(
                  range,
                  `Only one 'render:' is allowed per 'when @connection.${whenConnection}'`,
                  DiagnosticSeverity.Error,
                  'render-rule-multiple-render'
                )
              );
            }
          }
        }

        // Validate every `render:` body — each may contain at most one
        // `show_and_return:` clause.
        for (const render of renderStmts) {
          // Validate the render: value is a supported format reference.
          const renderValue = (render as { value?: unknown }).value;
          const parsed = renderValue ? parseFormatRef(renderValue) : null;
          const valueRange = rangeOf(renderValue) ?? rangeOf(render);

          if (!parsed) {
            if (valueRange) {
              attachDiagnostic(
                render,
                lintDiagnostic(
                  valueRange,
                  "'render:' value must be '@response_formats.<name>' or '@connection.<connection>.response_formats.<name>'",
                  DiagnosticSeverity.Error,
                  'render-rule-invalid-format-ref'
                )
              );
            }
          } else {
            // Longform must name the same connection as the enclosing `when`.
            if (
              parsed.connection !== undefined &&
              parsed.connection !== whenConnection
            ) {
              if (valueRange) {
                attachDiagnostic(
                  render,
                  lintDiagnostic(
                    valueRange,
                    `Inside 'when @connection.${whenConnection}', response format '${parsed.name}' must come from connection '${whenConnection}', not '${parsed.connection}'`,
                    DiagnosticSeverity.Error,
                    'render-rule-format-connection-mismatch'
                  )
                );
              }
            } else if (
              !RESERVED_BUILT_IN_RESPONSE_FORMATS.includes(parsed.name)
            ) {
              // Ownership check: non-reserved names must live in this
              // connection's response_formats sub-map. Skipped when the index
              // has no entry for the connection (unknown/undefined connection
              // is flagged elsewhere by undefined-reference passes).
              const formats = connectionFormats.get(whenConnection);
              if (formats && !formats.includes(parsed.name)) {
                if (valueRange) {
                  attachDiagnostic(
                    render,
                    lintDiagnostic(
                      valueRange,
                      `Response format '${parsed.name}' is not declared on connection '${whenConnection}'`,
                      DiagnosticSeverity.Error,
                      'render-rule-format-not-in-connection'
                    )
                  );
                }
              }
            }
          }

          const renderBody =
            (render as { body?: unknown[] }).body ?? ([] as unknown[]);

          // Only `with` bindings and `show_and_return:` may sit directly under
          // `render:`; anything else is unsupported.
          for (const child of renderBody) {
            const kind =
              isAstNodeLike(child) && typeof child.__kind === 'string'
                ? child.__kind
                : undefined;
            if (!kind || RENDER_BODY_ALLOWED_KINDS.has(kind)) continue;
            flagUnsupportedStatement(
              child,
              what =>
                `Invalid ${what} in 'render:': only 'with' and 'show_and_return:' are allowed`,
              'render-rule-unsupported-statement'
            );
          }

          const showAndReturnStmts = renderBody.filter(s =>
            isKind(s, 'ShowAndReturnStatement')
          );
          if (showAndReturnStmts.length > 1) {
            for (const extra of showAndReturnStmts.slice(1)) {
              const range = rangeOf(extra);
              if (range) {
                attachDiagnostic(
                  extra,
                  lintDiagnostic(
                    range,
                    "Only one 'show_and_return:' is allowed per 'render:'",
                    DiagnosticSeverity.Error,
                    'render-rule-multiple-show-and-return'
                  )
                );
              }
            }
          }

          // Validate each `show_and_return:` value is a boolean literal.
          for (const showAndReturn of showAndReturnStmts) {
            const showAndReturnValue = (showAndReturn as { value?: unknown })
              .value;
            const isBoolLiteral =
              typeof showAndReturnValue === 'object' &&
              showAndReturnValue !== null &&
              (showAndReturnValue as { __kind?: string }).__kind ===
                'BooleanLiteral';
            if (!isBoolLiteral) {
              const valueRange =
                rangeOf(showAndReturnValue) ?? rangeOf(showAndReturn);
              if (valueRange) {
                attachDiagnostic(
                  showAndReturn,
                  lintDiagnostic(
                    valueRange,
                    "'show_and_return:' value must be a boolean literal ('True' or 'False')",
                    DiagnosticSeverity.Error,
                    'render-rule-show-and-return-not-bool'
                  )
                );
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Detects render:, show_and_return:, and when @connection statements that
 * appear outside a reasoning action body — e.g. at the top level of a script,
 * inside an if/else body, or inside a run: block. These are ill-formed
 * regardless of the surrounding action structure and would otherwise slip past
 * `renderRulesRule` (which only inspects the top-level statement list of each
 * reasoning action).
 *
 * (Whether the action's target may carry render rules at all is a separate
 * concern owned by `RenderRulesPass`'s `when-non-action-binding`.)
 *
 * Diagnostic codes:
 *   render-outside-when (Error) — for RenderStatement outside reasoning action
 *   show-and-return-outside-render (Error) — for ShowAndReturnStatement outside reasoning action
 *   when-connection-outside-action (Error) — for WhenStatement outside reasoning action
 */
class RenderRuleScopePass implements LintPass {
  readonly id = storeKey('render-rule-scope');
  readonly description =
    'Detects render/show_and_return/when-connection statements outside a reasoning action body';

  private stack: AstNodeLike[] = [];

  init(): void {
    this.stack = [];
  }

  enterNode(_key: string, value: unknown, _parent: unknown): void {
    if (!isAstNodeLike(value)) return;
    const kind = value.__kind;

    if (
      kind === 'RenderStatement' ||
      kind === 'ShowAndReturnStatement' ||
      kind === 'WhenStatement'
    ) {
      // Placement is validated by the direct parent, so it fires regardless of
      // whether the enclosing action's target resolves — a stray render: is
      // still caught under an unresolved @connected_subagent.X target.
      if (!this.isWellPlaced(kind)) {
        const range = (value.__cst as CstMeta | undefined)?.range;
        if (range) {
          const { message, code } = misplacedMessage(kind);
          attachDiagnostic(
            value,
            lintDiagnostic(range, message, DiagnosticSeverity.Error, code)
          );
        }
      }
    }

    this.stack.push(value);
  }

  exitNode(_key: string, value: unknown, _parent: unknown): void {
    if (!isAstNodeLike(value)) return;
    this.stack.pop();
  }

  run(_store: PassStore, _root: AstRoot): void {
    // No-op — work happens during the walk.
  }

  /**
   * A render:/show_and_return:/when statement is well-placed when its direct
   * structural parent is the one construct that may contain it:
   *   render:          → a `when` block
   *   show_and_return: → a `render:` clause
   *   when @connection → a reasoning action body
   * Any other parent (top level, if/run body, sibling of the action, a `when`
   * nested in another `when`) is a misplacement.
   */
  private isWellPlaced(kind: string): boolean {
    const parent = this.nearestAncestorKind();
    if (kind === 'RenderStatement') return parent === 'WhenStatement';
    if (kind === 'ShowAndReturnStatement') return parent === 'RenderStatement';
    return parent === 'ReasoningActionBlock';
  }

  /** `__kind` of the nearest enclosing AST node, or undefined at the root. */
  private nearestAncestorKind(): string | undefined {
    return this.stack.length
      ? this.stack[this.stack.length - 1].__kind
      : undefined;
  }
}

function misplacedMessage(kind: string): { message: string; code: string } {
  if (kind === 'RenderStatement') {
    return {
      message:
        "'render:' must appear inside 'when @connection.<connection>' within a reasoning action body",
      code: 'render-outside-when',
    };
  }
  if (kind === 'ShowAndReturnStatement') {
    return {
      message:
        "'show_and_return:' must appear inside 'render:' within a reasoning action body",
      code: 'show-and-return-outside-render',
    };
  }
  return {
    message:
      "'when @connection.<connection>' must appear inside a reasoning action body",
    code: 'when-connection-outside-action',
  };
}

export function renderRuleScopePass(): LintPass {
  return new RenderRuleScopePass();
}

/**
 * `render:` clauses reference formats via two shapes:
 *   - `@response_formats.<name>`
 *   - `@connection.<surface>.response_formats.<name>`
 *
 * `response_formats` is a scoped namespace (via ResponseFormatBlock's
 * `scopeAlias`) that is not directly referenceable outside the block that
 * scopes it, so a bare `@response_formats.X` reference would otherwise trip
 * the `undefined-reference` pass with a "non-referenceable-scope" error. The
 * longform `@connection.X.response_formats.Y` chain likewise walks through
 * `response_formats`, which is not a top-level schema key, so it would trigger
 * an "unknown-property" chain diagnostic.
 *
 * Correctness of these references is checked structurally by
 * {@link renderRulesRule} (shape + ownership + reserved names) and by the
 * compiler (existence). This pass marks the reference expressions as
 * pre-validated so `undefinedReferencePass` skips them.
 *
 * Runs after `constraintValidationPass` (which publishes the `validatedRefs`
 * set) and before `undefinedReferencePass` (which reads it).
 */
class RenderTargetExemptionPass implements LintPass {
  readonly id = storeKey('render-target-exemption');
  readonly description =
    'Marks render: value expressions as pre-validated to avoid duplicate undefined-reference diagnostics';
  readonly requires = [constraintValidationKey];

  run(store: PassStore, root: AstRoot): void {
    const validatedRefs = store.get(constraintValidationKey);
    if (!validatedRefs) return;
    // Published as ReadonlySet, but the underlying set is mutable — this is
    // the same channel constraintValidationPass uses to record validations.
    const mutable = validatedRefs as Set<AstNodeLike>;
    walkForRenderTargets(root, mutable);
  }
}

function walkForRenderTargets(
  node: unknown,
  validatedRefs: Set<AstNodeLike>,
  visited: Set<unknown> = new Set()
): void {
  if (!node || typeof node !== 'object') return;
  if (visited.has(node)) return;
  visited.add(node);

  if (isAstNodeLike(node) && node.__kind === 'RenderStatement') {
    const value = (node as { value?: unknown }).value;
    if (isAstNodeLike(value)) {
      collectMemberChainNodes(value, validatedRefs);
    }
    // Short-form `@inputs.Y` values inside `with` bindings can't be resolved by
    // undefined-reference here — the enclosing connection is named by the
    // `when @connection.X`, not lexically. The render-with binding pass
    // validates them against that connection instead, so exempt them.
    const body = (node as { body?: unknown[] }).body ?? [];
    for (const stmt of body) {
      if (!isAstNodeLike(stmt) || stmt.__kind !== 'WithClause') continue;
      collectShortInputRefs((stmt as { value?: unknown }).value, validatedRefs);
    }
    return;
  }

  // Delegate to `recurseAstChildren` — the canonical traversal that reads
  // `__children` on blocks/sequences (where statements like RenderStatement
  // actually live) and falls back to `Object.entries` for expressions.
  recurseAstChildren(node, (_key, child) =>
    walkForRenderTargets(child, validatedRefs, visited)
  );
}

/**
 * Walk a MemberExpression chain and register every intermediate expression
 * node. `undefined-reference` inspects the leaf MemberExpression for shortform
 * refs (`@response_formats.X`) and the two-level tail for longform refs
 * (`@connection.messaging.response_formats.choices` → three levels), so
 * registering the whole chain covers both.
 */
function collectMemberChainNodes(
  expr: AstNodeLike,
  validatedRefs: Set<AstNodeLike>
): void {
  let current: unknown = expr;
  while (isAstNodeLike(current)) {
    validatedRefs.add(current);
    if (current.__kind !== 'MemberExpression') break;
    current = (current as { object?: unknown }).object;
  }
}

/**
 * Register every short-form `@inputs.X` member chain reachable from a `with`
 * binding value — including inside inline dict/list literals — so
 * undefined-reference skips them. Long-form `@connection.X.inputs.Y` chains
 * resolve normally and are left alone.
 */
function collectShortInputRefs(
  node: unknown,
  validatedRefs: Set<AstNodeLike>
): void {
  if (!node || typeof node !== 'object') return;
  if (isAstNodeLike(node)) {
    const chain = decomposeAtMemberChain(node);
    if (chain && chain.namespace === 'inputs') {
      collectMemberChainNodes(node, validatedRefs);
      return;
    }
  }
  recurseAstChildren(node as AstNodeLike, (_key, child) =>
    collectShortInputRefs(child, validatedRefs)
  );
}

export function renderTargetExemptionPass(): LintPass {
  return new RenderTargetExemptionPass();
}
