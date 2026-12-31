/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  Schema,
  FieldType,
  SyntaxNode,
  ParseResult,
  Parsed,
  InferFields,
  Comment,
  CommentAttachment,
  CommentTarget,
  CstMeta,
  Range,
  CollectionFieldType,
} from './types.js';
import {
  withCst,
  toRange,
  getKeyText,
  isKeyNode,
  getValueNodes,
  parseResult,
  isSingularFieldType,
  isNamedCollectionFieldType,
  parseCommentNode as sharedParseCommentNode,
  resolveWildcardPrefix,
} from './types.js';
import {
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticCollector,
  createDiagnostic,
  createParserDiagnostic,
  DeprecatedFieldDiagnostic,
  GatedFeatureDiagnostic,
  PreReleaseFeatureDiagnostic,
} from './diagnostics.js';
import { isGateOpen } from './gates.js';
import type { Gates, GateRequirement } from './gates.js';
import type { Expression } from './expressions.js';
import {
  BooleanLiteral,
  NoneLiteral,
  Identifier,
  Ellipsis,
  ErrorValue,
  StringLiteral,
  TemplateExpression,
  TemplateText,
  expressionParsers,
} from './expressions.js';
import type { Statement } from './statements.js';
import { statementParsers, UnknownStatement } from './statements.js';
import { NamedMap } from './named-map.js';
import type { BlockCore } from './named-map.js';
import {
  VariableDeclarationNode,
  ParameterDeclarationNode,
} from './typed-declarations.js';
import {
  FieldChild,
  UntypedBlock,
  defineFieldAccessors,
  untypedFieldType,
  ErrorBlock,
  StatementChild,
  attachElementText,
} from './children.js';
import type { BlockChild } from './children.js';
import {
  CommentAttacher,
  attach,
  parseInlineComments,
  parseElementComments,
  splitContainerComments,
  attachToFirstTypedMapEntry,
  attachToFirstProcedureStatement,
  attachToLastProcedureStatement,
} from './comment-attacher.js';
import { errorBlockFromNode } from './error-recovery.js';
import { findSuggestion, formatSuggestionHint } from '../lint/lint-utils.js';
import type { DiscriminantConfig } from './discriminant.js';
import { prescanDiscriminantValue } from './discriminant.js';
import {
  collectAllCstDiagnostics,
  missingNodeRange,
  strayStatementDiagnostic,
} from './cst-diagnostics.js';

export type { DiscriminantConfig };

/**
 * Scan forward from `startIndex` in `elements` and collect contiguous siblings
 * whose column is strictly greater than `parentColumn`.
 *
 * This implements "orphan adoption": parser's error recovery can break
 * nesting and leave child mapping_elements as siblings of their logical parent.
 * We detect this via source indentation and re-parent them.
 *
 * NOTE: This relies on parser's current ERROR recovery behavior (tested
 * against parser 0.24.x) where ERROR nodes preserve child structure.
 * If parser changes how it flattens ERROR children this may need updating.
 *
 * @returns The adopted siblings and the new element index (pointing at the last
 *          adopted element), or `undefined` if nothing was adopted.
 */
function collectAdoptedSiblings(
  elements: SyntaxNode[],
  startIndex: number,
  parentColumn: number
): { adopted: SyntaxNode[]; newIndex: number } | undefined {
  let lookahead = startIndex + 1;
  while (lookahead < elements.length) {
    const next = elements[lookahead];
    if (next.startCol <= parentColumn) break;
    lookahead++;
  }
  if (lookahead > startIndex + 1) {
    return {
      adopted: elements.slice(startIndex + 1, lookahead),
      newIndex: lookahead - 1,
    };
  }
  return undefined;
}

/**
 * The text a parsed scalar value stands for — a string literal, a bare
 * identifier, or a `|` template without interpolations — for matching against
 * gated values. Undefined for any other value (lists, blocks, expressions).
 */
function scalarValueText(value: unknown): string | undefined {
  if (value instanceof StringLiteral) return value.value;
  if (value instanceof Identifier) return value.name;
  if (
    value instanceof TemplateExpression &&
    value.parts.every(part => part instanceof TemplateText)
  ) {
    return value.content.trim();
  }
  return undefined;
}

/** Checks whether a field is a real Block factory; a TypeDescriptor is Block-kind but isn't one. */
function isBlockFactory(fieldType: FieldType): boolean {
  return (
    fieldType.__fieldKind === 'Block' &&
    typeof (fieldType as { fromParsedFields?: unknown }).fromParsedFields ===
      'function'
  );
}

/** Extract the key's source range from a mapping_element CST node. */
function getElementKeyRange(element: SyntaxNode): Range | undefined {
  const keyNode = element.childForFieldName('key');
  const keyChild = keyNode?.namedChildren.find(isKeyNode);
  if (keyChild) return toRange(keyChild);
  if (keyNode) return toRange(keyNode);
  return undefined;
}

export class Dialect {
  /**
   * Resolved feature gates for this parse, injected by the consumer; the
   * dialect only reads them to allow/deny gated fields, blocks, and values.
   * Undefined means no gate context — gated features are then treated as
   * closed (fail-closed).
   */
  readonly gates?: Gates;

  constructor(options?: { gates?: Gates }) {
    this.gates = options?.gates;
  }

  /** An error if the feature's gate is closed, otherwise a pre-release notice. */
  private gateDiagnostic(
    range: Range,
    feature: string,
    gate: GateRequirement
  ): Diagnostic {
    return isGateOpen(this.gates, gate.id)
      ? new PreReleaseFeatureDiagnostic(range, feature, gate.stage)
      : new GatedFeatureDiagnostic(range, feature, gate);
  }

