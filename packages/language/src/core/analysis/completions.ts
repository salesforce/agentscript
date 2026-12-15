/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  AstRoot,
  AstNodeLike,
  FieldType,
  Schema,
  NamedBlockEntryType,
  GlobalScopeMember,
  SyntaxNode,
} from '../types.js';
import type { NamedMap } from '../named-map.js';
import {
  SymbolKind,
  astField,
  isNamedMap,
  isAstNodeLike,
  isCollectionFieldType,
  extractDiscriminantValue,
  hasDiscriminant,
  isGlobalScopeListMember,
  resolveFieldType,
  getKeyText,
} from '../types.js';
import { generateFieldSnippet } from './snippet-gen.js';
import {
  getScopedNamespaces,
  findScopeBlock,
  collectNamespaceMaps,
  resolveNamespaceKeys,
  resolveEntryAtRoot,
  resolveEntryInScope,
  getNamespaceMetadata,
  activeScopeForNamespace,
  isIsolatedNamespace,
  type ScopeContext,
  type SchemaContext,
} from './scope.js';
import { isPositionInRange, computeDetail } from './ast-utils.js';
import { recurseAstChildren } from './ast-walkers.js';
import { getSymbolNamespaceEntries, type DocumentSymbol } from './symbols.js';
import type { PositionIndex } from './position-index.js';
import { queryScopeAtPosition } from './position-index.js';
import { decomposeAtMemberExpression } from '../expressions.js';
import { RESERVED_BUILT_IN_RESPONSE_FORMATS } from '../response-format-constants.js';

/** A completion candidate returned by the dialect layer. */
export interface CompletionCandidate {
  name: string;
  kind: SymbolKind;
  detail?: string;
  documentation?: string;
  /** Auto-generated LSP snippet text with tab stops, for compound fields. */
  snippet?: string;
  /**
   * Text actually inserted at the cursor. Defaults to `name` when absent.
   * Used by enum-value candidates that need quoting (e.g. label `OpenAI`,
   * insertText `"OpenAI"`).
   */
  insertText?: string;
}

/**
 * Find the enclosing scope for a cursor position.
 *
 * Resolution order:
 *   1. Position index (O(1)) if provided, else CST walk of the AST.
 *   2. If that yields an empty scope and `source` is provided, fall back
 *      to an indentation-based scan of the source text.
 *
 * The indentation fallback exists because CST ranges on error-recovered
 * blocks (e.g. a partially-typed `with` line) may not contain the cursor,
 * so the CST walk returns `{}`. Scanning indentation gives a best-effort
 * reconstruction of the parent chain from what the user has typed.
 */
export function findEnclosingScope(
  ast: AstRoot,
  line: number,
  character: number,
  index?: PositionIndex,
  source?: string,
  ctx?: SchemaContext
): ScopeContext {
  const scope = index
    ? queryScopeAtPosition(index, line, character)
    : (() => {
        const s: Record<string, string> = {};
        walkScopeBlocks(ast, line, character, s, new Set());
        return s;
      })();

  if (Object.keys(scope).length > 0) return scope;

  if (source && ctx) {
    return scopeFromIndentation(source.split('\n'), line, ctx);
  }

  return scope;
}

/**
 * Reconstruct a ScopeContext from indentation by walking the parent chain
 * and recording `scopeAlias` → entry name for each `key name:` line.
 */
function scopeFromIndentation(
  lines: string[],
  cursorLine: number,
  ctx: SchemaContext
): ScopeContext {
  const scope: Record<string, string> = {};
  const rootSchema = ctx.info.schema;

  for (const { trimmed } of walkParentsByIndent(lines, cursorLine)) {
    const m = trimmed.match(/^([\w-]+)(?:\s+([\w-]+))?\s*:/);
    if (!m) continue;

    const key = m[1];
    const entryName = m[2];
    if (!entryName) continue;

    for (const schemaKey of resolveNamespaceKeys(key, ctx)) {
      const rawFt = rootSchema[schemaKey];
      if (!rawFt) continue;
      const ft = Array.isArray(rawFt) ? rawFt[0] : rawFt;
      if (ft.scopeAlias) {
        scope[ft.scopeAlias] = entryName;
      }
    }
  }

  return scope;
}

/**
 * Walk the AST looking for blocks with __scope that contain the cursor.
 * Map branches use position-based containment pruning with early return.
 */
function walkScopeBlocks(
  value: unknown,
  line: number,
  character: number,
  scope: Record<string, string>,
  visited: Set<unknown>
): void {
  if (!value || typeof value !== 'object') return;
  if (visited.has(value)) return;
  visited.add(value);

  if (isNamedMap(value)) {
    for (const [name, entry] of value) {
      if (!isAstNodeLike(entry)) continue;
      const cst = entry.__cst;
      if (!cst || !isPositionInRange(line, character, cst.range)) continue;

      const blockScope = entry.__scope;
      if (blockScope && typeof entry.__name === 'string') {
        scope[blockScope] = name;
      }

      recurseAstChildren(entry, (_k, child) => {
        walkScopeBlocks(child, line, character, scope, visited);
      });
      return;
    }
    return;
  }

  if (!isAstNodeLike(value)) return;

  const cst = value.__cst;
  if (cst && !isPositionInRange(line, character, cst.range)) return;

  recurseAstChildren(value, (_k, child) => {
    walkScopeBlocks(child, line, character, scope, visited);
  });
}

/** Get available namespace suggestions for bare @ or @partial. */
export function getAvailableNamespaces(
  ctx: SchemaContext,
  scope?: ScopeContext
): CompletionCandidate[] {
  const candidates: CompletionCandidate[] = [];

  for (const [ns, meta] of getNamespaceMetadata(ctx)) {
    if (
      meta.scopesRequired &&
      !activeScopeForNamespace(meta.scopesRequired, scope)
    ) {
      continue;
    }

    candidates.push({
      name: ns,
      kind: meta.kind,
      detail: meta.scopesRequired
        ? `(scoped to ${[...meta.scopesRequired].join(' or ')})`
        : undefined,
    });
  }

  return candidates;
}

/**
 * Get completion candidates for entries within a namespace.
 * For scoped namespaces, uses the cursor scope to find the right block.
 *
 * When `symbols` is provided, uses the pre-computed DocumentSymbol tree
 * to avoid re-walking the AST.
 *
 * When `line`/`character` are provided, applies a nested-run override for
 * colinear-resolved scoped namespaces (e.g. `outputs`): if the cursor is
 * inside a `set` clause of a nested `run @actions.X`, `@outputs.` resolves
 * against `X` instead of the enclosing binding's action. `with` clauses
 * are intentionally NOT overridden — their RHS passes inputs TO the run
 * and references the outer scope's outputs. Mirrors the lint-side
 * transparency rule in `undefined-reference.ts`.
 */
export function getCompletionCandidates(
  ast: AstRoot,
  namespace: string,
  ctx: SchemaContext,
  scope?: ScopeContext,
  symbols?: DocumentSymbol[],
  line?: number,
  character?: number
): CompletionCandidate[] {
  // Nested-run override for `outputs` (and any other colinear-resolved
  // scoped namespace). Computed before symbol lookup because the symbol
  // path resolves via scope-chain and would otherwise find the enclosing
  // binding's action outputs (stale) when binding name == action name.
  let effectiveScope = scope;
  if (
    line !== undefined &&
    character !== undefined &&
    ctx.scopedNamespaces.has(namespace) &&
    ctx.colinearResolvedScopes.has(namespace)
  ) {
    const scopesRequired = ctx.scopedNamespaces.get(namespace);
    // Pick the currently-active host scope so the override key matches
    // the cursor context. For colinear-resolved namespaces like @outputs,
    // this is typically `action` — and colinear namespaces only ever
    // appear under a single nested scope level, so the choice is stable.
    const activeScope = activeScopeForNamespace(scopesRequired, scope);
    const override = findNestedRunSetTarget(ast, line, character);
    if (activeScope && override !== undefined) {
      effectiveScope = { ...(scope ?? {}), [activeScope]: override };
    }
  }

  const scopesRequired = getScopedNamespaces(ctx).get(namespace);
  const activeScope = activeScopeForNamespace(scopesRequired, effectiveScope);
  // An isolated namespace offers only the active scope's own entries, which
  // the scoped-child lookup below returns. The symbol lookups can reach the
  // root-level definitions.
  const isolated = isIsolatedNamespace(ctx, activeScope, namespace);

  if (symbols && !isolated) {
    // When a cursor position is available, use position-based bottom-up
    // resolution so the innermost-enclosing namespace map wins (shadowing).
    // Without a position, fall back to scope-chain top-down resolution.
    const position =
      line !== undefined && character !== undefined
        ? { line, character }
        : undefined;
    const entries = getSymbolNamespaceEntries(
      symbols,
      namespace,
      ctx,
      effectiveScope,
      position
    );
    if (entries) {
      const scopedCandidates = entries.map(({ name, symbol }) => ({
        name,
        kind: symbol.kind,
        detail: symbol.detail,
      }));
      if (activeScope && ctx.invocationTargetNamespaces.has(namespace)) {
        return mergeCandidates(
          scopedCandidates,
          getRootCandidates(ast, namespace, ctx)
        );
      }
      return scopedCandidates;
    }
  }

  // Definition-vs-reference disambiguation. A namespace whose root block
  // declares the `invocationTarget` capability (e.g. `actions`) names a set
  // of DEFINITIONS that live at the document root. The same field name is
  // reused for the node-local BINDING block (`reasoning.actions`), which is
  // a reference target carrying a colinear resolvedType marker rather than
  // the capability — so it never enters `invocationTargetNamespaces`. An
  // at-prefixed `@actions.<x>` reference resolves to the definitions, so we
  // prefer the root candidates over the node-scoped bindings here. This
  // generalizes from capability metadata rather than special-casing the
  // `actions` field name.
  if (activeScope && effectiveScope) {
    if (ctx.invocationTargetNamespaces.has(namespace) && !isolated) {
      const rootDefs = getRootCandidates(ast, namespace, ctx);
      const scopedDefs = getScopedChildCandidates(
        ast,
        namespace,
        activeScope,
        effectiveScope,
        ctx
      );
      return mergeCandidates(scopedDefs, rootDefs);
    }
    return getScopedChildCandidates(
      ast,
      namespace,
      activeScope,
      effectiveScope,
      ctx
    );
  }

  const rootCandidates = getRootCandidates(ast, namespace, ctx);
  if (rootCandidates.length > 0) return rootCandidates;

  // Fallback: check global scopes. `globalMembers` is a map of member name ->
  // nested sub-members (or null for a leaf); the top-level completion offers
  // the member names themselves.
  const globalMembers = ctx.globalScopes.get(namespace);
  if (globalMembers) {
    return [...globalMembers].map(([member, decl]) => ({
      name: member,
      kind: globalScopeMemberKind(decl),
    }));
  }

  return [];
}

