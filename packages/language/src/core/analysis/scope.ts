/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  AstRoot,
  FieldType,
  Schema,
  AstNodeLike,
  SchemaInfo,
  GlobalScopeMember,
  GlobalScopeMembers,
  GlobalScopeMemberDecl,
} from '../types.js';
import type { NamedMap } from '../block.js';
import {
  SymbolKind,
  astField,
  isNamedMap,
  isAstNodeLike,
  isCollectionFieldType,
  resolveFieldType,
} from '../types.js';

/**
 * Enclosing block scope for a position in the AST.
 *
 * Keys are scope names from NamedBlocks (e.g., 'topic', 'action'),
 * values are block instance names. Example: `{ topic: 'main', action: 'fetch_data' }`
 */
export type ScopeContext = Readonly<Record<string, string>>;

/** Metadata for a namespace, used for bare-@ completions. */
export interface NamespaceMeta {
  kind: SymbolKind;
  /**
   * Set of scope levels that host this namespace. A namespace is "in scope"
   * when any of these scope levels is active. Multiple entries appear when
   * peer root-level blocks share a namespace (e.g., `actions` is defined on
   * both `topic` and `subagent` in AgentForce).
   */
  scopesRequired?: ReadonlySet<string>;
}

/** Pre-computed schema-derived data. Create via `createSchemaContext(info)`. */
export interface SchemaContext {
  readonly info: SchemaInfo;
  /**
   * Maps a namespace name to the set of scope levels that host its
   * definitions. A namespace may appear under multiple peer scopes — for
   * example, `actions` is defined on both `topic` and `subagent` in
   * AgentForce — so the value is a set, not a single scope.
   */
  readonly scopedNamespaces: ReadonlyMap<string, ReadonlySet<string>>;
  readonly scopeNavigation: ReadonlyMap<string, ScopeNavInfo>;
  readonly namespaceMetadata: ReadonlyMap<string, NamespaceMeta>;
  readonly schemaNamespaces: ReadonlySet<string>;
  /**
   * Global scopes: namespace -> member -> {@link GlobalScopeMember}. Each
   * member is a typed declaration carrying an optional primitive `type`, an
   * optional semantic `capability`, and optional nested `subMembers` (for
   * arbitrary-depth access like `@system_variables.last_reply.interrupted`).
   * A member may also declare itself a list of typed elements (`list: true`
   * + `elementFields`), which lets the lint pass validate attribute accesses
   * reached through a subscript (`@system_variables.uploaded_files[0].id`).
   * Dialects may declare a scope in shorthand (a flat `Set`, or a `Map` whose
   * values are `null` / primitive strings / sub-member sets); it is normalized
   * here to this uniform typed shape.
   */
  readonly globalScopes: ReadonlyMap<
    string,
    ReadonlyMap<string, GlobalScopeMember>
  >;
  /** Scoped namespaces that support colinear cross-block @-reference resolution (e.g., 'outputs'). */
  readonly colinearResolvedScopes: ReadonlySet<string>;
  /** Namespaces whose blocks declare the 'invocationTarget' capability (can be called as a tool). */
  readonly invocationTargetNamespaces: ReadonlySet<string>;
  /**
   * Scope level -> namespaces that resolve only inside that scope, from
   * `NamedBlockOpts.isolatedNamespaces`. Root-level definitions of these
   * namespaces are not visible inside the scope.
   */
  readonly isolatedNamespaces: ReadonlyMap<string, ReadonlySet<string>>;
  /** Namespaces whose blocks declare the 'transitionTarget' capability (can receive a handoff/transition). */
  readonly transitionTargetNamespaces: ReadonlySet<string>;
  /**
   * Member names offered on a resolved node reference inside an expression
   * (`@<nodeType>.<nodeName>.<member>`). Sourced from the dialect's
   * `SchemaInfo.nodeMemberAccess` descriptor, not a core literal. Empty when
   * the dialect declares no node-member surface.
   */
  readonly nodeMemberNames: ReadonlySet<string>;
  /**
   * The member name that enumerates a node's structured output (the
   * `output` member), or undefined when the dialect declares none.
   */
  readonly nodeOutputMemberName: string | undefined;
  /**
   * For each transitionTarget namespace, the field-name path from the node
   * entry block down to its `structuredOutputField`-marked block (e.g.
   * `['reasoning','outputs']` or `['outputs']`). Schema-derived so core
   * never hardcodes where a dialect nests structured output. Absent for
   * nodes that declare no structured-output field.
   */
  readonly nodeOutputFieldPaths: ReadonlyMap<string, readonly string[]>;
}