  /** Parse source from parser CST using the given schema. */
  parse<T extends Schema>(
    node: SyntaxNode,
    schema: T
  ): ParseResult<InferFields<T>>;
  parse(
    node: SyntaxNode,
    schema: Record<string, FieldType>
  ): ParseResult<Record<string, unknown>> {
    const docComments: Comment[] = [];
    let mappingNode: SyntaxNode | null = null;

    for (const child of node.namedChildren) {
      if (child.type === 'comment') {
        const attachment: CommentAttachment = mappingNode
          ? 'trailing'
          : 'leading';
        docComments.push(this.parseComment(child, attachment));
      } else if (child.type === 'mapping') {
        mappingNode = child;
      } else if (child.namedChildren.some(c => c.type === 'mapping_element')) {
        mappingNode = child;
      }
    }

    if (
      !mappingNode &&
      node.namedChildren.some(c => c.type === 'mapping_element')
    ) {
      mappingNode = node;
    }

    // Collect root-level siblings outside the mapping node (e.g., ERROR
    // nodes wrapping invalid content). Feed them into parseMappingElements
    // so ERROR recovery can extract valid blocks and diagnose the rest.
    const effectiveNode = mappingNode ?? node;
    let elements = effectiveNode.namedChildren;
    if (mappingNode && mappingNode !== node) {
      const extra: SyntaxNode[] = [];
      for (const child of node.namedChildren) {
        if (child === mappingNode || child.type === 'comment') continue;
        extra.push(child);
      }
      if (extra.length > 0) {
        elements = [...elements, ...extra];
      }
    }

    // Statements don't belong at the root: preserve them, which keeps and warns.
    const result = this.parseMappingElements(elements, schema, effectiveNode, {
      preserveOrphanedStatements: true,
    });

    // When the document is degenerate:
    // 1. Root is ERROR (e.g., "->", "run") — no source_file wrapper
    // 2. Root has no schema matches and only ErrorBlocks (e.g., "!@#$%^&")
    // Replace fragmented ErrorBlocks with a single one from the root text.
    const resultChildren = result.value.__children as BlockChild[] | undefined;
    const childArr = Array.isArray(resultChildren) ? resultChildren : [];
    const hasSchemaContent = Object.keys(schema).some(
      k => result.value[k] !== undefined
    );
    const allErrorBlocks =
      childArr.length > 0 && childArr.every(c => c instanceof ErrorBlock);
    if (
      !hasSchemaContent &&
      (node.isError || childArr.length === 0 || allErrorBlocks)
    ) {
      // Don't create ErrorBlock when root only has comments — the comments
      // are already attached via docComments and would be emitted twice.
      const hasNonCommentContent = node.namedChildren.some(
        c => c.type !== 'comment'
      );
      if (hasNonCommentContent) {
        const text = node.text?.trim();
        if (text) {
          (result.value as Record<string, unknown>).__children = [
            new ErrorBlock(node.text, node.startCol),
          ];
        }
      }
    }

    // Single post-order pass: collect all ERROR/MISSING diagnostics from the
    // entire CST tree. Push to both value.__diagnostics (for collectDiagnostics
    // AST walk) and result.diagnostics (for direct callers like parseWithDiagnostics).
    const cstDiagnostics = collectAllCstDiagnostics(node);
    if (cstDiagnostics.length > 0) {
      result.value.__diagnostics.push(...cstDiagnostics);
      result.diagnostics.push(...cstDiagnostics);
    }

    if (docComments.length > 0) {
      // Skip attaching doc comments when all children are ErrorBlocks —
      // the ErrorBlock rawText already contains the comment lines and
      // attaching them separately would cause duplication on emission.
      const finalChildren = (result.value as Record<string, unknown>)
        .__children as BlockChild[] | undefined;
      const finalAllErrors =
        Array.isArray(finalChildren) &&
        finalChildren.length > 0 &&
        finalChildren.every(c => c instanceof ErrorBlock);
      if (!finalAllErrors) {
        attach(result.value, docComments);
      }
    }

    return result;
  }

  parseComment(
    node: SyntaxNode,
    attachment: CommentAttachment = 'leading'
  ): Comment {
    return sharedParseCommentNode(node, attachment);
  }

  /** Build the schema path by walking up the CST to the document root. */
  private buildContextPath(node: SyntaxNode): string[] {
    const path: string[] = [];
    let current: SyntaxNode | null = node;

    while (current && current.type !== 'document') {
      if (current.type === 'mapping_element') {
        const keyNode = current.childForFieldName('key');
        const keyChildren = keyNode?.namedChildren.filter(isKeyNode);
        const ids = keyChildren?.map(n => getKeyText(n)) ?? [];
        if (ids.length > 0) {
          path.unshift(...ids);
        }
      }

      current = current.parent;
    }

    return path;
  }

  /**
   * Build a human-readable location string for diagnostics in statement context.
   * e.g. `" in topic 'test' before_reasoning"` from path [topic, test, before_reasoning].
   */
  private formatStatementContext(node: SyntaxNode): string {
    const ctx = this.buildContextPath(node.parent ?? node);
    if (ctx.length === 0) return '';
    // ctx is e.g. ["topic", "test", "before_reasoning"]
    // Format: " in topic 'test' before_reasoning"
    if (ctx.length >= 3) {
      const fieldName = ctx[ctx.length - 1];
      const blockKind = ctx[0];
      const blockName = ctx.slice(1, ctx.length - 1).join(' ');
      return ` in ${blockKind} '${blockName}' ${fieldName}`;
    }
    if (ctx.length === 2) {
      return ` in ${ctx[0]} '${ctx[1]}'`;
    }
    return ` in ${ctx[0]}`;
  }

  /**
   * Parse a mapping block using the given schema.
   * Infers cardinality from key structure (1 id = singular, 2 ids = map).
   */
  parseMapping<T extends Schema>(
    node: SyntaxNode,
    schema: T,
    extraElements?: SyntaxNode[],
    options?: {
      /** Keep stray statements in place as ErrorBlocks and warn on them. */
      preserveOrphanedStatements?: boolean;
      discriminant?: DiscriminantConfig;
    }
  ): ParseResult<InferFields<T>> {
    const elements = extraElements
      ? [...node.namedChildren, ...extraElements]
      : node.namedChildren;
    return this.parseMappingElements(elements, schema, node, {
      discriminant: options?.discriminant,
      // Callers that also use parseStatementNodes (parseBlockContent) pass
      // preserveOrphanedStatements: false to avoid duplication.
      preserveOrphanedStatements: options?.preserveOrphanedStatements !== false,
    });
  }