/** Merge fallback candidates without replacing same-named scoped entries. */
function mergeCandidates(
  primary: CompletionCandidate[],
  fallback: CompletionCandidate[]
): CompletionCandidate[] {
  const names = new Set(primary.map(candidate => candidate.name));
  return [
    ...primary,
    ...fallback.filter(candidate => !names.has(candidate.name)),
  ];
}

/**
 * Map a typed global-scope member to its LSP {@link SymbolKind}. Primitive
 * leaves surface as their value kind (so a boolean member shows a boolean
 * glyph); untyped members and nested objects fall back to `Property`.
 */
function globalScopeMemberKind(member: GlobalScopeMember): SymbolKind {
  switch (member.type) {
    case 'boolean':
      return SymbolKind.Boolean;
    case 'string':
    case 'id':
    case 'date':
    case 'datetime':
    case 'time':
    case 'timestamp':
      return SymbolKind.String;
    case 'number':
    case 'integer':
    case 'long':
    case 'currency':
      return SymbolKind.Number;
    case 'object':
      return SymbolKind.Object;
    default:
      return SymbolKind.Property;
  }
}

/**
 * Walk the AST at `line`/`character` looking for the deepest `SetClause`
 * containing the cursor whose enclosing frame is a `RunStatement`. If
 * found, returns the run target's action name (e.g. `inner` for
 * `run @actions.inner`). Otherwise returns `undefined`.
 *
 * Traversal tracks the current enclosing run target as it descends —
 * entering a `RunStatement` updates it to the run's target ref, and the
 * value is inherited by children until we hit another RunStatement or
 * leave the chain. When we encounter a `SetClause` CST range containing
 * the position AND we have an enclosing run target, return it.
 *
 * `WithClause` is NOT a trigger: its RHS passes inputs TO the run and
 * should reference the OUTER scope's outputs, not the run target's. The
 * walk recurses into WithClause children normally but never returns
 * early there.
 *
 * Nested runs: `run @actions.A` inside `run @actions.B` inside a binding
 * body will yield `A` when the cursor is in A's set clauses, `B` when in
 * B's set clauses (but not inside A), and `undefined` outside any set
 * clause of a nested run. The innermost matching frame wins because
 * `childRunTarget` is overwritten on each RunStatement descent.
 */
function findNestedRunSetTarget(
  ast: AstRoot,
  line: number,
  character: number
): string | undefined {
  return walkForNestedRunSet(ast, line, character, undefined, new Set());
}

function walkForNestedRunSet(
  value: unknown,
  line: number,
  character: number,
  enclosingRunTarget: string | undefined,
  visited: Set<unknown>
): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  if (visited.has(value)) return undefined;
  visited.add(value);

  if (isNamedMap(value)) {
    for (const [, entry] of value) {
      if (!isAstNodeLike(entry)) continue;
      const cst = entry.__cst;
      if (!cst || !isPositionInRange(line, character, cst.range)) continue;
      const result = walkForNestedRunSet(
        entry,
        line,
        character,
        enclosingRunTarget,
        visited
      );
      if (result !== undefined) return result;
    }
    return undefined;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const result = walkForNestedRunSet(
        item,
        line,
        character,
        enclosingRunTarget,
        visited
      );
      if (result !== undefined) return result;
    }
    return undefined;
  }

  if (!isAstNodeLike(value)) return undefined;

  const cst = value.__cst;
  if (cst && !isPositionInRange(line, character, cst.range)) return undefined;

  // Inside a SetClause with an enclosing run: this is our override target.
  // Checked before recursion because a SetClause's descendants are
  // expressions, which cannot contain further SetClause/RunStatement frames.
  if (value.__kind === 'SetClause' && enclosingRunTarget !== undefined) {
    return enclosingRunTarget;
  }

  // Entering a RunStatement updates the enclosing-run-target for children.
  // Decomposing `decomposeAtMemberExpression` handles both `@actions.X` and
  // bare `actions.X` forms; it returns `{ namespace, property }` where
  // `property` is the action name we need.
  let childRunTarget = enclosingRunTarget;
  if (value.__kind === 'RunStatement') {
    const target = (value as { target?: unknown }).target;
    if (target && typeof target === 'object') {
      const ref = decomposeAtMemberExpression(target);
      if (ref) {
        childRunTarget = ref.property;
      }
    }
  }

  let result: string | undefined;
  recurseAstChildren(value, (_k, child) => {
    if (result !== undefined) return;
    const sub = walkForNestedRunSet(
      child,
      line,
      character,
      childRunTarget,
      visited
    );
    if (sub !== undefined) result = sub;
  });

  return result;
}

function getRootCandidates(
  ast: AstRoot,
  namespace: string,
  ctx: SchemaContext
): CompletionCandidate[] {
  const candidates: CompletionCandidate[] = [];

  for (const key of resolveNamespaceKeys(namespace, ctx)) {
    const container = astField(ast, key);
    if (isNamedMap(container)) {
      collectMapCandidates(container, candidates);
    } else if (container && typeof container === 'object') {
      collectBlockCandidates(container, candidates);
    }
  }

  return candidates;
}

function getScopedChildCandidates(
  ast: AstRoot,
  namespace: string,
  targetScope: string,
  scope: ScopeContext,
  ctx: SchemaContext
): CompletionCandidate[] {
  const scopeBlock = findScopeBlock(ast, targetScope, scope, ctx);
  if (!scopeBlock) return [];

  const candidates: CompletionCandidate[] = [];
  for (const map of collectNamespaceMaps(scopeBlock, namespace)) {
    collectMapCandidates(map, candidates);
  }
  return candidates;
}

function collectMapCandidates(
  container: unknown,
  candidates: CompletionCandidate[]
): void {
  if (!isNamedMap(container)) return;

  for (const [name, entry] of container) {
    if (!isAstNodeLike(entry)) continue;

    const sym = entry.__symbol;
    const symbolKind = sym?.kind ?? SymbolKind.Property;
    const cst = entry.__cst;

    const detail = cst ? computeDetail(entry, entry.__kind, cst) : undefined;
    const documentation = extractCandidateDocumentation(entry);

    candidates.push({ name, kind: symbolKind, detail, documentation });
  }
}

function collectBlockCandidates(
  container: unknown,
  candidates: CompletionCandidate[]
): void {
  if (!isAstNodeLike(container) || isNamedMap(container)) return;

  for (const [name, field] of Object.entries(container)) {
    if (name.startsWith('__')) continue;
    if (!isAstNodeLike(field)) continue;

    const sym = field.__symbol;
    const symbolKind = sym?.kind ?? SymbolKind.Property;
    const cst = field.__cst;

    const detail = cst ? computeDetail(field, field.__kind, cst) : undefined;
    const documentation = extractCandidateDocumentation(field);

    candidates.push({ name, kind: symbolKind, detail, documentation });
  }
}

/**
 * Get field name completions for a cursor position.
 *
 * Uses the schema to determine valid fields at the current nesting level.
 * Returns field names not already present in the enclosing block.
 */
export function getFieldCompletions(
  ast: AstRoot,
  line: number,
  character: number,
  ctx: SchemaContext,
  /** Source text — enables indentation-based fallback for blank lines. */
  source?: string
): CompletionCandidate[] {
  const rootSchema = ctx.info.schema;
  const aliases = ctx.info.aliases;
  const tabSize = source ? inferIndentStep(ast, source) : DEFAULT_INDENT_STEP;

  let result = findEnclosingBlockWithSchema(ast, line, character, rootSchema);

  // On blank lines the CST-based lookup may resolve to a parent block
  // because the target entry's CST range only covers its content, not the
  // blank line above it.  Use indentation-based inference in two cases:
  //   1. CST returned nothing — pure fallback.
  //   2. The cursor line is blank — CST likely resolved too shallow.
  // When the CST already found a result on a non-blank line, trust it over
  // the regex-based heuristic which can misparse string keys, comments, etc.
  if (source) {
    const lines = source.split('\n');
    const currentLine = lines[line] ?? '';
    const isBlankLine = currentLine.trim() === '';

    if (!result || isBlankLine) {
      const inferred = inferBlockFromIndentation(
        ast,
        line,
        character,
        rootSchema,
        source
      );
      if (inferred) result = inferred;
    }
  }

  if (!result) {
    return Object.keys(rootSchema)
      .filter(key => !aliases[key])
      .filter(key => {
        const ft = Array.isArray(rootSchema[key])
          ? rootSchema[key][0]
          : rootSchema[key];
        if (ft.__metadata?.hidden) return false;
        return !(key in ast) || isNamedMap(astField(ast, key));
      })
      .map(key => {
        const ft = Array.isArray(rootSchema[key])
          ? rootSchema[key][0]
          : rootSchema[key];
        return {
          name: key,
          kind: fieldCompletionKind(ft),
          documentation: ft.__metadata?.description,
          snippet: generateFieldSnippet(key, ft, { tabSize }),
        };
      });
  }

  const { block, schema } = result;

  return Object.entries(schema)
    .filter(([name, ft]) => {
      const fieldType = Array.isArray(ft) ? ft[0] : ft;
      if (fieldType.__metadata?.hidden) return false;
      if (name in block) return false;
      const existing = block[name];
      return !existing || isNamedMap(existing);
    })
    .map(([name, ft]) => {
      const fieldType = Array.isArray(ft) ? ft[0] : ft;
      return {
        name,
        kind: fieldCompletionKind(fieldType),
        documentation: fieldType.__metadata?.description,
        snippet: generateFieldSnippet(name, fieldType, { tabSize }),
      };
    });
}

