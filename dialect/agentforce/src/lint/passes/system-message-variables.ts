/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Validates that system message templates only reference variables that are
 * available at the relevant runtime point.
 *
 * In addition to `linked` variables, variables with `visibility: External` are
 * populated from the external session context before system messages render,
 * so they are allowed in both `welcome` and `error` messages. In a
 * `welcome: ->` block the `if` conditions are checked too, since they are
 * evaluated when the welcome renders.
 *
 * A `welcome: ->` block is shown before anything runs, so it only allows
 * message text and if/else, and its conditions can only use values known when
 * the session starts. A welcome block with an `if` can't use jinja tags
 * (`{% ... %}`) in its text, since that would be a second, unchecked way to
 * branch. Other welcomes keep them. The compiler reports the same errors.
 *
 * Diagnostics: system-message-mutable-variable, unsupported-welcome-condition,
 *              unsupported-welcome-statement, unsupported-welcome-jinja-tag
 */

import type {
  AstRoot,
  AstNodeLike,
  LintPass,
  PassStore,
  Statement,
} from '@agentscript/language';
import {
  AtIdentifier,
  IfStatement,
  StringLiteral,
  SubscriptExpression,
  TemplateText,
  isAstNodeLike,
  storeKey,
  decomposeAtMemberExpression,
  attachDiagnostic,
  lintDiagnostic,
  diagnosticTarget,
  walkAstExpressions,
} from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';
import { typeMapKey } from '@agentscript/agentscript-dialect';
import type { TypeMap } from '@agentscript/agentscript-dialect';

/**
 * Collects `@variables.X` references anywhere in the message: interpolations
 * in plain text, and both the conditions and text of a `welcome: ->` block.
 */
function extractVariableRefs(
  messageValue: unknown
): Array<{ name: string; node: AstNodeLike }> {
  const refs: Array<{ name: string; node: AstNodeLike }> = [];
  walkAstExpressions(messageValue, expr => {
    const decomposed = decomposeAtMemberExpression(expr);
    if (decomposed?.namespace === 'variables') {
      refs.push({ name: decomposed.property, node: expr });
    }
  });
  return refs;
}

function isExternal(visibility: string | undefined): boolean {
  return visibility === 'External' || visibility === 'external';
}

function checkMessage(
  messageValue: unknown,
  messageType: 'welcome' | 'error',
  typeMap: TypeMap
): void {
  for (const { name, node } of extractVariableRefs(messageValue)) {
    const info = typeMap.variables.get(name);
    if (!info) continue;
    if (info.modifier === 'linked') continue;
    if (isExternal(info.visibility)) continue;

    const cst = node.__cst as CstMeta | undefined;
    if (!cst) continue;

    attachDiagnostic(
      node,
      lintDiagnostic(
        cst.range,
        `Variable '${name}' is ${info.modifier ?? 'unmodified'} and cannot be used in ${messageType} messages. Only linked variables and variables with visibility: External are available at runtime.`,
        DiagnosticSeverity.Error,
        'system-message-mutable-variable',
        { target: diagnosticTarget('variable', name) }
      )
    );
  }
}

/** System variables that are set before the welcome renders. */
const WELCOME_SYSTEM_VARIABLES = new Set([
  'current_connection',
  'current_modality',
]);

export const UNSUPPORTED_WELCOME_STATEMENT_MESSAGE =
  'Welcome messages only support message text and if/else conditionals.';

export const UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE =
  'Use `if @...:` for conditions in the welcome, not jinja `{% %}` tags.';

export function unsupportedWelcomeConditionMessage(reference: string): string {
  return `'${reference}' isn't available when the welcome message is shown. Welcome conditions can use @variables, @system_variables.current_connection, and @system_variables.current_modality.`;
}

/**
 * Finds the references in a welcome condition that aren't known when the
 * session starts. Both `@ns.name` and `@ns["name"]` forms are checked.
 * `reference` is the reference as written, for the error message.
 */
export function findUnsupportedWelcomeReferences(
  condition: unknown
): Array<{ reference: string; node: AstNodeLike }> {
  const found: Array<{ reference: string; node: AstNodeLike }> = [];
  walkAstExpressions(condition, expr => {
    const ref = welcomeConditionReference(expr);
    if (!ref || ref.namespace === 'variables') return;
    if (
      ref.namespace === 'system_variables' &&
      ref.property !== undefined &&
      WELCOME_SYSTEM_VARIABLES.has(ref.property)
    ) {
      return;
    }
    found.push({ reference: ref.reference, node: expr });
  });
  return found;
}