  /**
   * Core parsing engine used by parseMapping() and Sequence.
   * Accepts an explicit list of elements so callers can merge elements
   * from different CST locations.
   */
  parseMappingElements<T extends Schema>(
    elements: SyntaxNode[],
    schema: T,
    cstNode: SyntaxNode,
    options?: {
      discriminant?: DiscriminantConfig;
      /** Keep stray statements in place as ErrorBlocks and warn on them. */
      preserveOrphanedStatements?: boolean;
    }
  ): ParseResult<InferFields<T>> {
    const discriminant = options?.discriminant;
    // -- Discriminant pre-scan: resolve variant schema before main loop --
    let effectiveSchema: T = schema;
    const discriminantDiags: Diagnostic[] = [];
    if (discriminant) {
      const scan = prescanDiscriminantValue(elements, discriminant.field);
      if (scan) {
        const variantSchema = discriminant.variants[scan.value];
        if (variantSchema) {
          effectiveSchema = variantSchema as unknown as T;
        } else {
          const matched = discriminant.variantMatchers?.find(m =>
            m.test(scan.value)
          );
          if (matched) {
            effectiveSchema = matched.schema as unknown as T;
          } else {
            discriminantDiags.push(
              createDiagnostic(
                scan.cstNode,
                `Unknown variant '${scan.value}' for discriminant '${discriminant.field}'. Valid values: ${discriminant.validValues.join(', ')}`,
                DiagnosticSeverity.Error,
                'unknown-variant'
              )
            );
          }
        }
      }
      // If discriminant field not found, use base schema;
      // missing-field lint will catch it separately.
    }
    // Replace schema reference for the rest of parsing
    schema = effectiveSchema;

    const fields: Record<string, unknown> = {};
    interface CollectionEntry {
      set(key: string, value: BlockCore): unknown;
      __cst?: CstMeta;
      __diagnostics: Diagnostic[];
    }
    const collections: Record<string, CollectionEntry> = {};
    const dc = new DiagnosticCollector();
    // Merge any diagnostics from discriminant resolution
    for (const d of discriminantDiags) dc.add(d);
    const children: BlockChild[] = [];
    const anonymousCounts: Record<string, number> = {};
    const attacher = new CommentAttacher();

    interface EntryInfo {
      entryBlock: CollectionFieldType['entryBlock'];
      parentFieldType: FieldType;
      createContainer: () => CollectionEntry;
    }
    function resolveEntryInfo(
      ft: FieldType | undefined,
      _tid: string
    ): EntryInfo | undefined {
      if (!ft) return undefined;
      // Only NamedCollectionBlock supports sibling-keyed entries
      // (e.g., `subagent Foo:`, `subagent Bar:`).
      // Plain CollectionBlock uses nested children under a single key
      // (e.g., `tool_definitions:` with `Foo:`, `Bar:` inside).
      if (isNamedCollectionFieldType(ft)) {
        return {
          entryBlock: ft.entryBlock,
          parentFieldType: ft,
          createContainer: () =>
            new (ft as unknown as new () => CollectionEntry)(),
        };
      }
      return undefined;
    }

    // Inside ERROR nodes, schema context is from the parent level and won't
    // match nested fields -- suppress unknown-block warnings
    const insideError = cstNode.type === 'ERROR';

    // Error recovery can leave a Block's body as later siblings, which the Block adopts or drops: skip those.
    const consumedByField = new Set<SyntaxNode>();

    for (let elementIndex = 0; elementIndex < elements.length; elementIndex++) {
      const element = elements[elementIndex];
      if (consumedByField.has(element)) continue;
      if (element.type === 'comment') {
        attacher.pushLeadingNode(element);
        continue;
      }

      if (element.isMissing) {
        // Diagnostic is collected by the post-walk CST pass
        continue;
      }

      if (element.type === 'ERROR') {
        // ERROR nodes are wrappers -- parse their children recursively
        const errorResult = this.parseMapping(element, schema);

        for (const key of Object.keys(schema)) {
          if (key in errorResult.value) fields[key] = errorResult.value[key];
        }

        // Recover __children from ERROR node parse
        const errorRecord: Record<string, unknown> = errorResult.value;
        const errorChildren = Array.isArray(errorRecord.__children)
          ? (errorRecord.__children as BlockChild[])
          : [];

        // Check whether the recursive parse recovered any schema-matched fields
        const recoveredSchemaFields = Object.keys(schema).some(
          k => k in errorResult.value && errorResult.value[k] !== undefined
        );

        if (errorChildren.length > 0 && recoveredSchemaFields) {
          // Some schema content was recovered — keep the recursively-parsed children
          children.push(...errorChildren);
        } else {
          // No schema content recovered — the fragmented ErrorBlocks from recursive
          // parsing lose anonymous tokens (e.g. "!!!" punctuation). Replace them with
          // a single ErrorBlock from the full ERROR node text for round-trip fidelity.
          const errBlock = errorBlockFromNode(element);
          if (errBlock) children.push(errBlock);
        }

        // Produce "Unrecognized syntax" diagnostic for ERROR nodes that
        // didn't recover any schema-matched content (only ErrorBlocks).
        if (!insideError) {
          const recoveredSchemaContent = Object.keys(schema).some(
            k => k in errorResult.value && errorResult.value[k] !== undefined
          );
          if (!recoveredSchemaContent) {
            const text = element.text?.trim();
            if (text) {
              dc.add(
                createParserDiagnostic(
                  element,
                  `Unrecognized syntax: ${text.length > 40 ? text.slice(0, 40) + '…' : text}`,
                  'syntax-error'
                )
              );
            }
          }
        }

        // Merge semantic diagnostics (unknown fields, etc.) from recursive parse.
        // Parser diagnostics (ERROR/MISSING) are collected by the post-walk CST pass.
        dc.merge(errorResult);

        continue;
      }

      if (element.type !== 'mapping_element') {
        if (
          options?.preserveOrphanedStatements &&
          element.type in statementParsers
        ) {
          // Orphaned statement nodes (run_statement, if_statement, etc.)
          // that parser error recovery pushed out of their procedure context
          // into this mapping: keep in place, warn unless an ERROR already reports it.
          const errBlock = errorBlockFromNode(element);
          if (errBlock) {
            // Pending comments were written above the statement: push them first.
            if (attacher.hasPending) attacher.drainAsErrorBlocks(children);
            children.push(errBlock);
            if (!insideError) dc.add(strayStatementDiagnostic(element));
          }
          continue;
        }
        // Skip known statement types, comments, and structural nodes that
        // are part of mapping_element internals (key, colinear_value, etc.)
        if (
          element.type in statementParsers ||
          element.type === 'comment' ||
          element.type === 'key' ||
          element.type === 'expression_with_to' ||
          element.type === 'expression' ||
          element.type === 'variable_declaration' ||
          element.type === 'procedure'
        ) {
          continue;
        }
        // Preserve unrecognized node types (e.g., standalone expressions,
        // templates without context) as ErrorBlocks for round-trip fidelity.
        const errBlock = errorBlockFromNode(element);
        if (errBlock) children.push(errBlock);
        continue;
      }

      // Parser diagnostics (ERROR/MISSING) within mapping_elements are
      // collected by the post-walk CST pass in parse().

      const dedentedCommentsForNextField: Comment[] = [];

      const [typeId, nameId] = this.getKeyIds(element);
      // Own properties only: an authored key such as `constructor` or
      // `toString` must not resolve to an inherited Object.prototype member.
      const rawFieldType = Object.hasOwn(schema, typeId)
        ? schema[typeId]
        : undefined;
      let fieldType: FieldType | undefined = Array.isArray(rawFieldType)
        ? rawFieldType[0]
        : rawFieldType;

      // Wildcard prefix fallback — accept fields matching a registered prefix
      let isTypedEntryWildcard = false;
      if (!fieldType) {
        const wp = resolveWildcardPrefix(schema, typeId);
        if (wp) {
          fieldType = wp.fieldType;
          isTypedEntryWildcard = wp.typedEntry === true;
        }
      }

      const inlineComments = parseInlineComments(element);
      const elementComments = parseElementComments(element);

      if (!fieldType) {
        if (!insideError) {
          const keyNode = element.childForFieldName('key');
          const keyChildren = keyNode?.namedChildren.filter(isKeyNode);
          const keyRange = keyChildren?.[0]
            ? toRange(keyChildren[0])
            : toRange(element);

          const parentPath = this.buildContextPath(element.parent ?? element);
          const isRootLevel = parentPath.length === 0;

          const schemaKeys = Object.keys(schema);
          const suggestion = findSuggestion(typeId, schemaKeys);

          const baseMessage = isRootLevel
            ? `Unknown block: ${typeId}`
            : `Unknown field \`${typeId}\` in ${parentPath.join(' ')}`;

          const message = formatSuggestionHint(baseMessage, suggestion);
          const code = isRootLevel ? 'unknown-block' : 'unknown-field';

          const ownDiag = createDiagnostic(
            keyRange,
            message,
            DiagnosticSeverity.Error,
            code,
            {
              ...(suggestion ? { suggestion } : {}),
              expected: schemaKeys,
            }
          );
          dc.add(ownDiag);
        }

        // Preserve unknown fields with as much structure as possible.
        // Colinear values (e.g., `num: 1`) → FieldChild with parsed expression.
        // Nested mappings → UntypedBlock with recursive children + accessors.
        const { blockValue, colinearValue, procedure } = getValueNodes(element);
        const mappingNode = blockValue?.type === 'mapping' ? blockValue : null;

        if (colinearValue) {
          // Colinear untyped field → parse value, expose as FieldChild
          const expr = this.parseExpression(colinearValue);
          const ft = untypedFieldType(element.text, element.startCol);
          const fc = new FieldChild(typeId, expr, ft);
          attachElementText(fc, element);
          // Drain pending leading comments as ErrorBlocks before the field
          if (attacher.hasPending) {
            attacher.drainAsErrorBlocks(children);
          }
          children.push(fc);
        } else {
          // Nested mapping or key-only → preserve as UntypedBlock
          const untypedBlock = new UntypedBlock(
            typeId,
            nameId,
            element.text,
            element.startCol
          );
          untypedBlock.__cst = { node: element, range: toRange(element) };
          // Attach pending leading comments and set as last target
          // so trailing comments can be flushed onto it later.
          attacher.consumeOnto(untypedBlock);

          if (mappingNode) {
            // Preserve standalone comment lines in the mapping_element that
            // sit outside the inner mapping. Comments on the key line (inline)
            // are already in the rawText header.
            const keyRow = element.startPosition.row;
            const preBlockComments: BlockChild[] = [];
            const postBlockComments: BlockChild[] = [];
            let seenMapping = false;
            for (const child of element.namedChildren) {
              if (child === mappingNode) {
                seenMapping = true;
                continue;
              }
              if (
                child.type === 'comment' &&
                child.startPosition.row !== keyRow
              ) {
                const target = seenMapping
                  ? postBlockComments
                  : preBlockComments;
                target.push(
                  new ErrorBlock(
                    `# ${sharedParseCommentNode(child, 'leading').value}`,
                    0
                  )
                );
              }
            }

            const innerResult = this.parseMappingElements(
              mappingNode.namedChildren,
              {} as Schema,
              mappingNode
            );
            const innerRecord = innerResult.value as Record<string, unknown>;
            const innerChildren = Array.isArray(innerRecord.__children)
              ? (innerRecord.__children as BlockChild[])
              : [];
            untypedBlock.__children = [
              ...preBlockComments,
              ...innerChildren,
              ...postBlockComments,
            ];
            untypedBlock.__diagnostics.push(...innerResult.diagnostics);
          } else if (procedure && procedure.type === 'procedure') {
            // Procedure block values — parse as statement children so they
            // emit at canonical indentation instead of raw text.
            const statements = this.parseProcedure(procedure);
            for (const stmt of statements) {
              untypedBlock.__children.push(new StatementChild(stmt));
            }
          }

          // Wire up property accessors for nested colinear children
          defineFieldAccessors(untypedBlock, untypedBlock.__children);
          children.push(untypedBlock);
        }

        continue;
      }

      if (fieldType.__metadata?.deprecated) {
        const keyNode = element.childForFieldName('key');
        const keyIds = keyNode?.namedChildren.filter(n => n.type === 'id');
        const keyRange = keyIds?.[0] ? toRange(keyIds[0]) : toRange(element);
        const dep = fieldType.__metadata.deprecated;
        const msg = dep.message
          ? `'${typeId}' is deprecated: ${dep.message}`
          : `'${typeId}' is deprecated`;
        const depDiag = new DeprecatedFieldDiagnostic(
          keyRange,
          msg,
          dep.replacement
        );
        dc.add(depDiag);
      }

      // Gated field/block: flag it at the key — an error when the resolved
      // gate set does not open its gate, otherwise a pre-release notice. The
      // value is still parsed for recovery. Enforcement is lint-only: the
      // compiler does not re-check gates.
      const gate = fieldType.__metadata?.gatedBy;
      if (gate) {
        const keyNode = element.childForFieldName('key');
        const keyIds = keyNode?.namedChildren.filter(n => n.type === 'id');
        const keyRange = keyIds?.[0] ? toRange(keyIds[0]) : toRange(element);
        dc.add(this.gateDiagnostic(keyRange, typeId, gate));
      }

      const { blockValue, colinearValue, procedure } = getValueNodes(element);
      const valueNode = blockValue ?? colinearValue ?? procedure;
      const entryInfo = resolveEntryInfo(fieldType, typeId);

      if (nameId && entryInfo) {
        // Two ids (e.g., "topic hello:") -- named entry
        // Detect bodyless named entry with orphaned siblings.
        // Tree-sitter error recovery can break nesting, leaving child
        // mapping_elements as siblings. Detect this via source indentation
        // and re-parent them into the block.
        const hasBody = !!(blockValue || colinearValue || procedure);
        let adoptedSiblings: SyntaxNode[] | undefined;
        if (!hasBody) {
          const result = collectAdoptedSiblings(
            elements,
            elementIndex,
            element.startCol
          );
          if (result) {
            adoptedSiblings = result.adopted;
            elementIndex = result.newIndex;
          }
        }

        const { entryBlock, parentFieldType, createContainer } = entryInfo;
        collections[typeId] ??= createContainer();
        const {
          value: parsedValue,
          extraComments,
          diagnostics: entryDiagnostics,
        } = this.parseNamedEntry(
          entryBlock,
          element,
          nameId,
          inlineComments,
          adoptedSiblings
        );
        attacher.consumeOnto(parsedValue as CommentTarget, extraComments);
        collections[typeId].set(nameId, parsedValue as BlockCore);
        const namedFc = new FieldChild(
          typeId,
          parsedValue,
          parentFieldType,
          nameId,
          getElementKeyRange(element)
        );
        children.push(namedFc);
        dc.mergeAll(entryDiagnostics);
      } else if (nameId && isSingularFieldType(fieldType)) {
        // Compound key but field is not a named type -- e.g., "reasoning foo:"
        // where "reasoning" is a singular block and "foo" is unexpected.
        // Emit a diagnostic for the unexpected name and parse as singular field
        // to recover as much as possible.
        const keyNode = element.childForFieldName('key');
        const keyChildren = keyNode?.namedChildren.filter(isKeyNode);
        // Point the diagnostic at the second key id (the unexpected name)
        const nameKeyNode = keyChildren?.[1];
        const nameRange = nameKeyNode
          ? toRange(nameKeyNode)
          : getElementKeyRange(element);
        if (nameRange) {
          dc.add(
            createDiagnostic(
              nameRange,
              `Unexpected name \`${nameId}\` on \`${typeId}\` — this field does not take a name`,
              DiagnosticSeverity.Error,
              'unexpected-block-name'
            )
          );
        }
        const singularField = fieldType;
        if (valueNode) {
          const result = singularField.parse(valueNode, this);
          attacher.consumeOnto(result.value as CommentTarget, inlineComments);
          fields[typeId] = result.value;
          const singularFc = new FieldChild(
            typeId,
            result.value,
            fieldType,
            undefined,
            getElementKeyRange(element)
          );
          children.push(singularFc);
          dc.merge(result);
        }
      } else if (entryInfo && entryInfo.entryBlock.allowAnonymous) {
        // Nameless key with allowAnonymous (e.g., "start_agent:" without a name)
        // -- parse as anonymous instance and store in the collection with a
        //    generated name so it stays in the collection tree.
        if (valueNode) {
          const keyNode = element.childForFieldName('key');
          const keyChildren = keyNode?.namedChildren.filter(isKeyNode);
          const keyRange = keyChildren?.[0]
            ? toRange(keyChildren[0])
            : toRange(element);
          const anonDiag = createDiagnostic(
            keyRange,
            `Anonymous ${typeId} name is not allowed`,
            DiagnosticSeverity.Warning,
            'anonymous-named-block'
          );
          dc.add(anonDiag);
          const idx = (anonymousCounts[typeId] =
            (anonymousCounts[typeId] ?? 0) + 1);
          const syntheticName = `ILLEGAL_anonymous_${typeId}_${idx}`;
          const {
            entryBlock: anonEntryBlock,
            parentFieldType: anonParentFt,
            createContainer,
          } = entryInfo;
          collections[typeId] ??= createContainer();
          const {
            value: parsedValue,
            extraComments,
            diagnostics: entryDiagnostics,
          } = this.parseNamedEntry(
            anonEntryBlock,
            element,
            syntheticName,
            inlineComments
          );
          attacher.consumeOnto(parsedValue as CommentTarget, extraComments);
          collections[typeId].set(syntheticName, parsedValue as BlockCore);
          const anonFc = new FieldChild(
            typeId,
            parsedValue,
            anonParentFt,
            syntheticName,
            getElementKeyRange(element)
          );
          children.push(anonFc);
          dc.mergeAll(entryDiagnostics);
        }
      } else if (isSingularFieldType(fieldType)) {
        // Structured container fields (Block, TypedMap, Collection) expect
        // nested content, not a scalar. Tree-sitter still parses
        // `model_config: "x"` (inline) or an indented bare literal
        // (`model_config:\n    "x"`, a scalar `atom` block_value) as a value
        // node, which would otherwise be silently swallowed as an ErrorBlock
        // with no diagnostic. Flag the mismatch so authors get a real error.
        if (!isTypedEntryWildcard && valueNode) {
          const kind = fieldType.__fieldKind;
          // Only genuine Block factories (which expose fromParsedFields),
          // TypedMaps, and Collections require nested mapping content. Custom
          // FieldTypes that report __fieldKind: 'Block' but accept an inline
          // keyword (e.g. TypeDescriptor's `type: string`) do not expose
          // fromParsedFields and are intentionally excluded.
          const expectsMapping =
            kind === 'TypedMap' ||
            kind === 'Collection' ||
            isBlockFactory(fieldType);
          // colinearValue = inline value after the colon (`key: "x"`).
          // An `atom` block_value = indented bare scalar (`key:\n    "x"`).
          const isScalarValue =
            valueNode === colinearValue ||
            (valueNode === blockValue && blockValue?.type === 'atom');
          if (expectsMapping && isScalarValue) {
            dc.add(
              createDiagnostic(
                getElementKeyRange(element) ?? toRange(element),
                `\`${typeId}\` expects a nested block with fields, not a value`,
                DiagnosticSeverity.Error,
                'invalid-block-value'
              )
            );
          }
        }

        // For typedEntry wildcards, extract the colinear type expression
        // before parsing the block body — parseSingularField would otherwise
        // lose it (Block picks blockValue over colinearValue).
        let typedEntryDecl: Parsed<VariableDeclarationNode> | undefined;
        if (isTypedEntryWildcard) {
          const colinearNode =
            element.childForFieldName('colinear_value') ??
            element.childForFieldName('expression');
          typedEntryDecl = colinearNode
            ? this.parseVariableDeclaration(colinearNode)
            : undefined;
        }

        // For Block fields with a body, detect orphaned siblings that
        // parser error recovery pushed out of the block's mapping.
        // Pass them as extraElements so they're merged into the block's
        // parseMapping call.
        let adoptedElements: SyntaxNode[] | undefined;
        if (fieldType.__fieldKind === 'Block' && valueNode) {
          const result = collectAdoptedSiblings(
            elements,
            elementIndex,
            element.startCol
          );
          if (result) {
            // Only adopt elements that are indented at or deeper than the
            // block body's children (bodyColumn), to avoid grabbing siblings
            // at the same indent as the block key.
            // Only Blocks keep adopted statements (a TypeDescriptor drops them): adopt into Blocks, keep the rest here.
            const bodyColumn = valueNode.startCol;
            const isStatement = (c: SyntaxNode) => c.type in statementParsers;
            const adopted = result.adopted.filter(
              c =>
                c.startCol >= bodyColumn &&
                (isBlockFactory(fieldType) || !isStatement(c))
            );
            if (adopted.length > 0) {
              adoptedElements = adopted;
              for (const c of result.adopted) {
                if (adopted.includes(c) || !isStatement(c))
                  consumedByField.add(c);
              }
            }
          }
        }

        const result = this.parseSingularField(
          fieldType,
          typeId,
          element,
          valueNode,
          inlineComments,
          elementComments,
          attacher,
          adoptedElements
        );
        if (result) {
          // Gated value: a specific accepted value of this field requires an
          // open gate. Match the parsed value, not the raw text, so quoting,
          // parentheses, and `|` templates can't slip past the gate.
          const gatedValues = fieldType.__metadata?.gatedValues;
          const valueText = gatedValues && scalarValueText(result.value);
          if (
            gatedValues &&
            valueText !== undefined &&
            Object.hasOwn(gatedValues, valueText)
          ) {
            dc.add(
              this.gateDiagnostic(
                valueNode ? toRange(valueNode) : toRange(element),
                `${typeId}: ${valueText}`,
                gatedValues[valueText]
              )
            );
          }

          // For typedEntry wildcards, wrap the parsed Block value in a
          // ParameterDeclarationNode to preserve the colinear type annotation.
          let parsedValue = result.value;
          if (isTypedEntryWildcard) {
            const decl = new ParameterDeclarationNode({
              type:
                typedEntryDecl?.type ??
                withCst(new Identifier('unknown'), element),
              defaultValue: typedEntryDecl?.defaultValue,
            });
            const wrapped = withCst(decl, element);
            if (parsedValue && typeof parsedValue === 'object') {
              wrapped.properties = parsedValue as BlockCore;
              wrapped.__children.push(
                new FieldChild('properties', parsedValue, fieldType)
              );
            }
            parsedValue = wrapped;
          }

          fields[typeId] = parsedValue;
          const singularFc = new FieldChild(
            typeId,
            parsedValue,
            fieldType,
            undefined,
            getElementKeyRange(element)
          );
          children.push(singularFc);
          dc.mergeAll(result.diagnostics);
          dedentedCommentsForNextField.push(...result.dedentedComments);

          // Preserve ERROR children of the mapping_element that weren't part
          // of the parsed value (e.g., double colon `system::` where the second
          // `:` and content are in an ERROR child, or broken tokens between the
          // key and block_value like `after_reasoning:\n  frobnicate @x\n  transition to @y`).
          for (const child of element.children) {
            if (child.isError) {
              const errBlock = errorBlockFromNode(child);
              if (errBlock) children.push(errBlock);
            }
          }
        } else {
          // No value parsed — preserve the entire mapping_element as
          // an ErrorBlock for round-trip fidelity (e.g., "label: !!!broken"
          // or "instructions:" with missing value).
          const errBlock = errorBlockFromNode(element);
          if (errBlock) children.push(errBlock);

          // Emit a diagnostic when the key is present but the value is missing.
          if (!valueNode) {
            dc.add(
              createDiagnostic(
                element,
                `Missing value for '${typeId}'`,
                DiagnosticSeverity.Error,
                'missing-value'
              )
            );
          }
        }
      }

      attacher.setPending(dedentedCommentsForNextField);
    }

    attacher.flush();

    // Set __cst on top-level collection NamedMaps for diagnostic ranges.
    for (const map of Object.values(collections)) {
      if (!map.__cst) {
        map.__cst = { node: cstNode, range: toRange(cstNode) };
      }
    }

    // __children is attached as metadata (like __cst, __diagnostics) for:
    // 1. Document-level emission (emitDocument reads parsed.__children)
    // 2. ERROR node recovery (recursive parseMappingElements extracts children)
    // Block constructors receive children via explicit parameter, NOT from this object.
    // See extractChildren() in block.ts for the boundary extraction.
    const value: Record<string, unknown> = {
      ...fields,
      ...collections,
      __children: children,
    };
    // SAFETY: value structurally matches InferFields<T> after parsing against schema T
    const parsed = withCst(value, cstNode) as Parsed<InferFields<T>>;
    // Attach only own-level diagnostics to the mapping value so that
    // Block.fromParsedFields can propagate ONLY own diagnostics to the
    // block node, preventing the same diagnostic from appearing on
    // every ancestor block in the tree.
    parsed.__diagnostics = dc.own;
    return parseResult(parsed, dc.all);
  }