/**
 * Resolved schema context derived from the cursor's indentation and the AST.
 *
 * Shared between `getFieldCompletions` (via `inferBlockFromIndentation`) and
 * `getValueCompletions`. Walking parents twice with two slightly divergent
 * implementations was the bug source for W-22415806; both callers now use
 * this single resolver.
 */
interface IndentSchemaContext {
  /** Parent keys at strictly decreasing indents (root → cursor's parent). */
  parents: Array<{
    key: string;
    indent: number;
    line: number;
    entryName?: string;
  }>;
  /** Schema at the cursor's nesting level after variant/TypedMap resolution. */
  schema: Schema | Record<string, FieldType>;
  /**
   * Whether the cursor sits at a level where users type entry names (rather
   * than field keys / values).
   *   'none'  → inside a regular block; field/enum completions apply.
   *   'named' → entry-name level of a NamedMap or CollectionBlock.
   *   'typed' → entry-name level of a TypedMap; propertiesSchema fields apply.
   */
  mapLevel: 'none' | 'named' | 'typed';
  /**
   * The TypedMap field whose primitive-type keywords (`string`, `number`, …)
   * should be offered at value position. Set only when the cursor's parent is
   * a TypedMap entry. Independent of `mapLevel`; primitive keywords appear
   * after the colon on a TypedMap entry's value side.
   */
  typedMapField: FieldType | null;
  /**
   * The entry block factory whose (resolved) schema the cursor sits inside,
   * when the cursor's enclosing block is a CollectionBlock entry. Carries the
   * discriminant config (`discriminantField`, `discriminantValues`) so value
   * completions can offer variant discriminators even before the discriminant
   * value has been typed. `null` when the cursor is not inside such an entry.
   */
  entryBlock: NamedBlockEntryType | null;
  /** Cached source split into lines (avoid re-splitting in the caller). */
  lines: string[];
  /** Indent of the cursor line, in columns. */
  cursorIndent: number;
  /** Cursor line content (trimmed and raw both useful). */
  cursorLineRaw: string;
}

/**
 * Walk parents from the cursor up to the root and resolve the matching
 * schema, mirroring discriminant-based variant resolution from the AST.
 *
 * AgentScript uses indentation to define structure, so the indent hierarchy
 * maps directly to the schema hierarchy. This function:
 *
 * 1. Collects parent keys at strictly decreasing indent levels going upward
 * 2. Walks the schema top-down following those keys
 * 3. Tracks the matching AST node in lockstep so it can resolve
 *    discriminant-based variant schemas (e.g. `kind: "OpenAI"` exposes
 *    OpenAI-specific fields on top of the LLM base schema). Mirrors the
 *    CST-path resolution in `findEnclosingBlockWithSchema`.
 *
 * Returns `null` only when there is nothing useful for any caller (no
 * parents at all, or top-level cursor).
 */
function walkParentsToSchemaContext(
  ast: AstRoot,
  line: number,
  rootSchema: Schema | Record<string, FieldType>,
  source: string
): IndentSchemaContext | null {
  const lines = source.split('\n');
  const cursorLineRaw = lines[line] ?? '';
  const cursorIndent = getIndent(cursorLineRaw);

  if (cursorIndent === 0) return null;

  const parents: IndentSchemaContext['parents'] = [];
  for (const { line: l, indent, trimmed } of walkParentsByIndent(lines, line)) {
    const m = trimmed.match(/^([\w-]+)(?:\s+([\w-]+))?\s*:/);
    if (!m) continue;
    parents.unshift({ key: m[1], indent, line: l, entryName: m[2] });
  }

  if (parents.length === 0) return null;

  // Key distinction:
  //   NamedMap / CollectionBlock at entry level → no completions (user types names)
  //   TypedMap at entry level → show propertiesSchema (entries are typed
  //     declarations like "name: string", properties are useful here)
  let schema: Schema | Record<string, FieldType> = rootSchema;
  let mapLevel: IndentSchemaContext['mapLevel'] = 'none';
  let typedMapField: FieldType | null = null;
  let astCursor: unknown = ast;
  // Set only when the parent step entered a CollectionBlock; consumed on
  // the next step to resolve the variant/named schema for the entry once
  // its name is known.
  let pendingEntryBlock: NamedBlockEntryType | undefined;
  // The entry block factory the cursor's enclosing block resolves into.
  // Captured at each descent into a CollectionBlock entry so value
  // completions can read its discriminant config.
  let currentEntryBlock: NamedBlockEntryType | null = null;

  for (const { key, entryName } of parents) {
    const fieldDef = schema[key];
    if (fieldDef) {
      const ft = Array.isArray(fieldDef) ? fieldDef[0] : fieldDef;
      const isTypedMap = ft.__isTypedMap === true;
      const mapLike = ft.isNamed || ft.__isCollection || isTypedMap;

      if (mapLike) {
        const entrySchema = ft.schema ?? ft.propertiesSchema;
        typedMapField = isTypedMap ? ft : null;
        if (entrySchema) {
          schema = entrySchema;
          astCursor = isAstNodeLike(astCursor)
            ? astField(astCursor, key)
            : undefined;
          pendingEntryBlock = isCollectionFieldType(ft)
            ? ft.entryBlock
            : undefined;
          if (entryName) {
            mapLevel = 'none';
            astCursor = isNamedMap(astCursor)
              ? astCursor.get(entryName)
              : undefined;
            schema = resolveEntrySchema(astCursor, pendingEntryBlock, schema);
            currentEntryBlock = pendingEntryBlock ?? null;
            pendingEntryBlock = undefined;
            typedMapField = null;
          } else {
            mapLevel = isTypedMap ? 'typed' : 'named';
            currentEntryBlock = null;
          }
        }
      } else if (ft.schema) {
        schema = ft.schema;
        mapLevel = 'none';
        typedMapField = null;
        astCursor = isAstNodeLike(astCursor)
          ? astField(astCursor, key)
          : undefined;
        pendingEntryBlock = undefined;
        currentEntryBlock = null;
      } else {
        // Leaf field (no sub-schema, e.g. ProcedureValue) — cursor is
        // inside a value body where schema-based completions don't apply.
        return {
          parents,
          schema: {} as Schema,
          mapLevel: 'none',
          typedMapField: null,
          entryBlock: null,
          lines,
          cursorIndent,
          cursorLineRaw,
        };
      }
    } else {
      // Key not in schema = named entry key (e.g. "myLLM" inside `llm:`).
      // The parent map-like step already advanced the schema to the entry
      // schema; descend into the entry and resolve any variant schema.
      mapLevel = 'none';
      typedMapField = null;
      astCursor = isNamedMap(astCursor) ? astCursor.get(key) : undefined;
      schema = resolveEntrySchema(astCursor, pendingEntryBlock, schema);
      currentEntryBlock = pendingEntryBlock ?? null;
      pendingEntryBlock = undefined;
    }
  }

  return {
    parents,
    schema,
    mapLevel,
    typedMapField,
    entryBlock: currentEntryBlock,
    lines,
    cursorIndent,
    cursorLineRaw,
  };
}

/**
 * Indentation-based inference for schema context.
 *
 * Used by `getFieldCompletions` to surface field-key completions when the
 * CST walk returns nothing (blank line, error-recovered partial AST). Wraps
 * `walkParentsToSchemaContext` with the field-completion-specific
 * post-processing: synthetic block with sibling keys for already-present
 * field exclusion, leaf/named-gap returns.
 */
function inferBlockFromIndentation(
  ast: AstRoot,
  line: number,
  _character: number,
  rootSchema: Schema | Record<string, FieldType>,
  source: string
): { block: AstNodeLike; schema: Schema } | null {
  const ctx = walkParentsToSchemaContext(ast, line, rootSchema, source);
  if (!ctx) return null;

  const { parents, schema, mapLevel, lines, cursorIndent } = ctx;

  // Leaf field — suppress completions and override any CST-based result.
  if (!parents.length) return null;
  if (mapLevel === 'none' && schema === rootSchema) return null;

  // NamedMap/CollectionBlock at entry level → user types entry names, no completions
  if (mapLevel === 'named') {
    return {
      block: { __kind: 'NamedMapGap' } as unknown as AstNodeLike,
      schema: {} as Schema,
    };
  }
  // TypedMap at entry level → show propertiesSchema fields (mapLevel === 'typed')
  // Block level → show block schema fields (mapLevel === 'none')

  // Build a synthetic block with already-present sibling keys so the caller
  // can filter them out of completion suggestions.  Scan lines at cursor
  // indent within the parent block boundaries.
  const lastParent = parents[parents.length - 1];
  const presentKeys: Record<string, unknown> = { __kind: 'Synthetic' };
  for (let l = lastParent.line + 1; l < lines.length; l++) {
    const ln = lines[l];
    if (!ln || !ln.trim()) continue;
    const indent = getIndent(ln);
    // Stop at block boundary (line at or before parent indent)
    if (indent <= lastParent.indent) break;
    if (indent !== cursorIndent) continue;
    const km = ln.trimStart().match(/^([\w-]+)\s*:/);
    if (km && km[1] in (schema as Record<string, unknown>)) {
      presentKeys[km[1]] = true;
    }
  }

  return {
    block: presentKeys as unknown as AstNodeLike,
    schema: schema as Schema,
  };
}