/** Create a SchemaContext from a SchemaInfo. All derived data is computed eagerly. */
export function createSchemaContext(info: SchemaInfo): SchemaContext {
  const scopedNamespaces = buildScopedNamespaces(info);
  const scopeNavigation = buildScopeNavigation(info);
  const namespaceMetadata = buildNamespaceMetadata(info, scopedNamespaces);
  const schemaNamespaces: ReadonlySet<string> = new Set(
    Object.keys(info.schema)
  );

  // Collect all reserved namespace names: schema keys, scoped namespaces, and alias keys/values
  const reservedNamespaces = new Set<string>([
    ...schemaNamespaces,
    ...scopedNamespaces.keys(),
    ...Object.keys(info.aliases),
    ...Object.values(info.aliases),
  ]);

  // Build global scopes map and register them in namespace metadata.
  // Normalize each scope to a member -> nested-sub-members map (null = leaf),
  // so a dialect may declare a flat scope as a plain Set and a nested one as a Map.
  const globalScopes = new Map<
    string,
    ReadonlyMap<string, GlobalScopeMember>
  >();
  if (info.globalScopes) {
    for (const [ns, scope] of Object.entries(info.globalScopes)) {
      if (reservedNamespaces.has(ns)) {
        throw new Error(
          `Global scope namespace '${ns}' collides with an existing namespace. ` +
            `Global scopes must use unique namespaces that don't overlap with ` +
            `schema keys, scoped namespaces, or aliases. ` +
            `This is a configuration error in the dialect's SchemaInfo.`
        );
      }
      globalScopes.set(ns, normalizeGlobalScope(scope));
      if (!namespaceMetadata.has(ns)) {
        namespaceMetadata.set(ns, { kind: SymbolKind.Namespace });
      }
    }
  }

  // Derive colinear-resolved scopes from fields marked as referenceable
  const referenceableFields = collectReferenceableFields(info.schema);
  const colinearResolvedScopes: ReadonlySet<string> = new Set(
    [...scopedNamespaces.keys()].filter(ns => referenceableFields.has(ns))
  );

  const capabilityNamespaces = buildCapabilityNamespaces(info);

  const nodeMemberNames: ReadonlySet<string> = new Set(
    info.nodeMemberAccess?.members ?? []
  );
  const nodeOutputFieldPaths = buildNodeOutputFieldPaths(
    info,
    capabilityNamespaces.transitionTarget
  );

  return {
    info,
    scopedNamespaces,
    scopeNavigation,
    namespaceMetadata,
    schemaNamespaces,
    globalScopes,
    colinearResolvedScopes,
    invocationTargetNamespaces: capabilityNamespaces.invocationTarget,
    isolatedNamespaces: buildIsolatedNamespaces(info),
    transitionTargetNamespaces: capabilityNamespaces.transitionTarget,
    nodeMemberNames,
    nodeOutputMemberName: info.nodeMemberAccess?.outputMember,
    nodeOutputFieldPaths,
  };
}

/**
 * Normalize a dialect-declared global scope into the internal typed member map.
 *
 * Accepts every declaration shorthand and produces a uniform
 * `member -> GlobalScopeMember` map:
 * - a flat `Set<string>` — each member becomes a bare leaf (`{}`), preserving
 *   `'*'` wildcards as ordinary member keys.
 * - a `Map` value of `null` — a bare leaf (`{}`).
 * - a `Map` value that is a primitive-type string — a typed leaf (`{ type }`).
 * - a `Map` value that is a `Set<string>` — a nested member whose sub-members
 *   are untyped leaves.
 * - a `Map` value that is a {@link GlobalScopeMemberSpec} — the full form; its
 *   `subMembers` recurse to arbitrary depth, and it may additionally declare
 *   `list: true` + `elementFields` for a list-of-typed-elements member.
 */