  /**
   * Parse a singular field value (Block, TypedMap, or Primitive).
   * Handles comment splitting (before/after body), dedented comment detection,
   * and key-only fallbacks for empty blocks and typed maps.
   */
  private parseSingularField(
    singularField: FieldType,
    typeId: string,
    element: SyntaxNode,
    valueNode: SyntaxNode | null,
    inlineComments: Comment[],
    elementComments: Comment[],
    attacher: CommentAttacher,
    extraElements?: SyntaxNode[]
  ): {
    value: unknown;
    dedentedComments: Comment[];
    diagnostics: Diagnostic[];
  } | null {
    const dedentedComments: Comment[] = [];

    if (valueNode) {
      const result = singularField.parse(valueNode, this, extraElements);
      const containerOnlyComments = elementComments.filter(
        c => c.range?.start.line !== element.startRow
      );
      const { beforeBody, afterBody } = splitContainerComments(
        containerOnlyComments,
        valueNode
      );
      if (
        singularField.__fieldKind === 'TypedMap' ||
        singularField.__fieldKind === 'Collection'
      ) {
        attachToFirstTypedMapEntry(result.value, beforeBody);
      } else if (singularField.__fieldKind === 'Primitive') {
        attachToFirstProcedureStatement(result.value, beforeBody);
      } else if (
        singularField.__fieldKind === 'Block' &&
        beforeBody.length > 0
      ) {
        // Block containers: attach beforeBody to the first child field
        const blockObj = result.value as Record<string, unknown>;
        const firstChildKey = Object.keys(blockObj).find(
          k =>
            !k.startsWith('__') &&
            blockObj[k] &&
            typeof blockObj[k] === 'object'
        );
        if (firstChildKey) {
          attach(blockObj[firstChildKey] as CommentTarget, beforeBody);
        }
      }
      let remainingAfterBody: Comment[] = afterBody;
      if (singularField.__fieldKind === 'Primitive') {
        // afterBody entries are guaranteed to have range info (see
        // splitContainerComments), so we can safely compare columns.
        const nestedAfterBody = afterBody.filter(
          c => c.range.start.character > element.startCol
        );
        const dedentedAfterBody = afterBody.filter(
          c => c.range.start.character <= element.startCol
        );
        const attachedToLastStmt = attachToLastProcedureStatement(
          result.value,
          nestedAfterBody
        );
        remainingAfterBody = attachedToLastStmt ? [] : nestedAfterBody;
        if (dedentedAfterBody.length > 0) {
          dedentedComments.push(...dedentedAfterBody);
        }
      }
      attacher.consumeOnto(result.value as CommentTarget, [
        ...inlineComments,
        ...remainingAfterBody,
      ]);

      // Attach parse diagnostics to primitive field value nodes so that
      // collectDiagnostics (AST walk) can find them. Blocks handle this
      // in Block.fromParsedFields; primitives need it here.
      if (
        singularField.__fieldKind === 'Primitive' &&
        result.diagnostics.length > 0
      ) {
        const parsed = result.value as { __diagnostics?: Diagnostic[] };
        if (parsed.__diagnostics) {
          parsed.__diagnostics.push(...result.diagnostics);
        }
      }

      return {
        value: result.value,
        dedentedComments,
        diagnostics: result.diagnostics,
      };
    }

    if (singularField.__fieldKind === 'Block') {
      // Key-only block (e.g. "messages:" with no children) — create an
      // empty instance so downstream lint passes (required-fields) can
      // detect missing required fields inside the block.
      const blockType = singularField as unknown as {
        fromParsedFields: (
          fields: Record<string, never>,
          cstNode: SyntaxNode,
          diagnostics: Diagnostic[]
        ) => ParseResult<BlockCore>;
      };
      const result = blockType.fromParsedFields(
        {} as Record<string, never>,
        element,
        []
      );
      attacher.consumeOnto(result.value as CommentTarget);
      return { value: result.value, dedentedComments, diagnostics: [] };
    }

    if (singularField.__fieldKind === 'TypedMap') {
      // Key-only TypedMap (e.g. "inputs:" with no children) —
      // create an empty NamedMap so lint can detect empty blocks.
      const entries = NamedMap.forCollection<BlockCore>(typeId);
      entries.__cst = { node: element, range: toRange(element) };
      attacher.consumeOnto(entries);
      return { value: entries, dedentedComments, diagnostics: [] };
    }

    if (singularField.__fieldKind === 'Collection') {
      // Key-only Collection (e.g. "actions:" with no children) —
      // create an empty instance so lint can detect empty blocks.
      const result = singularField.parse(element, this);
      attacher.consumeOnto(result.value as CommentTarget);
      return { value: result.value, dedentedComments, diagnostics: [] };
    }

    return null;
  }