/**
 * Resolve the schema variant for a parsed NamedMap entry, mirroring what
 * the dialect would compute at parse time. Tries discriminant-based
 * resolution first, then name-based, and falls back to `entrySchema` when
 * neither applies (or the entry is half-parsed / missing). The fallback
 * yields safe completions when the AST is partial: callers still get the
 * base schema rather than no completions at all.
 */
function resolveEntrySchema(
  entry: unknown,
  entryBlock: NamedBlockEntryType | undefined,
  entrySchema: Schema | Record<string, FieldType>
): Schema | Record<string, FieldType> {
  if (!entryBlock || !isAstNodeLike(entry)) return entrySchema;
  if (hasDiscriminant(entryBlock)) {
    const discValue = extractDiscriminantValue(
      entry,
      entryBlock.discriminantField
    );
    if (discValue) return entryBlock.resolveSchemaForDiscriminant(discValue);
    return entrySchema;
  }
  const name = typeof entry.__name === 'string' ? entry.__name : undefined;
  if (name) return entryBlock.resolveSchemaForName(name);
  return entrySchema;
}

function fieldCompletionKind(ft: FieldType | FieldType[]): SymbolKind {
  const resolved = Array.isArray(ft) ? ft[0] : ft;
  if (resolved.isNamed) return SymbolKind.Namespace;
  if (resolved.__isCollection) return SymbolKind.Namespace;
  if (resolved.schema) return SymbolKind.Object;
  return SymbolKind.Property;
}

/**
 * Walk the AST and schema tree in parallel to find the deepest block
 * whose CST range contains the cursor position.
 */
function findEnclosingBlockWithSchema(
  value: unknown,
  line: number,
  character: number,
  schema: Schema | Record<string, FieldType>,
  /** The NamedBlock entry type that owns this Map (used for variant schema resolution). */
  namedEntryType?: NamedBlockEntryType
): { block: AstNodeLike; schema: Schema } | null {
  if (!value || typeof value !== 'object') return null;

  if (isNamedMap(value)) {
    for (const [, entry] of value) {
      if (!isAstNodeLike(entry)) continue;
      const cst = entry.__cst;
      if (!cst || !isPositionInRange(line, character, cst.range)) continue;

      const entrySchema = resolveEntrySchema(entry, namedEntryType, schema);
      return (
        findDeeperBlock(entry, line, character, entrySchema) ?? {
          block: entry,
          schema: entrySchema,
        }
      );
    }
    return null;
  }

  if (!isAstNodeLike(value)) return null;

  for (const [key, ft] of Object.entries(schema)) {
    const fieldType = Array.isArray(ft) ? ft[0] : ft;
    const child = value[key];
    if (!child || typeof child !== 'object') continue;

    if (isNamedMap(child)) {
      if (fieldType.schema) {
        const entryType = isCollectionFieldType(fieldType)
          ? fieldType.entryBlock
          : undefined;
        const mapResult = findEnclosingBlockWithSchema(
          child,
          line,
          character,
          fieldType.schema,
          entryType
        );
        if (mapResult) return mapResult;
      }
      continue;
    }

    if (!isAstNodeLike(child)) continue;
    const cst = child.__cst;
    if (!cst || !isPositionInRange(line, character, cst.range)) continue;

    if (fieldType.schema) {
      const deeper = findEnclosingBlockWithSchema(
        child,
        line,
        character,
        fieldType.schema
      );
      if (deeper) return deeper;
      return { block: child, schema: fieldType.schema };
    }

    // Cursor is inside a leaf field (e.g. ProcedureValue) that has no
    // sub-schema — return an empty schema so no field completions appear.
    return { block: child, schema: {} as Schema };
  }

  return null;
}

function findDeeperBlock(
  obj: AstNodeLike,
  line: number,
  character: number,
  schema: Schema
): { block: AstNodeLike; schema: Schema } | null {
  for (const [key, ft] of Object.entries(schema)) {
    const fieldType = Array.isArray(ft) ? ft[0] : ft;
    const child = obj[key];
    if (!child || typeof child !== 'object') continue;

    if (isNamedMap(child) && fieldType.schema) {
      const result = findEnclosingBlockWithSchema(
        child,
        line,
        character,
        fieldType.schema
      );
      if (result) return result;
      continue;
    }

    if (!isAstNodeLike(child)) continue;
    const cst = child.__cst;
    if (!cst || !isPositionInRange(line, character, cst.range)) continue;

    if (fieldType.schema) {
      const deeper = findEnclosingBlockWithSchema(
        child,
        line,
        character,
        fieldType.schema
      );
      if (deeper) return deeper;
      return { block: child, schema: fieldType.schema };
    }
  }
  return null;
}

/** Resolve the schema field for the `key:` on the cursor line, or null. */
function fieldOnCursorLine(
  schema: Schema | Record<string, FieldType | FieldType[]>,
  cursorLineRaw: string
): { key: string; field: FieldType } | null {
  const m = cursorLineRaw.trimStart().match(/^([\w-]+)\s*:/);
  if (!m) return null;
  const def = (schema as Record<string, FieldType | FieldType[]>)[m[1]];
  if (!def) return null;
  return { key: m[1], field: resolveFieldType(def) };
}

/**
 * Resolve the schema {@link FieldType} whose *value* the cursor sits in, plus
 * the key path to it. Returns `null` when the position is not on a `key:`
 * value line or the key is not in the resolved schema.
 *
 * This is the value-position counterpart to the field-key resolution done
 * internally by {@link getValueCompletions}: it runs the same
 * indentation-based parent walk and cursor-line key lookup, but exposes the
 * resolved field so external tooling (e.g. an editor client) can inspect its
 * schema metadata — its constraints, `connectionRef`, etc. — at a position.
 * The `_character` parameter is currently unused (resolution is line-based,
 * robust while the value is empty/partial mid-edit) but kept for signature
 * symmetry with the other position-based analysis entry points.
 */
export function resolveFieldAtPosition(
  ast: AstRoot,
  line: number,
  _character: number,
  ctx: SchemaContext,
  source: string
): { field: FieldType; path: string[] } | null {
  const rootSchema = ctx.info.schema;
  const resolved = walkParentsToSchemaContext(ast, line, rootSchema, source);
  if (!resolved) return null;

  const { schema, parents, cursorLineRaw } = resolved;
  const onLine = fieldOnCursorLine(schema, cursorLineRaw);
  if (!onLine) return null;

  const path = [...parents.map(p => p.key), onLine.key];
  return { field: onLine.field, path };
}

/**
 * Get value-position completions for the cursor on `<key>: <CURSOR>`.
 *
 * Two sources contribute:
 *
 *  1. **Enum members** — when the cursor's key resolves to a `StringValue`
 *     (or other primitive) field whose schema declares
 *     `__metadata.constraints.enum`, each enum value is offered. Discriminant
 *     variants are honoured: if the enclosing entry has a discriminant set
 *     (e.g. `kind: "OpenAI"`), enum candidates come from the resolved variant
 *     schema, not the base.
 *
 *  2. **TypedMap primitive keywords** — when the cursor sits at the value
 *     side of a TypedMap entry (e.g. `name: <CURSOR>` under `variables:`),
 *     the TypedMap's primitive type keywords (`string`, `number`, …) are
 *     offered.
 *
 *  Both sources can fire independently; for fields like `visibility:` under
 *  a TypedMap variable entry only the enum branch fires (the cursor is at
 *  the property value, not the entry value).
 */
export function getValueCompletions(
  ast: AstRoot,
  line: number,
  _character: number,
  ctx: SchemaContext,
  source: string
): CompletionCandidate[] {
  const rootSchema = ctx.info.schema;
  const resolved = walkParentsToSchemaContext(ast, line, rootSchema, source);
  if (!resolved) return [];

  const { schema, typedMapField, entryBlock, cursorLineRaw } = resolved;
  const candidates: CompletionCandidate[] = [];

  // 1. Enum members for the cursor-line key, if any.
  const onLine = fieldOnCursorLine(schema, cursorLineRaw);
  if (onLine) {
    const ft = onLine.field;
    const enumValues = ft.__metadata?.constraints?.enum;
    const needsQuotes = ft.__accepts?.includes('StringLiteral');
    if (Array.isArray(enumValues)) {
      pushDiscriminatorCandidates(candidates, enumValues, needsQuotes);
    } else if (
      entryBlock &&
      entryBlock.discriminantField === onLine.key &&
      entryBlock.discriminantValues
    ) {
      // Discriminator declared via `.discriminant()` + `.variant()` with no
      // redundant `.enum()`: offer the variant names as the valid values.
      pushDiscriminatorCandidates(
        candidates,
        entryBlock.discriminantValues,
        needsQuotes
      );
    } else if (Array.isArray(ft.__metadata?.suggestions)) {
      // Completion-only hints via `.suggest()` — offered like enum members but
      // not validated, so values outside the list are still accepted.
      pushDiscriminatorCandidates(
        candidates,
        ft.__metadata.suggestions,
        needsQuotes
      );
    }
  }

  // 2. TypedMap primitive type keywords (e.g. string, number, boolean).
  if (typedMapField) {
    const primitiveTypes = typedMapField.__primitiveTypes ?? [];
    for (const pt of primitiveTypes) {
      candidates.push({
        name: pt.keyword,
        kind: SymbolKind.TypeParameter,
        documentation: pt.description,
      });
    }
  }

  return candidates;
}