function welcomeConditionReference(
  expr: AstNodeLike
): { namespace: string; property?: string; reference: string } | null {
  if (expr instanceof SubscriptExpression) {
    if (!(expr.object instanceof AtIdentifier)) return null;
    const namespace = expr.object.name;
    if (expr.index instanceof StringLiteral) {
      const property = expr.index.value;
      return {
        namespace,
        property,
        reference: `@${namespace}[${JSON.stringify(property)}]`,
      };
    }
    return { namespace, reference: `@${namespace}[...]` };
  }
  const ref = decomposeAtMemberExpression(expr);
  if (!ref) return null;
  return { ...ref, reference: `@${ref.namespace}.${ref.property}` };
}

/** Text and if/else are the only statements a welcome block allows. */
function findUnsupportedWelcomeStatements(
  statements: readonly Statement[]
): Statement[] {
  const found: Statement[] = [];
  for (const statement of statements) {
    if (statement.__kind === 'Template') continue;
    if (statement instanceof IfStatement) {
      found.push(...findUnsupportedWelcomeStatements(statement.body));
      found.push(...findUnsupportedWelcomeStatements(statement.orelse));
      continue;
    }
    found.push(statement);
  }
  return found;
}

function welcomeStatements(welcome: unknown): Statement[] | undefined {
  if (
    isAstNodeLike(welcome) &&
    welcome.__kind === 'ProcedureValue' &&
    Array.isArray(welcome.statements)
  ) {
    return welcome.statements as Statement[];
  }
  return undefined;
}

function collectIfStatements(
  statements: readonly Statement[],
  found: IfStatement[] = []
): IfStatement[] {
  for (const statement of statements) {
    if (!(statement instanceof IfStatement)) continue;
    found.push(statement);
    collectIfStatements(statement.body, found);
    collectIfStatements(statement.orelse, found);
  }
  return found;
}

/**
 * In a welcome block with an `if`, the `|` lines whose text has a jinja tag
 * (`{% ... %}`), including lines inside the branches.
 */
export function findWelcomeJinjaTagLines(
  statements: readonly Statement[]
): Statement[] {
  if (collectIfStatements(statements).length === 0) return [];
  return collectTextLines(statements).filter(hasJinjaTag);
}

function collectTextLines(
  statements: readonly Statement[],
  found: Statement[] = []
): Statement[] {
  for (const statement of statements) {
    if (statement instanceof IfStatement) {
      collectTextLines(statement.body, found);
      collectTextLines(statement.orelse, found);
    } else if (statement.__kind === 'Template') {
      found.push(statement);
    }
  }
  return found;
}

function hasJinjaTag(statement: Statement): boolean {
  return (
    'parts' in statement &&
    Array.isArray(statement.parts) &&
    statement.parts.some(
      part => part instanceof TemplateText && part.value.includes('{%')
    )
  );
}

function checkWelcomeBlock(welcome: unknown): void {
  const statements = welcomeStatements(welcome);
  if (!statements) return;

  for (const statement of findUnsupportedWelcomeStatements(statements)) {
    const range = statement.__cst?.range;
    if (!range || !isAstNodeLike(statement)) continue;
    attachDiagnostic(
      statement,
      lintDiagnostic(
        range,
        UNSUPPORTED_WELCOME_STATEMENT_MESSAGE,
        DiagnosticSeverity.Error,
        'unsupported-welcome-statement'
      )
    );
  }

  for (const line of findWelcomeJinjaTagLines(statements)) {
    const range = line.__cst?.range;
    if (!range || !isAstNodeLike(line)) continue;
    attachDiagnostic(
      line,
      lintDiagnostic(
        range,
        UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE,
        DiagnosticSeverity.Error,
        'unsupported-welcome-jinja-tag'
      )
    );
  }

  for (const ifStatement of collectIfStatements(statements)) {
    for (const { reference, node } of findUnsupportedWelcomeReferences(
      ifStatement.condition
    )) {
      const range = node.__cst?.range;
      if (!range) continue;
      attachDiagnostic(
        node,
        lintDiagnostic(
          range,
          unsupportedWelcomeConditionMessage(reference),
          DiagnosticSeverity.Error,
          'unsupported-welcome-condition'
        )
      );
    }
  }
}

class SystemMessageVariablesPass implements LintPass {
  readonly id = storeKey('system-message-variables');
  readonly description =
    'Validates that system message templates only reference linked variables, and that welcome blocks only use text and session-start conditions';
  readonly requires = [typeMapKey];

  run(store: PassStore, root: AstRoot): void {
    const system = root.system as AstNodeLike | undefined;
    if (!system) return;

    const messages = system.messages as AstNodeLike | undefined;
    if (!messages) return;

    checkWelcomeBlock(messages.welcome);

    const typeMap = store.get(typeMapKey);
    if (!typeMap) return;

    checkMessage(messages.welcome, 'welcome', typeMap);
    checkMessage(messages.error, 'error', typeMap);
  }
}

export function systemMessageVariablesRule(): LintPass {
  return new SystemMessageVariablesPass();
}