  private parseNamedEntry(
    FieldType: CollectionFieldType['entryBlock'],
    element: SyntaxNode,
    nameId: string,
    inlineComments: Comment[],
    adoptedSiblings?: SyntaxNode[]
  ): { value: unknown; extraComments: Comment[]; diagnostics: Diagnostic[] } {
    const { blockValue, colinearValue, procedure } = getValueNodes(element);
    const valueNode = blockValue ?? colinearValue ?? procedure;
    const dc = new DiagnosticCollector();
    const nonInlineElementComments = element.children
      .filter(c => c.type === 'comment')
      .filter(c => c.startRow !== element.startRow)
      .map(c => this.parseComment(c, 'trailing'));

    let parsedValue: CommentTarget;
    if (valueNode) {
      const result = FieldType.parse(valueNode, nameId, this);
      parsedValue = result.value as CommentTarget;
      dc.merge(result);
    } else {
      const result = FieldType.parse(element, nameId, this, adoptedSiblings);
      parsedValue = result.value as CommentTarget;
      dc.merge(result);
    }

    return {
      value: parsedValue,
      extraComments: [...inlineComments, ...nonInlineElementComments],
      diagnostics: dc.all,
    };
  }

  /** Returns [typeId, nameId?] where nameId is present for 2-id keys. */
  getKeyIds(element: SyntaxNode): [string, string | undefined] {
    const keyNode = element.childForFieldName('key');
    if (!keyNode) return ['', undefined];

    const keyChildren = keyNode.namedChildren.filter(isKeyNode);
    if (keyChildren.length === 2) {
      return [getKeyText(keyChildren[0]), getKeyText(keyChildren[1])];
    }
    return [keyChildren[0] ? getKeyText(keyChildren[0]) : '', undefined];
  }