/**
 * Push each discriminator value as an EnumMember candidate, quoting the
 * inserted text when the field accepts string literals. Shared between the
 * `.enum()` branch and the `.discriminant()` + `.variant()` branch so both
 * surface values identically.
 */
function pushDiscriminatorCandidates(
  candidates: CompletionCandidate[],
  values: ReadonlyArray<string | number | boolean>,
  needsQuotes: boolean | undefined
): void {
  for (const value of values) {
    const literal = String(value);
    candidates.push({
      name: literal,
      kind: SymbolKind.EnumMember,
      insertText: needsQuotes ? `"${literal}"` : literal,
    });
  }
}

function extractCandidateDocumentation(obj: AstNodeLike): string | undefined {
  const description = obj.description;
  if (isAstNodeLike(description)) {
    if (
      description.__kind === 'StringLiteral' &&
      typeof description.value === 'string'
    ) {
      return description.value;
    }
  }
  return undefined;
}

/** Read the string value of a node's `StringLiteral` field, if present. */
function extractStringField(
  obj: AstNodeLike,
  field: string
): string | undefined {
  const value = (obj as Record<string, unknown>)[field];
  if (
    isAstNodeLike(value) &&
    value.__kind === 'StringLiteral' &&
    typeof value.value === 'string'
  ) {
    return value.value;
  }
  return undefined;
}

/** Field name holding a structured-output block's enumerable property map. */
const OUTPUT_PROPERTIES_FIELD = 'properties';

/**
 * Locate the structured-output `properties` NamedMap on a resolved node,
 * following the schema-derived field path for its namespace. The path (e.g.
 * `['reasoning','outputs']` vs `['outputs']`) is computed in
 * `createSchemaContext` from the dialect's `structuredOutputField` marker, so
 * core branches on no dialect-specific node layout. Returns the properties
 * map, or null when the node declares no structured output.
 */
function findNodeOutputProperties(
  node: AstNodeLike,
  outputFieldPath: readonly string[] | undefined
): NamedMap<unknown> | null {
  if (!outputFieldPath || outputFieldPath.length === 0) return null;

  let current: AstNodeLike = node;
  for (const fieldName of outputFieldPath) {
    const next = (current as Record<string, unknown>)[fieldName];
    if (!isAstNodeLike(next)) return null;
    current = next;
  }

  const properties = (current as Record<string, unknown>)[
    OUTPUT_PROPERTIES_FIELD
  ];
  return isNamedMap(properties) ? properties : null;
}

/** Build completion candidates (name + type + docs) from a property NamedMap. */
function propertyMapCandidates(
  properties: NamedMap<unknown>
): CompletionCandidate[] {
  const candidates: CompletionCandidate[] = [];
  for (const [name, entry] of properties) {
    if (!isAstNodeLike(entry)) continue;
    const type = extractStringField(entry, 'type');
    candidates.push({
      name,
      kind: SymbolKind.Property,
      detail: type,
      documentation: extractCandidateDocumentation(entry),
    });
  }
  return candidates;
}

/**
 * Descend a structured-output `properties` map by the given nested property
 * names. Each step reads the named property's own `properties` map (structured
 * output supports nested objects), enabling completion past the first level
 * (e.g. `@<node>.output.address.`). Returns the map to enumerate at the
 * requested depth, or null when the path doesn't resolve to a nested object.
 */
function descendOutputProperties(
  properties: NamedMap<unknown>,
  nestedNames: readonly string[]
): NamedMap<unknown> | null {
  let current = properties;
  for (const name of nestedNames) {
    const entry = current.get(name);
    if (!isAstNodeLike(entry)) return null;
    const nested = (entry as Record<string, unknown>)[OUTPUT_PROPERTIES_FIELD];
    if (!isNamedMap(nested)) return null;
    current = nested;
  }
  return current;
}

/**
 * Unified node member-access completion of arbitrary depth, dispatched from
 * the LSP, which tokenizes `@<namespace>.<nodeName>.<member>…<partial>` and
 * passes the dot-separated parts. All member-name knowledge lives here (read
 * from the schema-derived context), so the LSP holds no member-name literal
 * and assumes no fixed depth.
 *
 * Dispatch on the member segments between `nodeName` and the trailing partial:
 *  - none                 → LEVEL 1: offer the node's member names.
 *  - [outputMember]       → LEVEL 2: enumerate the node's output properties.
 *  - [outputMember, …]    → descend into nested output objects.
 *
 * Returns an empty array when the path doesn't resolve, letting the LSP fall
 * through to the general `@ns.name` expression flow (preserving its
 * fall-through-on-empty semantics).
 */
export function getNodeMemberAccessCompletions(
  ast: AstRoot,
  parts: readonly string[],
  ctx: SchemaContext
): CompletionCandidate[] {
  // Need at least `namespace`, `nodeName`, and the trailing partial token.
  if (parts.length < 3) return [];

  const [namespace, nodeName, ...rest] = parts;

  // Global-scope member access, e.g. `@system_variables.last_reply.<partial>`.
  // Walk through the chain to reach the nested member, supporting arbitrary depth.
  const globalMembers = ctx.globalScopes.get(namespace);
  if (globalMembers) {
    // Walk through the path to find the target member's subMembers
    // rest contains: [already-typed segments..., partial-being-typed]
    // We need to resolve all but the last segment
    const pathToResolve = [nodeName, ...rest.slice(0, -1)];
    let currentMembers = globalMembers;

    for (const segment of pathToResolve) {
      const member = currentMembers.get(segment);
      // List-typed members (e.g. `uploaded_files`) are reached via a
      // subscript, not a bare `.`, so completion after `files.` intentionally
      // yields nothing. Element-field completions live under a distinct LSP
      // trigger path.
      if (!member || isGlobalScopeListMember(member)) return [];
      if (!member.subMembers) return [];
      currentMembers = member.subMembers;
    }

    // currentMembers now holds the completions to offer
    return [...currentMembers].map(([name, decl]) => ({
      name,
      kind: globalScopeMemberKind(decl),
    }));
  }
  // The last part is the partial being typed; the segments before it are the
  // already-committed member chain.
  const members = rest.slice(0, -1);

  if (!ctx.transitionTargetNamespaces.has(namespace)) return [];
  const node = resolveEntryAtRoot(ast, namespace, nodeName, ctx);
  if (!node) return [];

  if (members.length === 0) {
    return [...ctx.nodeMemberNames].map(name => ({
      name,
      kind: SymbolKind.Property,
    }));
  }

  // Beyond LEVEL 1, only the output member is enumerable; other members
  // (e.g. `input`) declare no schema-level sub-properties.
  if (members[0] !== ctx.nodeOutputMemberName) return [];

  const properties = findNodeOutputProperties(
    node,
    ctx.nodeOutputFieldPaths.get(namespace)
  );
  if (!properties) return [];

  const target = descendOutputProperties(properties, members.slice(1));
  if (!target) return [];

  return propertyMapCandidates(target);
}

/**
 * Get completion candidates for `with` clause parameter names.
 *
 * When the user types `with ` (or `with par`) inside a reasoning action
 * binding or a `run` statement, returns the input parameter names declared
 * on the referenced action definition, excluding parameters already bound
 * by sibling `with` lines.
 *
 * Supported contexts:
 * - Reasoning action binding: `binding_name: @ns.action` with `with` indented underneath.
 * - Run statement: `run @ns.action` with `with` indented underneath.
 * - Render clause: `render: @…response_formats.<name>` with `with` indented
 *   underneath — suggests the response format's input names, or a nested
 *   input's declared fields at a key inside an inline `{...}` value.
 *
 * Returns an empty array if the cursor is not at a `with` param (or, under
 * `render:`, a nested key) or no definition with inputs can be resolved.
 */
