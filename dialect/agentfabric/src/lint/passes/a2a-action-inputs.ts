/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  CallExpression,
  DictLiteral,
  Identifier,
  MemberExpression,
  ParameterDeclarationNode,
  RunStatement,
  StringLiteral,
  TemplateExpression,
  WithClause,
  decomposeAtMemberExpression,
  extractVariableRef,
  isAstNodeLike,
  isNamedMap,
  storeKey,
} from '@agentscript/language';
import type {
  AstRoot,
  Expression,
  LintPass,
  NamedMap,
  PassStore,
} from '@agentscript/language';
import { Namespace } from '../../constants.js';
import { iterateCollection, normalizeId } from '../../utils.js';
import {
  attachError,
  attachWarning,
  extractStringValue,
} from './rules/shared.js';

type MessageType = 'string' | 'object';

function declaredMessageType(declaration: unknown): MessageType | null {
  if (
    !isAstNodeLike(declaration) ||
    !(declaration.type instanceof Identifier)
  ) {
    return null;
  }
  const type = declaration.type.name.toLowerCase();
  return type === 'string' || type === 'object' ? type : null;
}

function invocationMessageType(
  value: Expression,
  variables: NamedMap<unknown> | undefined
): MessageType | null {
  if (value instanceof StringLiteral || value instanceof TemplateExpression) {
    return 'string';
  }
  if (value instanceof DictLiteral) return 'object';
  if (
    value instanceof CallExpression &&
    value.func instanceof MemberExpression &&
    value.func.object instanceof Identifier &&
    value.func.object.name === 'a2a' &&
    value.func.property === 'message'
  ) {
    return 'object';
  }
  // extractVariableRef matches only a direct @variables.<name> member.
  const variable = extractVariableRef(value);
  return variable === null
    ? null
    : declaredMessageType(variables?.get(variable));
}

interface Invocation {
  actionName: string;
  statements: unknown[];
}

class A2aActionInputsPass implements LintPass {
  readonly id = storeKey('a2a-action-inputs');
  readonly description = 'Diagnoses explicit A2A action inputs';
  private readonly invocations: Invocation[] = [];

  init(): void {
    this.invocations.length = 0;
  }

  enterNode(_key: string, node: unknown): void {
    let target: unknown;
    let statements: unknown[];
    if (node instanceof RunStatement) {
      target = node.target;
      statements = node.body;
    } else if (isAstNodeLike(node) && node.__scope === 'action') {
      target = node.value;
      // Parsed colinear blocks expose their immediate statements directly.
      const body = isAstNodeLike(node.body) ? node.body.statements : undefined;
      const bindingStatements = body ?? node.statements;
      if (!Array.isArray(bindingStatements)) return;
      statements = bindingStatements;
    } else {
      return;
    }

    const ref = decomposeAtMemberExpression(target);
    if (ref?.namespace === Namespace.Actions) {
      this.invocations.push({
        actionName: normalizeId(ref.property),
        statements,
      });
    }
  }

  finalize(_store: PassStore, root: AstRoot): void {
    const actionDefs = new Map<string, Record<string, unknown>>();
    for (const [name, action] of iterateCollection(root.actions)) {
      actionDefs.set(normalizeId(name), action);
      if (extractStringValue(action.kind) !== 'a2a:send_message') continue;
      for (const [name, declaration] of iterateCollection(action.inputs)) {
        if (!(declaration instanceof ParameterDeclarationNode)) continue;
        if (name === 'message') {
          attachWarning(
            declaration,
            "Remove the 'message' input declaration; this input is already implicit for A2A actions." +
              (declaredMessageType(declaration)
                ? " An a2a.message object is expected; bind it with 'with message' instead of declaring its type."
                : ''),
            'a2a-implicit-input-definition'
          );
        } else if (name !== 'http_headers') {
          attachError(
            declaration,
            'a2a action does not support input field definitions',
            'a2a-unsupported-input-definition'
          );
        }
      }
    }

    const variables = isNamedMap(root.variables) ? root.variables : undefined;
    for (const { actionName, statements } of this.invocations) {
      const action = actionDefs.get(actionName);
      if (extractStringValue(action?.kind) !== 'a2a:send_message') continue;
      if (!isNamedMap(action?.inputs)) continue;
      const declaredType = declaredMessageType(action.inputs.get('message'));
      if (!declaredType) continue;

      for (const statement of statements) {
        if (
          !(statement instanceof WithClause) ||
          statement.param !== 'message'
        ) {
          continue;
        }
        const actualType = invocationMessageType(statement.value, variables);
        if (!actualType || actualType === declaredType) continue;
        attachError(
          statement.value,
          `Message type defined as '${declaredType}', but this invocation uses '${actualType}'; remove the action input definition for 'message' to avoid behavioral issues with action`,
          'a2a-message-input-type-mismatch'
        );
      }
    }
  }
}

export function a2aActionInputsPass(): LintPass {
  return new A2aActionInputsPass();
}
