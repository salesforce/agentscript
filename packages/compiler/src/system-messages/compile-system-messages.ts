/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { IfStatement } from '@agentscript/language';
import {
  UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE,
  UNSUPPORTED_WELCOME_STATEMENT_MESSAGE,
  findWelcomeJinjaTagLines,
  findUnsupportedWelcomeReferences,
  unsupportedWelcomeConditionMessage,
} from '@agentscript/agentforce-dialect';
import type { Statement, TemplatePart } from '@agentscript/language';
import type { CompilerContext } from '../compiler-context.js';
import type { SystemMessage, SystemMessagePart } from '../types.js';
import type { ParsedSystem } from '../parsed-types.js';
import { compileExpression } from '../expressions/compile-expression.js';
import {
  compileTemplate,
  compileTemplateValue,
} from '../expressions/compile-template.js';
import { extractSourcedString, getCstRange } from '../ast-helpers.js';
import { extractProcedureStatements } from '../nodes/compile-system-instructions.js';
import type { Sourceable, Sourced } from '../sourced.js';

/**
 * Compile system messages (welcome, error) from the system block.
 */
export function compileSystemMessages(
  systemBlock: ParsedSystem | undefined,
  ctx: CompilerContext
): SystemMessage[] {
  if (!systemBlock) return [];

  const messages = systemBlock.messages;
  if (!messages) return [];

  const result: SystemMessage[] = [];

  // Welcome message
  const welcome = messages.welcome;
  if (welcome) {
    const systemMsg = compileWelcome(welcome, ctx);
    if (systemMsg) result.push(systemMsg);
  }

  // Error message
  const error = messages.error;
  if (error) {
    const msg = compileMessageValue(error, ctx);
    // Use !== undefined to preserve explicitly empty strings (error: "")
    if (msg !== undefined) {
      const systemMsg: Sourceable<SystemMessage> = {
        message: msg,
        message_type: 'Error',
      };
      result.push(systemMsg as SystemMessage);
    }
  }

  return result;
}

/**
 * Serialize system messages to JSON string for additional_parameters.
 */
export function serializeSystemMessagesForAdditionalParams(
  systemMessages: SystemMessage[]
): string | undefined {
  if (systemMessages.length === 0) return undefined;

  // Match Python json.dumps(separators=(', ', ': '))
  // JSON.stringify doesn't support custom separators, so we build manually.
  // A welcome with parts leaves out its null message, like agent-dsl's
  // graph metadata converter, which drops null fields.
  const entries = systemMessages.map(m => {
    const typeEsc = JSON.stringify(m.message_type);
    if (m.parts) {
      return `{"messageType": ${typeEsc}, "parts": [${m.parts.map(serializePart).join(', ')}]}`;
    }
    return `{"message": ${JSON.stringify(m.message)}, "messageType": ${typeEsc}}`;
  });
  return `[${entries.join(', ')}]`;
}