export function getWithCompletions(
  ast: AstRoot,
  line: number,
  character: number,
  ctx: SchemaContext,
  source: string
): CompletionCandidate[] {
  const lines = source.split('\n');
  const currentLine = lines[line] ?? '';

  // A `with` nested under a `render:` clause binds the response format's
  // inputs, not an action's. Resolve those first; a null result means the
  // `with` isn't in a render body, so fall through to the action path below.
  const renderInputs = renderWithInputCandidates(
    ast,
    line,
    character,
    ctx,
    lines
  );
  if (renderInputs) return renderInputs;

  // Guard: only activate when the cursor is on a line that starts with
  // `with` followed by an optional partial parameter name.
  // Examples that match: "        with ", "        with ord"
  // Examples that don't: "        with order_number = value", "set x = 1"
  // Drop a trailing CR so the `$` anchor holds on CRLF documents; the render
  // path above is already CR-robust, so this keeps both paths consistent.
  if (!/^\s+with\s+\w*$/.test(currentLine.replace(/\r$/, ''))) return [];

  // Step 1: Walk up source lines by indentation to find the enclosing
  // action reference — either `run @actions.X` or `binding: @actions.X`.
  // Returns { namespace: "actions", property: "X" } or null.
  const ref = findEnclosingActionRef(lines, line);
  if (!ref) return [];

  // Step 2: Resolve the enclosing ScopeContext. CST ranges on
  // error-recovered `with` lines often don't contain the cursor, so
  // `findEnclosingScope` falls back to an indentation-based reconstruction
  // when the CST-based result is empty.
  const scope = findEnclosingScope(
    ast,
    line,
    character,
    undefined,
    source,
    ctx
  );

  // Step 3: Resolve the action definition AST node carrying `inputs`.
  //
  // Try root-level first, then scoped. A binding entry can share its name
  // with the root-level definition it references (e.g.,
  // `foo: @actions.foo`); scoped-first would return the binding (no
  // `inputs`) instead of the definition (with `inputs`).
  const actionBlock =
    resolveEntryAtRoot(ast, ref.namespace, ref.property, ctx) ??
    resolveEntryInScope(ast, ref.namespace, ref.property, ctx, scope);
  if (!actionBlock) return [];

  // Step 4: Read the `inputs` field from the resolved action definition.
  // In the AST, `inputs` is a NamedMap where each key is a parameter name
  // and each value is a declaration node (e.g., `order_number: string`).
  const candidates: CompletionCandidate[] = [];
  const inputs = actionBlock.inputs;
  if (isNamedMap(inputs)) {
    // Collect parameter names already bound by sibling `with` lines so
    // we can exclude them from the suggestions. For example, if the user
    // already wrote `with order_number = ...` on a preceding line, we
    // should not suggest `order_number` again.
    const boundParams = collectBoundWithParams(lines, line);

    for (const [name, entry] of inputs) {
      // Skip parameters that are already bound
      if (boundParams.has(name)) continue;
      if (!isAstNodeLike(entry)) continue;
      // Extract the `description` field from the parameter declaration
      // node, if present, to show as documentation in the completion popup.
      const documentation = extractCandidateDocumentation(entry);
      candidates.push({
        name,
        kind: SymbolKind.Property,
        documentation,
      });
    }
  }

  return candidates;
}

// `with` plus whitespace or the line end — the shape of any `with` clause line,
// bound or not. `\b` would also match `with-foo:`, a key, not a `with` clause.
const WITH_LINE_RE = /^with(\s|$)/;

/**
 * True when the line is a `with` clause or a continuation line of its
 * multi-line value, where no field keyword is valid.
 */
export function isInWithClause(source: string, line: number): boolean {
  const lines = source.split('\n');
  if (WITH_LINE_RE.test((lines[line] ?? '').trimStart())) return true;
  // Check indent parents too, since only continuations nest under a `with`.
  for (const { trimmed } of walkParentsByIndent(lines, line)) {
    if (WITH_LINE_RE.test(trimmed)) return true;
  }
  return false;
}

// A `render:` clause line, leading indent and all, so it can test a raw line
// without an allocating `trimStart` on the per-keystroke prefix scan. `:`
// distinguishes it from the bare-`render` keyword (`RENDER_RE`) and from prose
// that merely starts with "render".
const RENDER_CLAUSE_RE = /^\s*render:/;

// The connection segment is optional: present in the longform
// `@connection.X.response_formats.Y`, absent in the shortform.
const RENDER_FORMAT_RE =
  /^render:\s*@(?:connection\.([\w-]+)\.)?response_formats\.([\w-]+)/;

/**
 * Candidates for a `with` clause nested under a `render:` — the input names
 * (or, inside an inline dict, a nested input's `fields:`) of the referenced
 * response format, minus those already bound.
 *
 * Returns null when the cursor isn't in a `render:` body, so the caller falls
 * back to action-binding resolution. Returns an empty array when it is but
 * the cursor isn't at a key or nothing resolves — e.g. a built-in primitive
 * format, which has no inputs — so the caller does not misread it as an
 * action `with`.
 */
function renderWithInputCandidates(
  ast: AstRoot,
  line: number,
  character: number,
  ctx: SchemaContext,
  lines: string[]
): CompletionCandidate[] | null {
  // Skip the CST walk when no `render:` line precedes the cursor, since a
  // render `with` always sits below one. Indentation can't bound the search
  // (a render body may hold a `}` dedented to column 0), so scan the prefix;
  // the enclosing-render check below is authoritative, this only trims work.
  let hasRenderAbove = false;
  for (let l = line; l >= 0; l--) {
    if (RENDER_CLAUSE_RE.test(lines[l] ?? '')) {
      hasRenderAbove = true;
      break;
    }
  }
  if (!hasRenderAbove) return null;

  const lastTyped = findLastTypedNode(ast.__cst.node, lines, line, character);
  const render = findAncestor(lastTyped?.node, 'render_statement');
  if (!lastTyped || !render) return null;

  const position = findKeyPosition(lastTyped, line, character);
  if (!position) return [];

  // Resolve the response format's `inputs:`. The connection comes from the ref
  // itself for the longform, and from the enclosing `when @connection.X` block
  // for the shortform, which omits it.
  const ref = render.text.match(RENDER_FORMAT_RE);
  const formatName = ref?.[2];
  const connection =
    ref?.[1] ??
    findAncestor(render, 'when_statement')?.text.match(WHEN_CONNECTION_RE)?.[1];
  const entry =
    formatName && connection
      ? resolveEntryAtRoot(ast, 'connection', connection, ctx)
      : undefined;
  const formats = entry?.response_formats;
  const format =
    isNamedMap(formats) && formatName ? formats.get(formatName) : undefined;

  // Descend one `fields:` level per key, as a list's items share its fields.
  // Read `fields:` directly or off a list element, as the agentforce dialect's
  // `resolveFieldsMap` (not importable here) does. One unwrap per key, so a
  // doubly-nested collection (list of list of object) resolves to no fields and
  // yields nothing — it never mis-suggests.
  let fields: unknown = isAstNodeLike(format) ? format.inputs : undefined;
  for (const key of position.path) {
    const props = isNamedMap(fields)
      ? readProperties(fields.get(key))
      : undefined;
    const typeProps = readProperties(props?.type);
    const nested =
      typeProps?.fields ?? readProperties(typeProps?.value)?.fields;
    fields = isNamedMap(nested) ? nested : undefined;
  }

  const candidates: CompletionCandidate[] = [];
  collectMapCandidates(fields, candidates);
  return candidates.filter(c => !position.boundKeys.includes(c.name));
}

/** Return the `properties` block of an AST node, if it has one. */
function readProperties(node: unknown): AstNodeLike | undefined {
  return isAstNodeLike(node)
    ? (node.properties as AstNodeLike | undefined)
    : undefined;
}

// Node types that no key can follow, so the cursor isn't at a key after one.
const NON_KEY_PRECEDERS = new Set(['}', ':', '=', 'comment']);

/** A CST node at the last typed character, and that character's position. */
interface TypedNode {
  line: number;
  character: number;
  node: SyntaxNode;
}

/**
 * Locate the `with` param or dict key the cursor is typing, across lines in
 * open brackets: the keys leading to it, and the keys already bound beside
 * it — in its dict, or by any `with` in its block at the top level.
 *
 * Returns null when the cursor can't start a key.
 */
function findKeyPosition(
  lastTyped: TypedNode,
  line: number,
  character: number
): { path: string[]; boundKeys: string[] } | null {
  const lastNode = lastTyped.node;
  // Reject `}`, `:`, `=`, or a comment, since no key can follow them.
  if (NON_KEY_PRECEDERS.has(lastNode.type)) return null;
  // True when whitespace sits between the last typed node and the cursor:
  // `lastTyped.character` is the line's trimmed-end column, so a later line or a
  // larger cursor column means a gap follows the last key character (`{seed `).
  const afterWhitespace =
    lastTyped.line < line || lastTyped.character < character;

  // Climb to the innermost dict or `with`, noting the key or param being typed.
  // An `expression` on the way up is a value position, where no key completes —
  // the grammar wraps a complete `with`/dict RHS value in one.
  let partial: SyntaxNode | undefined;
  let container: SyntaxNode | null = lastNode;
  while (
    container &&
    container.type !== 'dictionary' &&
    container.type !== 'with_statement'
  ) {
    if (container.type === 'expression') return null;
    // A `with` param has no distinct node type — it's an `id`/`string` in the
    // statement's `param` field — so recognize it by span-membership there.
    const isParam =
      container.parent?.type === 'with_statement' &&
      container.parent
        .childrenForFieldName('param')
        .some(param => sameSpan(param, container!));
    if (container.type === 'key' || isParam) partial = container;
    container = container.parent;
  }

  // Reject crossing a line outside a dict, since newlines end statements there.
  if (lastTyped.line < line && container?.type !== 'dictionary') return null;
  // Accept a bare `with `, which parses as an ERROR holding just the keyword.
  if (!container) {
    if (lastNode.text !== 'with' || !afterWhitespace) return null;
    const block = findAncestor(lastNode, 'procedure');
    return { path: [], boundKeys: collectBlockParams(block).map(readKeyName) };
  }
  // Reject whitespace after or in a key, since it ends the key (`{seed co`).
  if (partial && (afterWhitespace || /\s/.test(partial.text))) return null;

  // Build the key path from the container up to its `with_statement`, one entry
  // per enclosing dict key or `with` param, outermost first.
  const path: string[] = [];
  let node = container;
  while (node.type !== 'with_statement') {
    const parent = node.parent;
    if (!parent) return null;
    if (parent.type === 'dictionary_pair') {
      const key = parent.childForFieldName('key');
      if (!key) return null;
      path.unshift(readKeyName(key));
    } else if (parent.type === 'with_statement') {
      // Pair the value with the nearest param to its left. Pairing by ordinal
      // across the separate param/value lists would desync under error
      // recovery, where a value-less binding (`with a =, b = {`) drops a value.
      const value = node;
      const param = parent
        .childrenForFieldName('param')
        .filter(p => startsBefore(p, value))
        .at(-1);
      if (!param) return null;
      path.unshift(readKeyName(param));
    } else if (parent.type === 'call_expression') {
      return null; // Skip call arguments, whose keys belong to the call.
    }
    node = parent;
  }

  // Exclude keys already bound beside the cursor — dict siblings, else the
  // enclosing block's `with` params.
  const siblings =
    container.type === 'dictionary'
      ? container.namedChildren
          .filter(child => child.type === 'dictionary_pair')
          .flatMap(pair => pair.childForFieldName('key') ?? [])
      : collectBlockParams(container.parent);
  const boundKeys = siblings
    .filter(key => !partial || !sameSpan(key, partial))
    .map(readKeyName);
  return { path, boundKeys };
}

