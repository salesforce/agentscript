/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { AstNodeLike, AstRoot, NamedMap } from '@agentscript/language';
import {
  storeKey,
  schemaContextKey,
  resolveNamespaceKeys,
  decomposeAtMemberExpression,
  isNamedMap,
} from '@agentscript/language';
import type { LintPass, PassStore } from '@agentscript/language';
import type { CstMeta, Range } from '@agentscript/types';
import { toRange } from '@agentscript/types';

export interface BooleanField {
  value: boolean;
  keyRange: Range;
  /** AST node for diagnostic attachment. */
  node: Record<string, unknown>;
}

export interface StringField {
  value: string;
  keyRange: Range;
  /** AST node for diagnostic attachment. */
  node: Record<string, unknown>;
}

export interface ParamInfo {
  /** e.g. "string", "boolean", "list[object]" */
  type: string;
  hasDefault: boolean;
  /**
   * Value of the `is_required` property, if explicitly specified. Only
   * `true` makes the input required (see `isRequiredInput`); unspecified
   * matches the compiled `required: false`.
   */
  isRequired?: boolean;
}

export interface OutputParamInfo extends ParamInfo {
  isDisplayable?: BooleanField;
  isUsedByPlanner?: BooleanField;
}

export interface ActionSignature {
  inputs: Map<string, ParamInfo>;
  outputs: Map<string, OutputParamInfo>;
  requireUserConfirmation?: BooleanField;
  /**
   * The `async_mode` field, if present. When true, the action is invoked
   * asynchronously and its result is not awaited inline during tool
   * selection. Only valid when the action's `target` scheme is
   * `standardInvocableAction://` — see `actionTargetSchemeRule`.
   */
  asyncMode?: BooleanField;
  /** The `source` field value, if present. */
  source?: string;
  /** The `target` field, if present (e.g. "flow://Get_Account"). */
  target?: StringField;
}

export interface VariableTypeInfo {
  /** e.g. "string", "number", "boolean" */
  type: string;
  /** e.g. "linked", "mutable", or undefined if no modifier */
  modifier?: string;
  /** Variable visibility (dialect-specific, e.g. "Internal", "External"). */
  visibility?: string;
}

export interface ConnectedAgentInputInfo extends ParamInfo {
  /** The ParameterDeclarationNode — attach diagnostics here (reachable by collectDiagnostics). */
  decl: AstNodeLike;
  /** The default value expression AST node, if present. */
  defaultValueNode?: AstNodeLike;
  /** CST metadata for the default value (for diagnostic ranges). */
  defaultValueCst?: CstMeta;
}

export interface ConnectedAgentInfo {
  inputs: Map<string, ConnectedAgentInputInfo>;
  /**
   * Output variable names declared on `outputs:`, in the same shape as an
   * action output (`extractOutputParamMap`).
   */
  outputs: Map<string, OutputParamInfo>;
  /** Each `outputs:` declaration, including ones whose type is not a type name. */
  outputDeclarations: Map<string, AstNodeLike>;
  /** Statements in `after_response`, when that procedure is present. */
  afterResponse?: readonly AstNodeLike[];
  /** The target URI string value, if present (e.g. "agent://Agent_Name"). */
  target?: string;
  /** The AST node for the target field (for diagnostic attachment). */
  targetNode?: AstNodeLike;
}

export interface TransitionTarget {
  namespace: string;
  property: string;
  range: Range;
  /** AST node to attach diagnostics to. */
  diagnosticParent: AstNodeLike;
}

export interface TypeMap {
  variables: Map<string, VariableTypeInfo>;
  /** subagent/topic → action → signature */
  actions: Map<string, Map<string, ActionSignature>>;
  /** connected agent name → info */
  connectedAgents: Map<string, ConnectedAgentInfo>;
  /** All transition targets found in reasoning actions and procedure blocks, keyed by namespace. */
  transitionTargets: Map<string, TransitionTarget[]>;
}

/**
 * Extract type text from a declaration node's `type` field via CST source,
 * falling back to the type name for ASTs built without CST.
 */