  /** Parse an expression from CST, dispatching by node type. */
  parseExpression(node: SyntaxNode): Expression {
    if (!node) {
      return new Identifier('');
    }
    if (node.isMissing) {
      // MISSING nodes are zero-width phantoms inserted by tree-sitter where
      // it expected a token. They must NOT emit any text — emitting the node
      // type name (e.g., "id") would inject phantom tokens that create a
      // different tree on re-parse, breaking round-trip stability.
      const expr = withCst(new ErrorValue(''), node);
      expr.__diagnostics.push(
        createParserDiagnostic(
          missingNodeRange(node),
          `Missing ${node.type}`,
          'missing-token'
        )
      );
      return expr;
    }

    if (node.isError) {
      const text = node.text?.trim();
      const expr = withCst(new Identifier(text || ''), node);
      expr.__diagnostics.push(
        createParserDiagnostic(
          node,
          text
            ? `Syntax error: unexpected \`${text.length > 40 ? text.slice(0, 40) + '…' : text}\``
            : 'Syntax error',
          'syntax-error'
        )
      );
      return expr;
    }

    if (node.type === 'atom' || node.type === 'expression') {
      return this.unwrapExpression(node);
    }

    if (node.type === 'expression_with_to') {
      const exprNode = node.childForFieldName('expression');
      if (exprNode) return this.parseExpression(exprNode);
    }

    if (node.type === 'parenthesized_expression') {
      if (node.namedChildren.length > 0) {
        const inner = this.parseExpression(node.namedChildren[0]);
        inner.__parenthesized = true;
        return inner;
      }
    }

    const expressionParserMap: Record<
      string,
      | ((
          node: SyntaxNode,
          parseExpr: (n: SyntaxNode) => Expression
        ) => Expression)
      | undefined
    > = expressionParsers;
    const parser = expressionParserMap[node.type];
    if (parser) {
      const result = parser(node, (n: SyntaxNode) => this.parseExpression(n));
      // Parser diagnostics (ERROR/MISSING) are collected by the post-walk CST pass
      return result;
    }

    const fallback = withCst(new Identifier(node.text), node);
    return fallback;
  }