// Collect the params of every `with` statement in a block. The render path
// dedups through these CST param nodes, since it already holds a resolved block.
function collectBlockParams(block: SyntaxNode | null): SyntaxNode[] {
  return (block?.namedChildren ?? [])
    .filter(statement => statement.type === 'with_statement')
    .flatMap(statement => statement.childrenForFieldName('param'));
}

/**
 * Find the CST node at the last non-whitespace character before a position,
 * scanning back across lines, since whitespace has no node.
 *
 * Returns null when only whitespace precedes the position.
 */
function findLastTypedNode(
  root: SyntaxNode,
  lines: string[],
  line: number,
  character: number
): TypedNode | null {
  for (let l = line; l >= 0; l--) {
    const text = l === line ? (lines[l] ?? '').slice(0, character) : lines[l];
    const typedLength = text.trimEnd().length;
    if (!typedLength) continue;
    const node = findNodeAt(root, l, typedLength);
    // Look before a comment on an earlier line, since it doesn't end a dict.
    if (node?.type === 'comment' && l < line) {
      return findLastTypedNode(root, lines, node.startRow, node.startCol);
    }
    return node ? { line: l, character: typedLength, node } : null;
  }
  return null;
}

/** Find the nearest node of a type among a CST node and its ancestors. */
function findAncestor(
  node: SyntaxNode | null | undefined,
  type: string
): SyntaxNode | null {
  for (let n = node; n; n = n.parent) if (n.type === type) return n;
  return null;
}

// Compare nodes by source span, not object identity: the tree-sitter/WASM
// adapters re-wrap on every `.parent`/`childForFieldName`, so the same node
// read two ways is two instances. Spans are stable across every backend.
function sameSpan(a: SyntaxNode, b: SyntaxNode): boolean {
  return (
    a.startRow === b.startRow &&
    a.startCol === b.startCol &&
    a.endRow === b.endRow &&
    a.endCol === b.endCol
  );
}

/** True when `a` begins strictly before `b` in the source. */
function startsBefore(a: SyntaxNode, b: SyntaxNode): boolean {
  return (
    a.startRow < b.startRow ||
    (a.startRow === b.startRow && a.startCol < b.startCol)
  );
}

/**
 * Find the deepest CST node spanning a position, earliest child first.
 *
 * Counts a node's end as inside it, unlike hover-resolver's `findNodeAtPosition`.
 */
function findNodeAt(
  node: SyntaxNode,
  line: number,
  character: number
): SyntaxNode | null {
  const coversStart =
    node.startRow < line ||
    (node.startRow === line && node.startCol <= character);
  const endsAfter =
    node.endRow > line || (node.endRow === line && node.endCol >= character);
  if (!coversStart || !endsAfter) return null;

  for (const child of node.children) {
    const found = findNodeAt(child, line, character);
    if (found) return found;
  }
  return node;
}

/** Read the name a key or param node spells, without a string key's quotes. */
function readKeyName(node: SyntaxNode): string {
  // Unwrap a dict `key` node to its name, as `DictLiteral.parse` does.
  const name =
    node.type === 'key' && node.namedChildren.length > 0
      ? node.namedChildren[0]
      : node;
  return getKeyText(name);
}

/**
 * Walk up from `cursorLine` to find the enclosing `@namespace.name` action
 * reference. Returns the namespace and property from the first matching
 * parent line (`run @ns.name` or `binding: @ns.name`), or `null` if none
 * is found before the search bails at a non-matching lower-indent line.
 *
 * Source-text walking is used because `with` lines in error-recovered
 * ASTs often fall outside the CST range of the enclosing block.
 */
function findEnclosingActionRef(
  lines: string[],
  cursorLine: number
): { namespace: string; property: string } | null {
  // Only the first strictly-less-indented parent matters. If it isn't an
  // action reference, the `with` clause isn't under one — stop searching.
  for (const { trimmed } of walkParentsByIndent(lines, cursorLine)) {
    const runMatch = trimmed.match(/^run\s+@(\w+)\.([\w-]+)/);
    if (runMatch) return { namespace: runMatch[1], property: runMatch[2] };

    const entryMatch = trimmed.match(/^[\w-]+:\s+@(\w+)\.([\w-]+)/);
    if (entryMatch) {
      return { namespace: entryMatch[1], property: entryMatch[2] };
    }

    return null;
  }

  return null;
}

/**
 * Collect the set of `with` parameter names already bound at the same
 * indentation level as `cursorLine`, scanning both directions until the
 * parent (lower-indent) line is reached.
 */
function collectBoundWithParams(
  lines: string[],
  cursorLine: number
): Set<string> {
  const bound = new Set<string>();
  const cursorIndent = getIndent(lines[cursorLine]);

  // ── Scan upward from the cursor ────────────────────────────────────
  // Walk backward through preceding lines. Stop when we hit a line with
  // lower indentation (that's the parent action reference line).
  // Only collect lines at exactly the cursor's indentation level.
  for (let l = cursorLine - 1; l >= 0; l--) {
    const ln = lines[l];
    if (!ln || !ln.trim()) continue;
    const lineIndent = getIndent(ln);
    // Lower indentation = parent scope boundary, stop scanning
    if (lineIndent < cursorIndent) break;
    // Skip lines at deeper indentation (children of other clauses)
    if (lineIndent !== cursorIndent) continue;
    // Extract the parameter name from `with param_name = ...`
    const withParamMatch = ln.trim().match(/^with\s+([\w-]+)/);
    if (withParamMatch) {
      bound.add(withParamMatch[1]);
    }
  }

  // ── Scan downward from the cursor ──────────────────────────────────
  // Same logic in the forward direction — collect sibling `with` lines
  // that appear after the cursor line.
  for (let l = cursorLine + 1; l < lines.length; l++) {
    const ln = lines[l];
    if (!ln || !ln.trim()) continue;
    const lineIndent = getIndent(ln);
    if (lineIndent < cursorIndent) break;
    if (lineIndent !== cursorIndent) continue;
    const withParamMatch = ln.trim().match(/^with\s+([\w-]+)/);
    if (withParamMatch) {
      bound.add(withParamMatch[1]);
    }
  }

  return bound;
}

const WHEN_CONNECTION_RE = /^when\s+@connection\.([\w-]+)\b/;
const RENDER_RE = /^render\b/;
const SHOW_AND_RETURN_RE = /^show_and_return\b/;

/**
 * Suggest a `render: @response_formats.<name>` snippet when the cursor is on
 * an empty/partial-`render` line inside a `when @connection.X` block, which
 * requires exactly one such clause. Empty when not in a when-block, the text
 * isn't a prefix of `render`, or a `render:` sibling already exists.
 *
 * The snippet self-nests: `render:` must sit one indent step below the `when`.
 * Since the `when` line has no trailing `:`, editors don't auto-indent after
 * it, so the cursor is often still at the `when`'s own indent — we pad the
 * snippet to reach the child indent in that case.
 */
export function getWhenRenderCompletions(
  ast: AstRoot,
  line: number,
  _character: number,
  _ctx: SchemaContext,
  source: string
): CompletionCandidate[] {
  const lines = source.split('\n');
  const typed = (lines[line] ?? '').trim();
  if (typed !== '' && !'render'.startsWith(typed)) return [];

  const enclosing = findEnclosingStatement(lines, line, WHEN_CONNECTION_RE);
  if (!enclosing) return [];

  if (hasSiblingStatement(lines, line, RENDER_RE)) return [];

  const pad = selfNestPad(ast, source, lines, line, enclosing.indent);

  return [
    {
      name: 'render',
      kind: SymbolKind.Constant,
      detail: `Render a response format for @connection.${enclosing.match[1]}`,
      snippet: `${pad}render: @response_formats.\${1:format_name}`,
    },
  ];
}

/**
 * Suggest a `show_and_return: True|False` snippet when the cursor is on an
 * empty/partial-`show_and_return` line inside a `render:` body, which allows
 * exactly one such clause.
 */
export function getShowAndReturnCompletions(
  ast: AstRoot,
  line: number,
  _character: number,
  _ctx: SchemaContext,
  source: string
): CompletionCandidate[] {
  const lines = source.split('\n');
  const typed = (lines[line] ?? '').trim();
  if (typed !== '' && !'show_and_return'.startsWith(typed)) return [];

  const enclosing = findEnclosingStatement(lines, line, RENDER_RE);
  if (!enclosing) return [];

  if (hasSiblingStatement(lines, line, SHOW_AND_RETURN_RE)) return [];

  const pad = selfNestPad(ast, source, lines, line, enclosing.indent);

  return [
    {
      name: 'show_and_return',
      kind: SymbolKind.Constant,
      detail: 'End the turn after rendering (True) or keep reasoning (False)',
      snippet: `${pad}show_and_return: \${1|True,False|}`,
    },
  ];
}