function getTypeText(decl: Record<string, unknown>): string | null {
  const type = decl.type as Record<string, unknown> | undefined;
  if (!type) return null;
  const cst = type.__cst as CstMeta | undefined;
  const text = cst?.node?.text?.trim();
  if (text) return text;
  return typeof type.name === 'string' ? type.name : null;
}

/** Extract a BooleanField from an AST node, including the key range from the parent mapping_element. */
function extractBooleanField(node: unknown): BooleanField | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as Record<string, unknown>;
  if (obj.__kind !== 'BooleanValue' || typeof obj.value !== 'boolean')
    return undefined;
  const cst = obj.__cst as CstMeta | undefined;
  if (!cst) return undefined;

  const parent = cst.node.parent;
  let keyRange = cst.range;
  if (parent?.type === 'mapping_element') {
    const keyNode = parent.childForFieldName('key');
    if (keyNode) keyRange = toRange(keyNode);
  }

  return { value: obj.value, keyRange, node: obj };
}

/** Extract a StringField from an AST node, including the key range from the parent mapping_element. */
function extractStringField(node: unknown): StringField | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as Record<string, unknown>;
  if (obj.__kind !== 'StringLiteral' || typeof obj.value !== 'string')
    return undefined;
  const cst = obj.__cst as CstMeta | undefined;
  if (!cst) return undefined;

  const parent = cst.node.parent;
  let keyRange = cst.range;
  if (parent?.type === 'mapping_element') {
    const keyNode = parent.childForFieldName('key');
    if (keyNode) keyRange = toRange(keyNode);
  }

  return { value: obj.value, keyRange, node: obj };
}

/**
 * Extract a string value from an AST node, accepting StringLiteral,
 * Identifier, or any node with a `.value` / `.name` string. Used for
 * fields that are typed as enums whose values can appear unquoted in YAML
 * (e.g. `visibility: External`).
 */
function extractAnyStringValue(node: unknown): string | undefined {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as Record<string, unknown>;
  if (typeof obj.value === 'string') return obj.value;
  if (typeof obj.name === 'string') return obj.name;
  return undefined;
}

export function extractParamMap(mapValue: unknown): Map<string, ParamInfo> {
  const result = new Map<string, ParamInfo>();
  if (!mapValue || !isNamedMap(mapValue)) return result;

  for (const [name, decl] of mapValue as NamedMap<unknown>) {
    if (!decl || typeof decl !== 'object') continue;
    const obj = decl as Record<string, unknown>;
    const typeText = getTypeText(obj);
    if (!typeText) continue;

    const info: ParamInfo = {
      type: typeText,
      hasDefault: obj.defaultValue != null,
    };

    const props = obj.properties as Record<string, unknown> | undefined;
    if (props) {
      const isRequired = extractBooleanField(props.is_required);
      if (isRequired) info.isRequired = isRequired.value;
    }

    result.set(name, info);
  }

  return result;
}

function collectOutputDeclarations(
  mapValue: unknown
): Map<string, AstNodeLike> {
  const result = new Map<string, AstNodeLike>();
  if (!mapValue || !isNamedMap(mapValue)) return result;
  for (const [name, decl] of mapValue as NamedMap<unknown>) {
    if (!decl || typeof decl !== 'object') continue;
    result.set(name, decl as AstNodeLike);
  }
  return result;
}

function extractOutputParamMap(
  mapValue: unknown
): Map<string, OutputParamInfo> {
  const result = new Map<string, OutputParamInfo>();
  if (!mapValue || !isNamedMap(mapValue)) return result;

  for (const [name, decl] of mapValue as NamedMap<unknown>) {
    if (!decl || typeof decl !== 'object') continue;
    const obj = decl as Record<string, unknown>;
    const typeText = getTypeText(obj);
    if (!typeText) continue;

    const info: OutputParamInfo = {
      type: typeText,
      hasDefault: obj.defaultValue != null,
    };

    const props = obj.properties as Record<string, unknown> | undefined;
    if (props) {
      const isDisplayable = extractBooleanField(props.is_displayable);
      if (isDisplayable) info.isDisplayable = isDisplayable;

      const isUsedByPlanner = extractBooleanField(props.is_used_by_planner);
      if (isUsedByPlanner) info.isUsedByPlanner = isUsedByPlanner;
    }

    result.set(name, info);
  }

  return result;
}