function isReadonlyStringSet(value: unknown): value is ReadonlySet<string> {
  return value instanceof Set;
}

function normalizeGlobalScope(
  scope: GlobalScopeMembers
): ReadonlyMap<string, GlobalScopeMember> {
  const normalized = new Map<string, GlobalScopeMember>();
  if (isReadonlyStringSet(scope)) {
    for (const member of scope) normalized.set(member, {});
    return normalized;
  }
  for (const [member, decl] of scope) {
    normalized.set(member, normalizeGlobalScopeMember(decl));
  }
  return normalized;
}

/** Normalize a single member declaration into a {@link GlobalScopeMember}. */
function normalizeGlobalScopeMember(
  decl: GlobalScopeMemberDecl
): GlobalScopeMember {
  if (decl == null) return {};
  if (typeof decl === 'string') return { type: decl };
  if (isReadonlyStringSet(decl)) {
    return { subMembers: subMemberSetToMap(decl) };
  }
  // Full spec form.
  const member: {
    type?: GlobalScopeMember['type'];
    capability?: GlobalScopeMember['capability'];
    subMembers?: ReadonlyMap<string, GlobalScopeMember>;
    list?: true;
    elementFields?: ReadonlySet<string>;
  } = {};
  if (decl.type !== undefined) member.type = decl.type;
  if (decl.capability !== undefined) member.capability = decl.capability;
  if (decl.subMembers !== undefined) {
    if (isReadonlyStringSet(decl.subMembers)) {
      member.subMembers = subMemberSetToMap(decl.subMembers);
    } else {
      const subMembers = new Map<string, GlobalScopeMember>();
      for (const [sub, subDecl] of decl.subMembers) {
        subMembers.set(sub, normalizeGlobalScopeMember(subDecl));
      }
      member.subMembers = subMembers;
    }
  }
  if (decl.list === true) member.list = true;
  if (decl.elementFields !== undefined) {
    member.elementFields = decl.elementFields;
  }
  return member;
}

function subMemberSetToMap(
  set: ReadonlySet<string>
): ReadonlyMap<string, GlobalScopeMember> {
  const subMembers = new Map<string, GlobalScopeMember>();
  for (const sub of set) subMembers.set(sub, {});
  return subMembers;
}

/**
 * For each transitionTarget namespace, locate the field-name path from the
 * node entry block to its `structuredOutputField`-marked block. Walks the
 * entry schema (recursing into nested blocks) exactly like the schema-driven
 * graph extractor discovers its markers, so the structured-output location
 * stays a property of the dialect schema, not a hardcoded path in core.
 */
function buildNodeOutputFieldPaths(
  info: SchemaInfo,
  transitionTargetNamespaces: ReadonlySet<string>
): ReadonlyMap<string, readonly string[]> {
  const paths = new Map<string, readonly string[]>();
  for (const namespace of transitionTargetNamespaces) {
    const rawFt = info.schema[namespace];
    if (!rawFt) continue;
    const entrySchema = resolveEntrySchema(resolveFieldType(rawFt));
    if (!entrySchema) continue;
    const path = findStructuredOutputPath(entrySchema);
    if (path) paths.set(namespace, path);
  }
  return paths;
}

/**
 * Resolve a top-level schema field to the schema of the entries it holds —
 * the per-instance schema for a (named) collection, or the field's own
 * schema for a plain block. Returns undefined when neither applies.
 */
function resolveEntrySchema(fieldType: FieldType): Schema | undefined {
  if (isCollectionFieldType(fieldType)) return fieldType.entryBlock.schema;
  return fieldType.schema;
}

/**
 * Depth-first search for the field marked `structuredOutputField`, returning
 * the path of field names leading to it (e.g. `['reasoning','outputs']`).
 * Returns undefined when no field in the subtree carries the marker.
 */