/**
 * Left-pad a self-nesting snippet so it lands one indent step below its parent
 * statement. A colon-less parent line gets no editor auto-indent, so the cursor
 * often sits at the parent's own indent — this makes up the difference.
 */
function selfNestPad(
  ast: AstRoot,
  source: string,
  lines: string[],
  line: number,
  parentIndent: number
): string {
  const childIndent = parentIndent + inferIndentStep(ast, source);
  const cursorIndent = getIndent(lines[line] ?? '');
  return cursorIndent < childIndent
    ? ' '.repeat(childIndent - cursorIndent)
    : '';
}

/**
 * Find the statement line enclosing the cursor that matches `pattern` — used to
 * tell whether the cursor is placed to add a child clause under it. Returns the
 * line's `match` (for capture groups) and `indent`, or null.
 *
 * Counts as enclosed both when the cursor is nested in the body (a strictly-
 * shallower parent matches) and when it's on the line right after: a colon-less
 * statement gets no editor auto-indent, so the cursor often stays level with it.
 */
function findEnclosingStatement(
  lines: string[],
  cursorLine: number,
  pattern: RegExp
): { match: RegExpMatchArray; indent: number } | null {
  const cursorIndent = getIndent(lines[cursorLine] ?? '');

  // Case 1: cursor directly after the statement (nearest non-blank line above).
  for (let l = cursorLine - 1; l >= 0; l--) {
    const ln = lines[l];
    if (!ln || !ln.trim()) continue;
    const indent = getIndent(ln);
    const match = ln.trim().match(pattern);
    if (match && cursorIndent >= indent) return { match, indent };
    break; // only the nearest non-blank line qualifies as "adjacent"
  }

  // Case 2: cursor nested in the body — first strictly-shallower parent.
  const parent = walkParentsByIndent(lines, cursorLine).next().value;
  if (!parent) return null;
  const match = parent.trimmed.match(pattern);
  return match ? { match, indent: parent.indent } : null;
}

/**
 * Whether a sibling line at the cursor's own indentation already matches
 * `pattern`. Used to stop offering a clause that may appear only once per block
 * once one already exists among the cursor's siblings (e.g. a `when` body takes
 * a single `render:`; a `render:` body a single `show_and_return:`).
 */
function hasSiblingStatement(
  lines: string[],
  cursorLine: number,
  pattern: RegExp
): boolean {
  const cursorIndent = getIndent(lines[cursorLine] ?? '');

  const scan = (from: number, step: 1 | -1): boolean => {
    for (let l = from; l >= 0 && l < lines.length; l += step) {
      const ln = lines[l];
      if (!ln || !ln.trim()) continue;
      const indent = getIndent(ln);
      if (indent < cursorIndent) return false; // hit the parent boundary
      if (indent === cursorIndent && pattern.test(ln.trim())) return true;
    }
    return false;
  };

  return scan(cursorLine - 1, -1) || scan(cursorLine + 1, 1);
}

/**
 * List the response-format names for a `render:` value reference, in both:
 *   - shortform `@response_formats.<partial>` — connection taken from the
 *     enclosing `when @connection.X` block
 *   - longform `@connection.<surface>.response_formats.<partial>` — connection
 *     taken from the chain itself
 *
 * Returns the connection's declared formats plus the built-in `json`. Empty
 * when the cursor isn't on such a reference or no connection can be resolved.
 */
export function getResponseFormatCompletions(
  ast: AstRoot,
  line: number,
  character: number,
  ctx: SchemaContext,
  source: string
): CompletionCandidate[] {
  const lines = source.split('\n');
  const textBeforeCursor = (lines[line] ?? '').slice(0, character);

  let connection: string | undefined;
  const longform = textBeforeCursor.match(
    /@connection\.([\w-]+)\.response_formats\.\w*$/
  );
  if (longform) {
    connection = longform[1];
  } else if (/@response_formats\.\w*$/.test(textBeforeCursor)) {
    const parent = walkParentsByIndent(lines, line).next().value;
    connection = parent?.trimmed.match(WHEN_CONNECTION_RE)?.[1];
  }
  if (!connection) return [];

  const candidates: CompletionCandidate[] = [];
  const entry = resolveEntryAtRoot(ast, 'connection', connection, ctx);
  if (isNamedMap(entry?.response_formats)) {
    collectMapCandidates(entry.response_formats, candidates);
  }

  const declared = new Set(candidates.map(c => c.name));
  for (const builtin of RESERVED_BUILT_IN_RESPONSE_FORMATS) {
    if (!declared.has(builtin)) {
      candidates.push({
        name: builtin,
        kind: SymbolKind.Property,
        detail: 'Built-in response format',
      });
    }
  }

  return candidates;
}

/**
 * Members reachable via a longform `@connection.X.<member>...` reference.
 * Only `response_formats` resolves through the connection chain — connection
 * `inputs` are referenced via the top-level `@inputs` namespace, and the
 * connection's remaining fields aren't reference targets.
 */
const CONNECTION_REFERENCEABLE_MEMBERS = ['response_formats'];

/**
 * List the referenceable members at the intermediate `@connection.X.<partial>`
 * position, before a member is chosen. Empty when the named connection isn't
 * declared.
 */
export function getConnectionMemberCompletions(
  ast: AstRoot,
  ctx: SchemaContext,
  connectionName: string
): CompletionCandidate[] {
  if (!resolveEntryAtRoot(ast, 'connection', connectionName, ctx)) return [];
  return CONNECTION_REFERENCEABLE_MEMBERS.map(name => ({
    name,
    kind: SymbolKind.Property,
    detail: `Response formats declared on @connection.${connectionName}`,
  }));
}

/**
 * Get the indentation level (number of leading spaces) of a source line.
 */
function getIndent(line: string): number {
  return line.length - line.trimStart().length;
}

/** Min/max indent step we'll honour. Outside this range we fall back. */
const MIN_INDENT_STEP = 2;
const MAX_INDENT_STEP = 8;
const DEFAULT_INDENT_STEP = 4;

/**
 * Infer the document's indent step for snippet generation by walking the
 * AST. Used so completion-snippet bodies match the user's actual
 * indentation convention rather than a hardcoded 4 spaces.
 *
 * The dialect's grammar is whitespace-significant with a consistent step
 * across the whole document. We just need ONE structural parent→child
 * pair on different lines to recover the step.
 *
 * For each `AstNodeLike` we have a CST range, and the "structural indent"
 * of that node is the leading-whitespace count of the line where its CST
 * starts. Walking the AST depth-first and comparing line-indents between a
 * node and the nearest descendant that starts on a different line gives
 * the document's step.
 *
 * This is naturally immune to indented prose inside multi-line scalars
 * (`description: |` content is a StringLiteral leaf, not nested
 * `AstNodeLike` children with their own line starts).
 *
 * Result is clamped to [MIN_INDENT_STEP, MAX_INDENT_STEP]. When nothing
 * usable is found (empty file, single-line doc, totally broken parse), we
 * fall back to DEFAULT_INDENT_STEP.
 */
function inferIndentStep(ast: AstRoot, source: string): number {
  const lines = source.split('\n');
  const lineIndent = (line: number): number => {
    const ln = lines[line];
    if (ln === undefined) return -1;
    return ln.length - ln.trimStart().length;
  };

  let result: number | undefined;

  function visit(node: unknown, parentIndent: number): void {
    if (result !== undefined) return;
    if (!node || typeof node !== 'object') return;

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, parentIndent);
        if (result !== undefined) return;
      }
      return;
    }

    if (!isAstNodeLike(node) && !isNamedMap(node)) return;

    let nextParentIndent = parentIndent;
    const cst = (node as AstNodeLike).__cst;
    if (cst) {
      const indent = lineIndent(cst.range.start.line);
      if (indent >= 0 && parentIndent >= 0 && indent > parentIndent) {
        const delta = indent - parentIndent;
        if (delta >= MIN_INDENT_STEP && delta <= MAX_INDENT_STEP) {
          result = delta;
          return;
        }
      }
      if (indent >= 0) nextParentIndent = indent;
    }

    if (isNamedMap(node)) {
      for (const [, entry] of node) {
        visit(entry, nextParentIndent);
        if (result !== undefined) return;
      }
      return;
    }

    for (const [k, v] of Object.entries(node as AstNodeLike)) {
      if (k.startsWith('__')) continue;
      visit(v, nextParentIndent);
      if (result !== undefined) return;
    }
  }

  visit(ast, -1);
  return result ?? DEFAULT_INDENT_STEP;
}

/**
 * Yield non-blank lines above `cursorLine` at strictly decreasing
 * indentation — the structural parent chain in an indentation-based
 * grammar. Stops once a line at indent 0 is yielded.
 *
 * Each caller applies its own regex to `trimmed` to extract the fields
 * it needs (`key:`, `run @ns.name`, etc.).
 */
function* walkParentsByIndent(
  lines: string[],
  cursorLine: number
): Generator<{ line: number; indent: number; trimmed: string }> {
  let targetIndent = getIndent(lines[cursorLine] ?? '');
  for (let l = cursorLine - 1; l >= 0; l--) {
    const ln = lines[l];
    if (!ln || !ln.trim()) continue;
    const indent = getIndent(ln);
    if (indent >= targetIndent) continue;
    yield { line: l, indent, trimmed: ln.trimStart() };
    targetIndent = indent;
    if (indent === 0) break;
  }
}