/** Build the I/O and metadata signature of an action definition block. */
export function extractActionSignature(
  act: Record<string, unknown>
): ActionSignature {
  const sourceNode = act.source as { value?: string } | undefined;
  return {
    inputs: extractParamMap(act.inputs),
    outputs: extractOutputParamMap(act.outputs),
    requireUserConfirmation: extractBooleanField(act.require_user_confirmation),
    asyncMode: extractBooleanField(act.async_mode),
    source:
      sourceNode && typeof sourceNode.value === 'string'
        ? sourceNode.value
        : undefined,
    target: extractStringField(act.target),
  };
}

export const typeMapKey = storeKey<TypeMap>('type-map');

class TypeMapAnalyzer implements LintPass {
  readonly id = typeMapKey;
  readonly description =
    'Extracts structured type information for variables and action parameters';

  private variables = new Map<string, VariableTypeInfo>();

  init(): void {
    this.variables = new Map();
  }

  visitVariables(varsMap: NamedMap<unknown>): void {
    for (const [name, decl] of varsMap) {
      if (!decl || typeof decl !== 'object') continue;
      const obj = decl as Record<string, unknown>;
      const typeText = getTypeText(obj);
      if (!typeText) continue;

      const modifier = obj.modifier as { name?: string } | undefined;
      const props = obj.properties as Record<string, unknown> | undefined;
      this.variables.set(name, {
        type: typeText,
        modifier: modifier?.name,
        visibility: extractAnyStringValue(props?.visibility),
      });
    }
  }

  finalize(store: PassStore, root: AstRoot): void {
    const ctx = store.get(schemaContextKey);
    const actions = new Map<string, Map<string, ActionSignature>>();
    const transitionTargets = new Map<string, TransitionTarget[]>();
    const rootObj = root as AstNodeLike;

    if (ctx) {
      // Support both 'subagent' (base dialect) and 'topic' (agentforce dialect)
      const subagentKeys = new Set([
        ...resolveNamespaceKeys('subagent', ctx),
        ...resolveNamespaceKeys('topic', ctx),
      ]);
      for (const topicKey of subagentKeys) {
        const topicMap = rootObj[topicKey];
        if (!topicMap || !isNamedMap(topicMap)) continue;

        for (const [topicName, block] of topicMap as NamedMap<unknown>) {
          if (!block || typeof block !== 'object') continue;
          const topic = block as AstNodeLike;

          // Extract action/tool definition signatures.
          const actionsMap = topic.actions;
          if (actionsMap && isNamedMap(actionsMap)) {
            for (const [actName, actBlock] of actionsMap as NamedMap<unknown>) {
              if (!actBlock || typeof actBlock !== 'object') continue;
              if (!actions.has(topicName)) {
                actions.set(topicName, new Map());
              }
              actions
                .get(topicName)!
                .set(
                  actName,
                  extractActionSignature(actBlock as Record<string, unknown>)
                );
            }
          }

          // Collect transition targets from procedure blocks and reasoning actions.
          collectTransitionTargets(topic.before_reasoning, transitionTargets);
          collectTransitionTargets(topic.after_reasoning, transitionTargets);

          const reasoning = topic.reasoning as
            | Record<string, unknown>
            | undefined;
          const reasoningTools = reasoning?.actions;
          if (reasoningTools && isNamedMap(reasoningTools)) {
            for (const [, raBlock] of reasoningTools as NamedMap<unknown>) {
              if (!raBlock || typeof raBlock !== 'object') continue;
              collectTransitionTargets(raBlock, transitionTargets);
            }
          }
        }
      }
    }

    const connectedAgents = new Map<string, ConnectedAgentInfo>();
    const caMap = rootObj.connected_subagent;
    if (caMap && isNamedMap(caMap)) {
      for (const [agentName, block] of caMap as NamedMap<unknown>) {
        if (!block || typeof block !== 'object') continue;
        const node = block as AstNodeLike;
        const inputsMap = node.inputs;
        const inputs = new Map<string, ConnectedAgentInputInfo>();

        if (inputsMap && isNamedMap(inputsMap)) {
          for (const [inputName, paramDef] of inputsMap as NamedMap<unknown>) {
            if (!paramDef || typeof paramDef !== 'object') continue;
            const decl = paramDef as AstNodeLike;
            const typeText = getTypeText(decl as Record<string, unknown>);
            if (!typeText) continue;

            const defaultValue = decl.defaultValue as AstNodeLike | undefined;
            const defaultValueCst = defaultValue?.__cst as CstMeta | undefined;

            inputs.set(inputName, {
              type: typeText,
              hasDefault: defaultValue != null,
              decl,
              defaultValueNode: defaultValue,
              defaultValueCst: defaultValueCst ?? undefined,
            });
          }
        }

        const targetNode = node.target as AstNodeLike | undefined;
        const target =
          targetNode && typeof targetNode.value === 'string'
            ? targetNode.value
            : undefined;

        const afterResponse = node.after_response as AstNodeLike | undefined;
        const afterResponseStatements = Array.isArray(afterResponse?.statements)
          ? (afterResponse.statements as readonly AstNodeLike[])
          : undefined;

        connectedAgents.set(agentName, {
          inputs,
          outputs: extractOutputParamMap(node.outputs),
          outputDeclarations: collectOutputDeclarations(node.outputs),
          afterResponse: afterResponseStatements,
          target,
          targetNode,
        });
      }
    }

    store.set(typeMapKey, {
      variables: this.variables,
      actions,
      connectedAgents,
      transitionTargets,
    });
  }
}