function findStructuredOutputPath(
  schema: Schema,
  visited: WeakSet<Schema> = new WeakSet()
): readonly string[] | undefined {
  if (alreadyVisited(visited, schema)) return undefined;
  for (const [fieldName, rawFt] of Object.entries(schema)) {
    const ft = resolveFieldType(rawFt);
    if (ft.__metadata?.structuredOutputField === true) return [fieldName];
    if (ft.schema) {
      const nested = findStructuredOutputPath(ft.schema, visited);
      if (nested) return [fieldName, ...nested];
    }
  }
  return undefined;
}

/**
 * Resolve a namespace to all equivalent schema keys (including aliases).
 * Resolves transitively: if topic→subagent and start_agent→subagent,
 * resolveNamespaceKeys('topic') -> ['topic', 'subagent', 'start_agent']
 */
export function resolveNamespaceKeys(
  namespace: string,
  ctx: SchemaContext
): string[] {
  const { aliases, extraNamespaceKeys } = ctx.info;

  // Find the canonical (root) key by following the alias chain
  let root = namespace;
  while (aliases[root]) {
    root = aliases[root];
  }

  // Collect all keys that share the same canonical root
  const keys = new Set<string>([namespace, root]);
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (canonical === root) {
      keys.add(alias);
    }
  }

  // Include extra keys configured for this namespace
  if (extraNamespaceKeys?.[namespace]) {
    for (const extra of extraNamespaceKeys[namespace]) {
      keys.add(extra);
    }
  }

  return [...keys];
}

/** Navigation info for a scope level in the AST. */
export interface ScopeNavInfo {
  /** Root-level schema keys for this scope (e.g., ['topic'] for 'topic' scope). */
  rootKeys: string[];
  /** Parent scope names for a scope hosted under multiple node kinds. */
  parentScopes?: string[];
}

/** Maps namespace field names to the set of scope levels that host them. */
export function getScopedNamespaces(
  ctx: SchemaContext
): ReadonlyMap<string, ReadonlySet<string>> {
  return ctx.scopedNamespaces;
}

/**
 * Given the set of scope levels that host a namespace (e.g.,
 * `{topic, subagent}` for `@actions` in AgentForce), return whichever
 * one is currently active in `scope`. Returns undefined when none of
 * the hosting scopes are active. When multiple are active, the first
 * one encountered in iteration order wins.
 */
export function activeScopeForNamespace(
  scopesRequired: ReadonlySet<string> | undefined,
  scope: ScopeContext | undefined
): string | undefined {
  if (!scopesRequired || !scope) return undefined;
  for (const s of scopesRequired) {
    if (scope[s]) return s;
  }
  return undefined;
}

/** Maps scope level names to their navigation info. */
export function getScopeNavigation(
  ctx: SchemaContext
): ReadonlyMap<string, ScopeNavInfo> {
  return ctx.scopeNavigation;
}

/** Namespace metadata for bare-@ completions. */
export function getNamespaceMetadata(
  ctx: SchemaContext
): ReadonlyMap<string, NamespaceMeta> {
  return ctx.namespaceMetadata;
}

/**
 * Set of root-level schema keys (namespace names).
 * Used by undefined-reference validation to check if a namespace
 * is statically resolvable even when no entries exist in the document.
 */
export function getSchemaNamespaces(ctx: SchemaContext): ReadonlySet<string> {
  return ctx.schemaNamespaces;
}

/** Global scopes: namespace -> member -> typed {@link GlobalScopeMember}. */
export function getGlobalScopes(
  ctx: SchemaContext
): ReadonlyMap<string, ReadonlyMap<string, GlobalScopeMember>> {
  return ctx.globalScopes;
}

/**
 * Resolve a global-scope member path (e.g. `['last_reply', 'interrupted']`
 * under namespace `system_variables`) to the declared primitive type of the
 * leaf member, walking `subMembers` for arbitrary nesting depth. Returns
 * undefined when the namespace/path does not resolve or the leaf carries no
 * declared type.
 */