  /** Unwrap atom/expression wrapper nodes that delegate to children. */
  private unwrapExpression(node: SyntaxNode): Expression {
    if (node.namedChildren.length > 0) {
      return this.parseExpression(node.namedChildren[0]);
    }
    const text = node.text;
    if (text === 'True' || text === 'False') {
      return withCst(new BooleanLiteral(text === 'True'), node);
    }
    if (text === 'None') {
      return withCst(new NoneLiteral(), node);
    }
    if (text === '...') {
      return withCst(new Ellipsis(), node);
    }
    return this.parseExpression(node.children[0]);
  }

  parseProcedure(node: SyntaxNode): Statement[] {
    const children =
      node.type === 'procedure' || node.type === 'mapping'
        ? node.namedChildren
        : [node];
    return this.parseStatementNodes(children, true);
  }

  /**
   * Parse both mapping fields and statements from a block body node.
   * Works uniformly for procedure, mapping, or mixed block bodies.
   */
  parseBlockContent<T extends Schema>(
    node: SyntaxNode,
    blockSchema: T,
    options?: { discriminant?: DiscriminantConfig }
  ): {
    fields: InferFields<T>;
    statements: Statement[];
    diagnostics: Diagnostic[];
  } {
    // Don't preserve orphaned statements in mapping result since
    // parseStatementNodes handles them separately.
    const mappingResult = this.parseMapping(node, blockSchema, undefined, {
      preserveOrphanedStatements: false,
      discriminant: options?.discriminant,
    });
    const statements = this.parseStatementNodes(node.namedChildren);
    return {
      fields: mappingResult.value,
      statements,
      diagnostics: mappingResult.diagnostics,
    };
  }