function serializePart(part: SystemMessagePart): string {
  const msgEsc = JSON.stringify(part.message);
  if (part.enabled == null) return `{"message": ${msgEsc}}`;
  return `{"message": ${msgEsc}, "enabled": ${JSON.stringify(part.enabled)}}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function compileMessageValue(
  value: unknown,
  ctx: CompilerContext
): string | Sourced<string> | undefined {
  // Template with parts — must check before extractSourcedString which
  // would return the raw .content string without compiling interpolations
  if (value && typeof value === 'object' && 'parts' in value) {
    const parts = (value as { parts: TemplatePart[] }).parts;
    return compileTemplate(parts, ctx, { isSystemMessage: true });
  }

  // Plain string
  const str = extractSourcedString(value);
  if (str !== undefined) return str;

  return undefined;
}

// ---------------------------------------------------------------------------
// Welcome
// ---------------------------------------------------------------------------

/**
 * Compile the welcome message. A string compiles to `message`. A
 * `welcome: ->` block with if / else if / else compiles to `parts`: one part
 * per branch, gated by `enabled`, and one per run of text outside any branch.
 * The runtime checks each `enabled` when the session starts and joins the
 * text of the enabled parts with newlines:
 *
 *   welcome: ->
 *       if @system_variables.current_modality == "voice":
 *           | Thanks for calling.
 *       else:
 *           | Hi {!@variables.name}!
 *
 * compiles to
 *
 *   parts:
 *     - message: "Thanks for calling."
 *       enabled: 'system.current_modality == "voice"'
 *     - message: "Hi {!$Context.name}!"
 *       enabled: 'not (system.current_modality == "voice")'
 *
 * The conditions are written into `enabled` the way other if/else blocks
 * write their branch gates, with the condition itself in place of a
 * condition slot: nothing runs before the welcome to fill a slot.
 */
function compileWelcome(
  value: unknown,
  ctx: CompilerContext
): SystemMessage | undefined {
  const statements = extractProcedureStatements(value);
  if (!statements) {
    const msg = compileMessageValue(value, ctx);
    // Use !== undefined to preserve explicitly empty strings (welcome: "")
    if (msg === undefined) return undefined;
    const systemMsg: Sourceable<SystemMessage> = {
      message: msg,
      message_type: 'Welcome',
    };
    return systemMsg as SystemMessage;
  }

  const statementsValid = validateWelcomeStatements(statements, ctx);
  const jinjaTagsValid = validateWelcomeJinjaTags(statements, ctx);
  if (!statementsValid || !jinjaTagsValid) return undefined;

  const parts: SystemMessagePart[] = [];
  compileWelcomeStatements(statements, [], ctx, parts);

  // A block with no if/else is a plain welcome.
  if (parts.every(part => part.enabled === undefined)) {
    return {
      message: parts.map(part => part.message).join('\n'),
      message_type: 'Welcome',
    };
  }
  return { message_type: 'Welcome', parts };
}

/**
 * A welcome is shown before anything runs, so only message text and if/else
 * are allowed. Nested ifs aren't supported, as elsewhere in AgentScript.
 */
function validateWelcomeStatements(
  statements: readonly Statement[],
  ctx: CompilerContext,
  insideConditional = false
): boolean {
  let valid = true;
  for (const statement of statements) {
    if (statement.__kind === 'Template') continue;
    if (statement instanceof IfStatement) {
      valid = validateWelcomeCondition(statement, ctx) && valid;
      if (insideConditional && !isElseIf(statement)) {
        ctx.error(
          "AgentScript does not support nested 'if' statements. Combine conditions with 'and'/'or', or restructure the logic.",
          getCstRange(statement),
          'unsupported-nested-if'
        );
        valid = false;
      }
      valid = validateWelcomeStatements(statement.body, ctx, true) && valid;
      valid = validateWelcomeStatements(statement.orelse, ctx, true) && valid;
      continue;
    }

    ctx.error(
      UNSUPPORTED_WELCOME_STATEMENT_MESSAGE,
      getCstRange(statement),
      'unsupported-welcome-statement'
    );
    valid = false;
  }
  return valid;
}

/**
 * A welcome condition is checked when the session starts, so it can only
 * reference variables and the system variables known at that point. Lint
 * reports the same error.
 */
function validateWelcomeCondition(
  statement: IfStatement,
  ctx: CompilerContext
): boolean {
  const unsupported = findUnsupportedWelcomeReferences(statement.condition);
  for (const { reference, node } of unsupported) {
    ctx.error(
      unsupportedWelcomeConditionMessage(reference),
      getCstRange(node),
      'unsupported-welcome-condition'
    );
  }
  return unsupported.length === 0;
}

/**
 * A welcome block with an `if` can't use jinja tags (`{% ... %}`) in its
 * text, since that would be a second, unchecked way to branch. Lint reports
 * the same error.
 */
function validateWelcomeJinjaTags(
  statements: readonly Statement[],
  ctx: CompilerContext
): boolean {
  const lines = findWelcomeJinjaTagLines(statements);
  for (const line of lines) {
    ctx.error(
      UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE,
      getCstRange(line),
      'unsupported-welcome-jinja-tag'
    );
  }
  return lines.length === 0;
}

function isElseIf(statement: IfStatement): boolean {
  return statement.__cst?.node?.type === 'else_if_clause';
}

/**
 * Append the parts for `statements` to `parts`. `gate` holds the conditions
 * that must hold to reach them: the `if` conditions, and `not (...)` of the
 * earlier conditions for an `else if` or `else`. Consecutive text lines under
 * the same gate are one part.
 */
function compileWelcomeStatements(
  statements: readonly Statement[],
  gate: readonly string[],
  ctx: CompilerContext,
  parts: SystemMessagePart[]
): void {
  const lines: string[] = [];
  const flush = () => {
    if (lines.length === 0) return;
    const part: SystemMessagePart = { message: lines.join('\n') };
    if (gate.length > 0) part.enabled = joinGate(gate);
    parts.push(part);
    lines.length = 0;
  };

  for (const statement of statements) {
    if (statement instanceof IfStatement) {
      flush();
      const condition = compileExpression(statement.condition, ctx, {
        expressionContext: "'if' condition",
      });
      compileWelcomeStatements(
        statement.body,
        [...gate, condition],
        ctx,
        parts
      );
      compileWelcomeStatements(
        statement.orelse,
        [...gate, `not (${condition})`],
        ctx,
        parts
      );
      continue;
    }
    lines.push(compileTemplateValue(statement, ctx, { isSystemMessage: true }));
  }
  flush();
}

/** Combine gate conditions the way the directive condition stack does. */
function joinGate(gate: readonly string[]): string {
  if (gate.length === 1) return gate[0];
  return gate.map(c => `(${c})`).join(' and ');
}