export function resolveGlobalMemberType(
  ctx: SchemaContext,
  namespace: string,
  path: readonly string[]
): GlobalScopeMember['type'] | undefined {
  if (path.length === 0) return undefined;
  let members = ctx.globalScopes.get(namespace);
  let member: GlobalScopeMember | undefined;
  for (const segment of path) {
    if (!members) return undefined;
    member = members.get(segment);
    if (!member) return undefined;
    members = member.subMembers;
  }
  return member?.type;
}

function isTypedMapField(ft: FieldType): boolean {
  return ft.__fieldKind === 'TypedMap';
}

function isCollectionField(
  ft: FieldType
): ft is FieldType & { __isCollection: true } {
  return ft.__isCollection === true;
}

/**
 * Returns true if `schema` was already visited; otherwise records it and
 * returns false. Used by recursive walkers to short-circuit on self-
 * referential schemas (e.g., agentfabric's output property block, which
 * references itself via `items` and `properties`).
 */
function alreadyVisited(visited: WeakSet<Schema>, schema: Schema): boolean {
  if (visited.has(schema)) return true;
  visited.add(schema);
  return false;
}

function buildScopedNamespaces(
  schemaInfo: SchemaInfo
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();

  for (const [, rawFt] of Object.entries(schemaInfo.schema)) {
    const fieldType = resolveFieldType(rawFt);
    const scopeAlias = fieldType.scopeAlias;
    const schema = fieldType.schema;
    if (
      (fieldType.isNamed || isCollectionField(fieldType)) &&
      scopeAlias &&
      schema
    ) {
      // Fresh visited set per top-level entry: cycles are intra-subtree,
      // so peer entries that share a sub-schema must each walk it.
      collectScopedFields(schema, scopeAlias, result);
    }
  }

  return result;
}

function buildIsolatedNamespaces(
  schemaInfo: SchemaInfo
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const visited = new WeakSet<Schema>();
  const walk = (schema: Schema): void => {
    if (alreadyVisited(visited, schema)) return;
    for (const rawFt of Object.values(schema)) {
      const fieldType = resolveFieldType(rawFt);
      if (fieldType.scopeAlias && fieldType.isolatedNamespaces) {
        const namespaces = result.get(fieldType.scopeAlias) ?? new Set();
        for (const ns of fieldType.isolatedNamespaces) namespaces.add(ns);
        result.set(fieldType.scopeAlias, namespaces);
      }
      if (fieldType.schema) walk(fieldType.schema);
    }
  };
  walk(schemaInfo.schema);
  return result;
}

/**
 * True when references to `namespace` inside the `scope` level resolve only
 * against that scope, with no fallback to root-level definitions.
 */
export function isIsolatedNamespace(
  ctx: SchemaContext,
  scope: string | undefined,
  namespace: string
): boolean {
  if (!scope) return false;
  return ctx.isolatedNamespaces.get(scope)?.has(namespace) ?? false;
}

/** Add `scope` to the set of hosting scopes for `fieldName`. */
function addScopedField(
  result: Map<string, Set<string>>,
  fieldName: string,
  scope: string
): void {
  let scopes = result.get(fieldName);
  if (!scopes) {
    scopes = new Set<string>();
    result.set(fieldName, scopes);
  }
  scopes.add(scope);
}

/**
 * Walk a block's schema registering child fields that require scope.
 * A field is scoped when it's a NamedBlock or TypedMap inside a scoped parent.
 */
function collectScopedFields(
  schema: Schema,
  parentScope: string,
  result: Map<string, Set<string>>,
  visited: WeakSet<Schema> = new WeakSet()
): void {
  if (alreadyVisited(visited, schema)) return;
  for (const [fieldName, rawFt] of Object.entries(schema)) {
    const fieldType = resolveFieldType(rawFt);
    if (fieldType.isNamed) {
      addScopedField(result, fieldName, parentScope);
      if (fieldType.scopeAlias && fieldType.schema) {
        collectScopedFields(
          fieldType.schema,
          fieldType.scopeAlias,
          result,
          visited
        );
      }
    } else if (isCollectionField(fieldType)) {
      // CollectionBlock — treat like a NamedBlock for scope purposes
      addScopedField(result, fieldName, parentScope);
      if (fieldType.scopeAlias && fieldType.schema) {
        collectScopedFields(
          fieldType.schema,
          fieldType.scopeAlias,
          result,
          visited
        );
      }
    } else if (isTypedMapField(fieldType)) {
      addScopedField(result, fieldName, parentScope);
    } else if (fieldType.schema && !fieldType.isNamed) {
      // Non-scoped Block (e.g., ReasoningBlock) -- recurse through it
      collectScopedFields(fieldType.schema, parentScope, result, visited);
    }
  }
}