/** Walk statements in a block and collect all transition targets. */
function collectTransitionTargets(
  block: unknown,
  targets: Map<string, TransitionTarget[]>
): void {
  if (!block || typeof block !== 'object') return;
  const obj = block as AstNodeLike;
  const stmts = obj.statements as Array<Record<string, unknown>> | undefined;
  if (!stmts) return;

  for (const stmt of stmts) {
    collectTransitionTargetsFromStatement(stmt, obj, targets);
  }
}

function collectTransitionTargetsFromStatement(
  stmt: Record<string, unknown>,
  diagnosticParent: AstNodeLike,
  targets: Map<string, TransitionTarget[]>
): void {
  if (stmt.__kind === 'ToClause') {
    collectToTarget(stmt, diagnosticParent, targets);
  } else if (stmt.__kind === 'TransitionStatement') {
    const clauses = stmt.clauses as Array<Record<string, unknown>> | undefined;
    if (clauses) {
      for (const clause of clauses) {
        if (clause.__kind === 'ToClause') {
          collectToTarget(clause, diagnosticParent, targets);
        }
      }
    }
  } else if (stmt.__kind === 'IfStatement') {
    const body = stmt.body as Array<Record<string, unknown>> | undefined;
    if (body) {
      for (const s of body)
        collectTransitionTargetsFromStatement(s, diagnosticParent, targets);
    }
    const orelse = stmt.orelse as Array<Record<string, unknown>> | undefined;
    if (orelse) {
      for (const s of orelse)
        collectTransitionTargetsFromStatement(s, diagnosticParent, targets);
    }
  }
}

function collectToTarget(
  toClause: Record<string, unknown>,
  diagnosticParent: AstNodeLike,
  targets: Map<string, TransitionTarget[]>
): void {
  const target = toClause.target;
  if (!target || typeof target !== 'object') return;

  const ref = decomposeAtMemberExpression(target);
  if (!ref) return;

  const targetCst = (target as AstNodeLike).__cst as CstMeta | undefined;
  const range = targetCst?.range ?? (toClause as AstNodeLike).__cst?.range;
  if (!range) return;

  const entry: TransitionTarget = {
    namespace: ref.namespace,
    property: ref.property,
    range,
    diagnosticParent,
  };
  const list = targets.get(ref.namespace);
  if (list) {
    list.push(entry);
  } else {
    targets.set(ref.namespace, [entry]);
  }
}

export function typeMapAnalyzer(): LintPass {
  return new TypeMapAnalyzer();
}