  /**
   * Parse an array of CST nodes as statements.
   * @param procedureContext When true, mapping_element nodes are flagged as
   *   invalid (procedures should only contain statements). When false
   *   (default), mapping_element and comment nodes are silently skipped
   *   because they are handled by parseMapping in parseBlockContent.
   */
  parseStatementNodes(
    nodes: SyntaxNode[],
    procedureContext = false
  ): Statement[] {
    const statements: Statement[] = [];
    const attacher = new CommentAttacher();
    for (const node of nodes) {
      if (node.type === 'comment') {
        if (
          !attacher.tryAttachInline(node, statements[statements.length - 1])
        ) {
          attacher.pushLeadingNode(node);
        }
        continue;
      }

      if (node.isMissing) {
        const missing = withCst(new UnknownStatement(''), node);
        missing.__diagnostics.push(
          createParserDiagnostic(
            missingNodeRange(node),
            `Missing ${node.type}`,
            'missing-token'
          )
        );
        statements.push(missing);
        continue;
      }

      if (node.type === 'ERROR') {
        // Preserve full ERROR text as UnknownStatement for round-trip fidelity.
        const text = node.text.trim();
        if (text) {
          const unknown = withCst(new UnknownStatement(text), node);
          unknown.__diagnostics.push(
            createParserDiagnostic(
              node,
              `Unrecognized syntax${this.formatStatementContext(node)}: ${text.length > 40 ? text.slice(0, 40) + '…' : text}`,
              'syntax-error'
            )
          );
          statements.push(unknown);
        }
        continue;
      }

      const result = this.parseStatement(node, procedureContext);
      if (!result) continue;

      if (Array.isArray(result)) {
        attacher.consumeOntoFirst(result);
        statements.push(...result);
      } else {
        attacher.consumeOnto(result);
        statements.push(result);
      }
    }

    attacher.flush();

    return statements;
  }

  /**
   * Parse a single statement from CST.
   * May return an array for desugared nodes (e.g. comma-separated with clauses).
   * Returns an UnknownStatement with a diagnostic for unrecognized node types
   * in procedure context, so content is never silently dropped.
   */
  parseStatement(
    node: SyntaxNode,
    procedureContext = false
  ): Statement | Statement[] | null {
    const parser = statementParsers[node.type];
    if (!parser) {
      // Always skip comments in any context
      if (node.type === 'comment') {
        return null;
      }
      // In block content context, mapping_element is handled
      // by parseMapping — skip it here.
      if (!procedureContext && node.type === 'mapping_element') {
        return null;
      }
      const text = node.text.trim();
      if (!text) return null;
      const unknown = withCst(new UnknownStatement(text), node);
      unknown.__diagnostics.push(
        createParserDiagnostic(
          node,
          `Unrecognized syntax${this.formatStatementContext(node)}: ${text}`,
          'syntax-error'
        )
      );
      return unknown;
    }
    const parsed = parser(
      node,
      (n: SyntaxNode) => this.parseExpression(n),
      (n: SyntaxNode) => this.parseProcedure(n),
      (n: SyntaxNode) => this.parseStatement(n)
    );
    // Parser diagnostics (ERROR/MISSING) are collected by the post-walk CST pass
    const inlineComments = node.namedChildren
      .filter(c => c.type === 'comment' && c.startRow === node.startRow)
      .map(c => this.parseComment(c, 'inline'));
    if (inlineComments.length > 0) {
      if (Array.isArray(parsed)) {
        if (parsed.length > 0) {
          attach(parsed[parsed.length - 1], inlineComments);
        }
      } else {
        attach(parsed, inlineComments);
      }
    }
    return parsed;
  }

  parseVariableDeclaration(node: SyntaxNode): Parsed<VariableDeclarationNode> {
    let modifier: Identifier | undefined;
    let typeExpr: Expression;
    let defaultValue: Expression | undefined;

    if (node.type === 'variable_declaration') {
      const modifierNode = node.children.find(
        c => c.type === 'mutable' || c.type === 'linked'
      );
      if (modifierNode) {
        modifier = withCst(new Identifier(modifierNode.text), modifierNode);
      }

      const typeNode = node.childForFieldName('type');
      const defaultNode = node.childForFieldName('default');

      typeExpr = typeNode
        ? this.parseExpression(typeNode)
        : withCst(new Identifier('unknown'), node);
      defaultValue = defaultNode
        ? this.parseExpression(defaultNode)
        : undefined;
    } else if (node.type === 'assignment_expression') {
      const leftNode = node.childForFieldName('left');
      const rightNode = node.childForFieldName('right');

      typeExpr = leftNode
        ? this.parseExpression(leftNode)
        : withCst(new Identifier('unknown'), node);
      defaultValue = rightNode ? this.parseExpression(rightNode) : undefined;
    } else {
      typeExpr = this.parseExpression(node);
    }

    return withCst(
      new VariableDeclarationNode({
        type: typeExpr,
        defaultValue,
        modifier,
      }),
      node
    );
  }
}