/** Collect field names marked `referenceable` anywhere in the schema tree. */
function collectReferenceableFields(
  schema: Record<string, FieldType>
): ReadonlySet<string> {
  const result = new Set<string>();
  walkForReferenceable(schema, result);
  return result;
}

function walkForReferenceable(
  schema: Record<string, FieldType>,
  result: Set<string>,
  visited: WeakSet<Schema> = new WeakSet()
): void {
  if (alreadyVisited(visited, schema)) return;
  for (const [fieldName, fieldType] of Object.entries(schema)) {
    if (fieldType.__metadata?.crossBlockReferenceable) {
      result.add(fieldName);
    }
    if (fieldType.schema) {
      walkForReferenceable(
        fieldType.schema as Record<string, FieldType>,
        result,
        visited
      );
    }
  }
}

interface CapabilityNamespaces {
  invocationTarget: Set<string>;
  transitionTarget: Set<string>;
}

function buildCapabilityNamespaces(
  schemaInfo: SchemaInfo
): CapabilityNamespaces {
  const result: CapabilityNamespaces = {
    invocationTarget: new Set(),
    transitionTarget: new Set(),
  };

  for (const [key, rawFt] of Object.entries(schemaInfo.schema)) {
    const fieldType = resolveFieldType(rawFt);
    collectCapabilities(key, fieldType, result);
    if (fieldType.schema) {
      // Fresh visited set per top-level entry: cycles are intra-subtree.
      walkForCapabilities(fieldType.schema, result);
    }
  }

  return result;
}

function collectCapabilities(
  name: string,
  fieldType: FieldType,
  result: CapabilityNamespaces
): void {
  if (!fieldType.capabilities) return;
  for (const cap of fieldType.capabilities) {
    if (cap === 'invocationTarget') result.invocationTarget.add(name);
    else if (cap === 'transitionTarget') result.transitionTarget.add(name);
  }
}

function walkForCapabilities(
  schema: Schema,
  result: CapabilityNamespaces,
  visited: WeakSet<Schema> = new WeakSet()
): void {
  if (alreadyVisited(visited, schema)) return;
  for (const [fieldName, rawFt] of Object.entries(schema)) {
    const fieldType = resolveFieldType(rawFt);
    collectCapabilities(fieldName, fieldType, result);
    if (fieldType.schema) {
      walkForCapabilities(fieldType.schema, result, visited);
    }
  }
}

function buildScopeNavigation(
  schemaInfo: SchemaInfo
): Map<string, ScopeNavInfo> {
  const registry = new Map<string, ScopeNavInfo>();

  for (const [key, rawFt] of Object.entries(schemaInfo.schema)) {
    const fieldType = resolveFieldType(rawFt);
    if (
      !(fieldType.isNamed || isCollectionField(fieldType)) ||
      !fieldType.scopeAlias
    )
      continue;

    const existing = registry.get(fieldType.scopeAlias);
    if (existing) {
      if (!existing.rootKeys.includes(key)) existing.rootKeys.push(key);
    } else {
      registry.set(fieldType.scopeAlias, { rootKeys: [key] });
    }

    if (fieldType.schema) {
      // Fresh visited set per top-level entry: cycles are intra-subtree.
      walkSchemaForNavigation(fieldType.schema, fieldType.scopeAlias, registry);
    }
  }

  return registry;
}

