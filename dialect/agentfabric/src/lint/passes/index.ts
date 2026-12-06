/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { LintPass } from '@agentscript/language';
import {
  symbolTableAnalyzer,
  duplicateKeyPass,
  requiredFieldPass,
  singularCollectionPass,
  constraintValidationPass,
  positionIndexPass,
  unreachableCodePass,
  emptyBlockPass,
  expressionValidationPass,
  spreadContextPass,
  unusedVariablePass,
} from '@agentscript/language';
import { undefinedReferencePass } from './rules/undefined-reference.js';
import { agentFabricSemanticPass } from './agentfabric-semantic.js';
import { actionHttpHeadersPass } from './action-http-headers.js';
import { a2aActionInputsPass } from './a2a-action-inputs.js';
import { strictSchemaValidationPass } from './strict-schema-validation.js';
import { suppressActionsNamespaceUndefinedReferencePass } from './suppress-tools-namespace-undefined-reference.js';
import { spreadOperandTypePass } from './spread-operand-type.js';
import { unusedNodePass } from './rules/unused-node.js';
import type { ExpressionValidationOptions } from '@agentscript/language/lint';
import { AgentFabricSchemaInfo } from '../../schema.js';

const expressionOptions: ExpressionValidationOptions = {
  functions: new Set([
    'len',
    'max',
    'min',
    'uuid',
    'now',
    'strip',
    'startswith',
    'endswith',
    'abs',
    'round',
    'sum',
    'parse_json',
    'capitalize',
    'join',
    'split',
    'splitlines',
  ]),
  namespacedFunctions: AgentFabricSchemaInfo.namespacedFunctions,
};

/** All AgentFabric lint passes in engine execution order. */
export function defaultRules(): LintPass[] {
  return [
    // Base passes from @agentscript/language
    symbolTableAnalyzer(),
    duplicateKeyPass(),
    requiredFieldPass(),
    singularCollectionPass(),
    constraintValidationPass(),
    positionIndexPass(),
    unreachableCodePass(),
    unusedVariablePass(),
    emptyBlockPass(),
    expressionValidationPass(expressionOptions),
    spreadContextPass(),
    spreadOperandTypePass(),
    agentFabricSemanticPass(),
    actionHttpHeadersPass(),
    a2aActionInputsPass(),
    unusedNodePass(),
    strictSchemaValidationPass(),
    // Validation
    undefinedReferencePass(),
    suppressActionsNamespaceUndefinedReferencePass(),
  ];
}
