/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { Expression, Statement } from '@agentscript/language';
import {
  MemberExpression,
  AtIdentifier,
  Identifier,
  SetClause,
  WithClause,
  Ellipsis,
  AvailableWhen,
  TransitionStatement,
  ToClause,
  RunStatement,
} from '@agentscript/language';
import type { CompilerContext } from '../compiler-context.js';
import type { Tool, StateUpdate } from '../types.js';
import type { ParsedTool } from '../parsed-types.js';
import { STATE_UPDATE_ACTION } from '../constants.js';
import { compileExpression } from '../expressions/compile-expression.js';
import { extractSourcedString } from '../ast-helpers.js';
import type { Sourceable } from '../sourced.js';
import { stateVariableInputParameter } from '../variables/variable-utils.js';

/**
 * Compile a @utils.setVariables reasoning action.
 *
 * Creates a Tool that updates state variables.
 * - `with param=value` → state_updates (direct assignment)
 * - `with param=...` → llm_inputs + state_updates (LLM-filled)
 * - `set @variables.x = value` → state_updates
 */
export function compileSetVariables(
  name: string,
  actionDef: ParsedTool,
  body: Statement[],
  ctx: CompilerContext
): Tool {
  const alias = extractSourcedString(actionDef.label);
  const description = extractSourcedString(actionDef.description);

  const llmInputs: string[] = [];
  const stateUpdates: StateUpdate[] = [];
  let hasWithClauses = false;
  let enabledCondition: string | undefined;

  for (const stmt of body) {
    if (stmt instanceof WithClause) {
      hasWithClauses = true;
      if (stmt.value instanceof Ellipsis) {
        // LLM-filled input: with param=...
        llmInputs.push(stmt.param);
        // Capture the LLM result as a state_update
        stateUpdates.push({ [stmt.param]: `result.${stmt.param}` });
      } else {
        // Direct assignment: with param=value → state_update
        const compiledValue = compileExpression(stmt.value, ctx, {
          expressionContext: "'with' clause",
        });
        stateUpdates.push({ [stmt.param]: compiledValue });
      }
    } else if (stmt instanceof SetClause) {
      const varName = extractVariableName(stmt.target, ctx);
      if (varName && stmt.value instanceof Ellipsis) {
        // Safety net mirroring the `set-variables-set-ellipsis` lint rule for
        // callers of raw `compile()`, which skips lint: `...` would otherwise
        // be assigned as the literal string "...".
        ctx.error(
          `'...' can only be used in a 'with' clause. Use 'with ${varName} = ...' instead.`,
          stmt.__cst?.range
        );
      } else if (varName) {
        const compiledValue = compileExpression(stmt.value, ctx, {
          expressionContext: "'set' clause",
        });
        stateUpdates.push({ [varName]: compiledValue });
      }
    } else if (stmt instanceof AvailableWhen) {
      // encountering the `available when` cluase again will throw a warning for now
      if (enabledCondition !== undefined) {
        ctx.warning(
          'Multiple "available when" clauses on @utils.setVariables; only the last one is applied.',
          stmt.__cst?.range
        );
      }
      enabledCondition = compileExpression(stmt.condition, ctx, {
        expressionContext: "'available when' clause",
      });
    }
  }

  // Validate that setVariables actions do not have transitions or follow-up actions
  for (const stmt of body) {
    const prohibitedType =
      stmt instanceof TransitionStatement
        ? 'transition to'
        : stmt instanceof ToClause
          ? 'to'
          : stmt instanceof RunStatement
            ? 'run'
            : undefined;

    if (prohibitedType) {
      ctx.error(
        `Actions using @utils.setVariables cannot have transitions or follow-up actions. The '${prohibitedType}' after this utils action will be ignored at runtime.`,
        stmt.__cst?.range
      );
    }
  }

  const tool: Sourceable<Tool> = {
    type: 'action',
    target: STATE_UPDATE_ACTION,
    state_updates: stateUpdates,
    name: alias ?? name,
  };

  if (description !== undefined) {
    tool.description = description;
  }

  if (enabledCondition) {
    tool.enabled = enabledCondition;
  }

  // When the tool has with-clauses, emit the full tool structure
  if (hasWithClauses) {
    tool.bound_inputs = {};
    tool.llm_inputs = llmInputs;
    tool.input_parameters = llmInputs.map(inputName =>
      stateVariableInputParameter(inputName, ctx.stateVariables)
    );
  }

  return tool as Tool;
}

function extractVariableName(
  expr: Expression,
  ctx: CompilerContext
): string | undefined {
  if (expr instanceof MemberExpression) {
    if (
      expr.object instanceof AtIdentifier &&
      expr.object.name === 'variables'
    ) {
      return expr.property;
    }
  }
  if (expr instanceof Identifier) {
    return expr.name;
  }
  ctx.error('Cannot resolve variable name', expr.__cst?.range);
  return undefined;
}