/** Discover nested scope levels, recursing through non-scoped intermediate blocks. */
function walkSchemaForNavigation(
  schema: Schema,
  parentScope: string,
  registry: Map<string, ScopeNavInfo>,
  visited: WeakSet<Schema> = new WeakSet()
): void {
  if (alreadyVisited(visited, schema)) return;
  for (const [, rawFt] of Object.entries(schema)) {
    const fieldType = resolveFieldType(rawFt);
    if (
      (fieldType.isNamed || isCollectionField(fieldType)) &&
      fieldType.scopeAlias
    ) {
      // A scope alias may be hosted both at the document root (recorded with
      // `rootKeys` by `buildScopeNavigation`) AND nested under a parent scope
      // (e.g. `actions` at the agent level and inside each `subagent`). When
      // an entry already exists from the root pass we must still record the
      // parent scope so nested navigation works — otherwise `findScopeBlock`
      // only ever looks at the root definitions.
      const existing = registry.get(fieldType.scopeAlias);
      if (!existing) {
        registry.set(fieldType.scopeAlias, {
          rootKeys: [],
          parentScopes: [parentScope],
        });
      } else {
        existing.parentScopes ??= [];
        if (!existing.parentScopes.includes(parentScope)) {
          existing.parentScopes.push(parentScope);
        }
      }
      if (fieldType.schema) {
        walkSchemaForNavigation(
          fieldType.schema,
          fieldType.scopeAlias,
          registry,
          visited
        );
      }
    } else if (fieldType.schema && !fieldType.isNamed) {
      walkSchemaForNavigation(fieldType.schema, parentScope, registry, visited);
    }
  }
}

