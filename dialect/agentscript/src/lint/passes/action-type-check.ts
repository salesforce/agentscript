/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Action type checking — validates type compatibility between `with` clause
 * values and input parameter types, and `set` clause targets and output types.
 *
 * Conservative: skips checks when types can't be resolved.
 * Diagnostic: type-mismatch (Warning severity)
 */

import type { AstNodeLike, LintPass } from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';
import {
  defineRule,
  each,
  typeMismatchDiagnostic,
  attachDiagnostic,
  lintDiagnostic,
  LINT_SOURCE,
  extractOutputRef,
  extractVariableRef,
  inferExpressionType,
  numberLiteralFitsType,
  resolveGlobalMemberType,
  schemaContextKey,
  DiagnosticSeverity,
} from '@agentscript/language';
import { reasoningActionsKey } from './reasoning-actions.js';
import { outputDeclarationType, scriptOutputType } from '../../output-types.js';
import {
  typeMapKey,
  type OutputParamInfo,
  type VariableTypeInfo,
} from './type-map.js';

/**
 * Output spellings that compile to the same type. `datetime` and `timestamp`
 * both become `timestamp`. The alias applies inside `list[...]` too.
 */
function canonicalOutputType(type: string): string {
  const normalized = type.toLowerCase().replace(/\s+/g, '');
  const listPrefix = 'list[';
  const isList = normalized.startsWith(listPrefix) && normalized.endsWith(']');
  const scalar = isList ? normalized.slice(listPrefix.length, -1) : normalized;
  const canonical = scalar === 'datetime' ? 'timestamp' : scalar;
  return isList ? `list[${canonical}]` : canonical;
}

/** Case-insensitive type compatibility. "object" is a wildcard. */
function typesCompatible(expected: string, actual: string): boolean {
  const e = expected.toLowerCase();
  const a = actual.toLowerCase();
  if (e === a) return true;
  if (e === 'object' || a === 'object') return true;
  return false;
}

export function actionTypeCheckRule(): LintPass {
  return defineRule({
    id: 'action-type-check',
    description:
      'Validates type compatibility in with/set clauses against action parameter types',
    deps: {
      typeMap: typeMapKey,
      schemaCtx: schemaContextKey,
      entry: each(reasoningActionsKey),
    },

    run({ typeMap, schemaCtx, entry }) {
      const { sig, statements } = entry;
      if (!statements) return;

      const resolveVar = (name: string) =>
        typeMap.variables.get(name)?.type ?? null;

      const resolvedGlobalMember = (
        namespace: string,
        path: readonly string[]
      ) => resolveGlobalMemberType(schemaCtx, namespace, path) ?? null;

      for (const stmt of statements) {
        if (stmt.__kind === 'WithClause') {
          const param = stmt.param as string;
          if (!param) continue;

          const inputInfo = sig.inputs.get(param);
          if (!inputInfo) continue;

          const actualType = inferExpressionType(
            stmt.value,
            resolveVar,
            resolvedGlobalMember
          );
          if (!actualType) continue;

          if (
            !typesCompatible(inputInfo.type, actualType) &&
            !(
              actualType === 'number' &&
              numberLiteralFitsType(inputInfo.type, stmt.value)
            )
          ) {
            const cst = stmt.__cst as CstMeta | undefined;
            if (cst) {
              const diag = typeMismatchDiagnostic(
                cst.range,
                `Type mismatch: input '${param}' expects '${inputInfo.type}' but got '${actualType}'`,
                inputInfo.type,
                actualType,
                LINT_SOURCE
              );
              diag.severity = DiagnosticSeverity.Warning;
              attachDiagnostic(stmt, diag);
            }
          }
        }

        if (stmt.__kind === 'SetClause') {
          checkOutputAssignment(
            stmt as AstNodeLike,
            sig.outputs,
            typeMap.variables
          );
        }
      }
    },
  });
}

/**
 * `after_response` sets are not reasoning-action clauses, so they are not
 * covered by {@link actionTypeCheckRule}. Check them against the connected
 * agent's own `outputs:` line, and reject an output type the compiler will
 * not emit.
 */
export function connectedAgentOutputTypeCheckRule(): LintPass {
  return defineRule({
    id: 'connected-agent-output-type-check',
    description:
      'Validates connected-agent output types and after_response set targets',
    deps: {
      typeMap: typeMapKey,
    },

    run({ typeMap }) {
      for (const info of typeMap.connectedAgents.values()) {
        for (const [name, decl] of info.outputDeclarations) {
          reportOutputDeclaration(name, decl);
        }
        if (!info.afterResponse) continue;
        checkOutputAssignments(
          info.afterResponse,
          info.outputs,
          typeMap.variables
        );
      }
    },
  });
}

function reportOutputDeclaration(name: string, decl: AstNodeLike): void {
  const type = decl.type as unknown;
  if (type == null) return;

  const range = (decl.__cst as CstMeta | undefined)?.range;
  if (!range) return;

  const resolved = outputDeclarationType(type);
  if (!resolved) {
    attachDiagnostic(
      decl,
      lintDiagnostic(
        range,
        `Output '${name}' is missing a type`,
        DiagnosticSeverity.Error,
        'connected-agent-output-missing-type'
      )
    );
    return;
  }

  if (scriptOutputType(resolved.scalar)) return;

  attachDiagnostic(
    decl,
    lintDiagnostic(
      range,
      `Unsupported output variable type: '${resolved.scalar}' for output '${name}'`,
      DiagnosticSeverity.Error,
      'connected-agent-output-unsupported-type'
    )
  );
}

function checkOutputAssignments(
  statements: readonly unknown[],
  outputs: Map<string, OutputParamInfo>,
  variables: Map<string, VariableTypeInfo>
): void {
  for (const stmt of statements) {
    if (!stmt || typeof stmt !== 'object') continue;
    const node = stmt as AstNodeLike;
    if (node.__kind === 'SetClause') {
      checkOutputAssignment(node, outputs, variables);
    } else if (node.__kind === 'IfStatement') {
      const body = node.body;
      const orelse = node.orelse;
      if (Array.isArray(body)) checkOutputAssignments(body, outputs, variables);
      if (Array.isArray(orelse))
        checkOutputAssignments(orelse, outputs, variables);
    }
  }
}

function checkOutputAssignment(
  stmt: AstNodeLike,
  outputs: Map<string, OutputParamInfo>,
  variables: Map<string, VariableTypeInfo>
): void {
  const outputRef = extractOutputRef(stmt.value);
  if (!outputRef) return;

  const outputInfo = outputs.get(outputRef.name);
  if (!outputInfo) return;

  const targetVarName = extractVariableRef(stmt.target);
  if (!targetVarName) return;

  const targetType = variables.get(targetVarName)?.type;
  if (
    targetType &&
    !typesCompatible(
      canonicalOutputType(targetType),
      canonicalOutputType(outputInfo.type)
    )
  ) {
    const cst = stmt.__cst as CstMeta | undefined;
    if (cst) {
      const diag = typeMismatchDiagnostic(
        cst.range,
        `Type mismatch: output '${outputRef.name}' is '${outputInfo.type}' but target '@variables.${targetVarName}' expects '${targetType}'`,
        targetType,
        outputInfo.type,
        LINT_SOURCE
      );
      diag.severity = DiagnosticSeverity.Warning;
      attachDiagnostic(stmt, diag);
    }
  }
}