function buildNamespaceMetadata(
  schemaInfo: SchemaInfo,
  scopedNamespaces: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, NamespaceMeta> {
  const { schema, aliases } = schemaInfo;
  const result = new Map<string, NamespaceMeta>();

  for (const key of Object.keys(schema)) {
    if (aliases[key]) continue;
    result.set(key, { kind: SymbolKind.Namespace });
  }

  for (const [ns, scopesRequired] of scopedNamespaces) {
    result.set(ns, {
      kind: SymbolKind.Namespace,
      scopesRequired,
    });
  }

  return result;
}

/**
 * Update a ScopeContext based on an AST node's __scope.
 * Returns a new context if the node introduces a scope, otherwise the existing one.
 */
export function updateScopeContext(
  obj: AstNodeLike,
  ctx: ScopeContext
): ScopeContext {
  if (obj.__scope && typeof obj.__name === 'string') {
    return { ...ctx, [obj.__scope]: obj.__name };
  }
  return ctx;
}

/**
 * Find a named block by navigating the scope chain from root.
 *
 * For root scopes (e.g., 'topic'):
 *   findScopeBlock(ast, 'topic', { topic: 'main' }, ctx) -> TopicBlock 'main'
 *
 * For nested scopes (e.g., 'action'):
 *   findScopeBlock(ast, 'action', { topic: 'main', action: 'fetch' }, ctx) -> ActionBlock 'fetch'
 */
export function findScopeBlock(
  ast: AstRoot,
  targetScope: string,
  scope: ScopeContext,
  ctx: SchemaContext
): AstNodeLike | null {
  const info = getScopeNavigation(ctx).get(targetScope);
  if (!info) return null;

  const targetName = scope[targetScope];
  if (!targetName) return null;

  // A scope may be hosted both nested (under a parent scope) and at the
  // document root — e.g. `actions` inside a `subagent` and at the agent
  // level. Prefer nested navigation when the parent scope is active in the
  // current context, then fall back to root-level definitions.
  for (const parentScope of info.parentScopes ?? []) {
    if (!scope[parentScope]) continue;
    const parentBlock = findScopeBlock(ast, parentScope, scope, ctx);
    if (parentBlock) {
      const nested = findNamedBlockInDescendants(parentBlock, targetName);
      if (nested) return nested;
    }
  }

  for (const rootKey of info.rootKeys) {
    for (const key of resolveNamespaceKeys(rootKey, ctx)) {
      const map = ast[key];
      if (isNamedMap(map)) {
        const block = map.get(targetName);
        if (isAstNodeLike(block)) return block;
      }
    }
  }

  return null;
}

/**
 * Search a block's children for a named block with the given name.
 *
 * Direct Map children take priority over nested matches in non-scoped
 * intermediate blocks (e.g., ReasoningBlock). This ensures
 * topic.actions (with outputs) is found before topic.reasoning.actions.
 */
function findNamedBlockInDescendants(
  container: AstNodeLike,
  name: string
): AstNodeLike | null {
  let deferred: AstNodeLike[] | undefined;

  for (const [key, val] of Object.entries(container)) {
    if (key.startsWith('__') || !val || typeof val !== 'object') continue;

    if (isNamedMap(val)) {
      const entry = val.get(name);
      if (isAstNodeLike(entry)) return entry;
    } else if (isAstNodeLike(val)) {
      if (val.__kind && !val.__scope) {
        (deferred ??= []).push(val);
      }
    }
  }

  if (deferred) {
    for (const child of deferred) {
      const found = findNamedBlockInDescendants(child, name);
      if (found) return found;
    }
  }

  return null;
}

/**
 * Collect all Maps matching a namespace within a scope block,
 * including through intermediate non-scoped blocks.
 *
 * Outer (direct) maps come first so that definitions at the scope level
 * take precedence over nested bindings (e.g., topic.actions before
 * topic.reasoning.actions). Pass `directOnly` to skip the nested bindings.
 */
export function collectNamespaceMaps(
  container: AstNodeLike,
  namespace: string,
  result: NamedMap<unknown>[] = [],
  directOnly = false
): NamedMap<unknown>[] {
  // Outer first: direct child map (definitions)
  const direct = container[namespace];
  if (isNamedMap(direct)) result.push(direct);
  if (directOnly) return result;

  // Inner last: search intermediate non-scoped blocks (bindings)
  for (const [key, val] of Object.entries(container)) {
    if (key.startsWith('__') || !val || typeof val !== 'object') continue;
    if (isNamedMap(val)) continue;

    if (isAstNodeLike(val) && val.__kind && !val.__scope) {
      collectNamespaceMaps(val, namespace, result);
    }
  }

  return result;
}

/**
 * Look up a NamedMap entry by name at the document root, honouring schema
 * aliases (e.g., `start_agent` ≡ `subagent`). Returns the first match or
 * `null`.
 */
export function resolveEntryAtRoot(
  ast: AstRoot,
  namespace: string,
  name: string,
  ctx: SchemaContext
): AstNodeLike | null {
  for (const key of resolveNamespaceKeys(namespace, ctx)) {
    const container = astField(ast, key);
    if (isNamedMap(container)) {
      const entry = container.get(name);
      if (isAstNodeLike(entry)) return entry;
    }
  }
  return null;
}

/**
 * Look up a NamedMap entry by name within the scope chain. Returns `null`
 * when the namespace doesn't require a scope, when the required scope is
 * not active in `scope`, or when no entry is found. Outer (direct) maps
 * win over nested bindings reachable through non-scoped intermediates.
 *
 * Alias-aware: iterates `resolveNamespaceKeys(namespace, ctx)` for both
 * the scope-requirement lookup and the namespace-map lookup, so aliased
 * namespaces resolve correctly (symmetric with `resolveEntryAtRoot`).
 */
export function resolveEntryInScope(
  ast: AstRoot,
  namespace: string,
  name: string,
  ctx: SchemaContext,
  scope: ScopeContext | undefined,
  directOnly = false
): AstNodeLike | null {
  if (!scope) return null;

  const scopedNamespaces = getScopedNamespaces(ctx);
  const namespaceKeys = resolveNamespaceKeys(namespace, ctx);

  for (const key of namespaceKeys) {
    const scopesRequired = scopedNamespaces.get(key);
    const activeScope = activeScopeForNamespace(scopesRequired, scope);
    if (!activeScope) continue;

    const scopeBlock = findScopeBlock(ast, activeScope, scope, ctx);
    if (!scopeBlock) continue;

    for (const map of collectNamespaceMaps(scopeBlock, key, [], directOnly)) {
      const entry = map.get(name);
      if (isAstNodeLike(entry)) return entry;
    }
  }
  return null;
}
