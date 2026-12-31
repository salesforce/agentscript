/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { LintPass } from '@agentscript/language';
import {
  symbolTableAnalyzer,
  undefinedReferencePass,
  duplicateKeyPass,
  requiredFieldPass,
  singularCollectionPass,
  constraintValidationPass,
  positionIndexPass,
  unreachableCodePass,
  unsupportedConditionalsPass,
  transitionTargetPass,
  emptyBlockPass,
  unusedVariablePass,
  expressionValidationPass,
  spreadContextPass,
  identifierValidationPass,
} from '@agentscript/language';
import { typeMapAnalyzer } from './type-map.js';
import { reasoningActionsAnalyzer } from './reasoning-actions.js';
import { actionIoRule } from './action-io.js';
import {
  actionTypeCheckRule,
  connectedAgentOutputTypeCheckRule,
} from './action-type-check.js';
import { availableWhenTypeCheckRule } from './available-when-type-check.js';
import { functionArgumentTypeCheckRule } from './function-argument-type-check.js';
import { variableDefaultTypeCheckRule } from './variable-default-type-check.js';
import { askForRule } from './ask-for.js';
import {
  setVariablesIoRule,
  collectSetVariablesTargets,
} from './set-variables-io.js';
import { setVariablesChainingRule } from './set-variables-chaining.js';
import { transitionIgnoredStatementsRule } from './transition-ignored-statements.js';
import { setVariablesSetFormRule } from './set-variables-set-form.js';
import { instructionTemplateSyntaxPass } from './instruction-template-syntax.js';
import {
  renderRulesRule,
  renderRuleScopePass,
  renderTargetExemptionPass,
  connectionFormatsAnalyzer,
} from './render-rules.js';
import { agentIqValidationPass } from './agentiq-validation.js';
import { gbaOnlyBlocksPass } from './gba-only-blocks.js';
import { systemInstructionsPass } from './system-instructions.js';
import { onExitHandoffsPass } from './on-exit-handoffs.js';
import { runTargetPass } from './run-target.js';
import { workflowValidationPass } from '../../workflow/lint/index.js';

export {
  typeMapAnalyzer,
  typeMapKey,
  extractActionSignature,
} from './type-map.js';
export type {
  TypeMap,
  VariableTypeInfo,
  ParamInfo,
  OutputParamInfo,
  BooleanField,
  StringField,
  ActionSignature,
  ConnectedAgentInfo,
  ConnectedAgentInputInfo,
  TransitionTarget,
} from './type-map.js';
export {
  reasoningActionsAnalyzer,
  reasoningActionsKey,
} from './reasoning-actions.js';
export type {
  ReasoningActionEntry,
  SetVariablesEntry,
  TransitionEntry,
} from './reasoning-actions.js';
export {
  setVariablesEntriesKey,
  transitionEntriesKey,
} from './reasoning-actions.js';
export {
  connectionFormatsAnalyzer,
  connectionFormatsIndexKey,
} from './render-rules.js';
export { actionIoRule, analyzeActionIo, isRequiredInput } from './action-io.js';
export type { ActionInvocation, ActionIoIssue } from './action-io.js';
export {
  actionTypeCheckRule,
  connectedAgentOutputTypeCheckRule,
} from './action-type-check.js';
export { availableWhenTypeCheckRule } from './available-when-type-check.js';
export {
  functionArgumentTypeCheckRule,
  functionArgumentTypeCheckKey,
} from './function-argument-type-check.js';
export { variableDefaultTypeCheckRule } from './variable-default-type-check.js';
export { askForRule } from './ask-for.js';
export {
  setVariablesIoRule,
  collectSetVariablesTargets,
} from './set-variables-io.js';
export { setVariablesChainingRule } from './set-variables-chaining.js';
export { transitionIgnoredStatementsRule } from './transition-ignored-statements.js';
export { setVariablesSetFormRule } from './set-variables-set-form.js';
export {
  renderRulesRule,
  renderRuleScopePass,
  renderTargetExemptionPass,
  parseFormatRef,
} from './render-rules.js';
export type { ParsedFormatRef } from './render-rules.js';
export { instructionTemplateSyntaxPass } from './instruction-template-syntax.js';
export type { InstructionTemplateSyntaxOptions } from './instruction-template-syntax.js';
export { gbaOnlyBlocksPass } from './gba-only-blocks.js';
export type { GbaOnlyBlocksOptions } from './gba-only-blocks.js';
export {
  systemInstructionsPass,
  validateStatements,
} from './system-instructions.js';
export { onExitHandoffsPass } from './on-exit-handoffs.js';
export {
  runTargetPass,
  runUtilsMessage,
  reasoningOnlyActions,
  type ReasoningOnlyAction,
  RUN_UTILS_CODE,
  SUBAGENT_UNKNOWN_ACTION_CODE,
} from './run-target.js';
export { workflowValidationPass } from '../../workflow/lint/index.js';

/** All AgentScript lint passes in engine execution order. */
export function defaultRules(): LintPass[] {
  return [
    // Base passes
    symbolTableAnalyzer(),
    duplicateKeyPass(),
    requiredFieldPass(),
    workflowValidationPass(),
    singularCollectionPass(),
    constraintValidationPass(),
    positionIndexPass(),
    unreachableCodePass(),
    unsupportedConditionalsPass(),
    transitionTargetPass(),
    emptyBlockPass(),
    unusedVariablePass({
      collectExternallyUsedVariables: store =>
        collectSetVariablesTargets(store),
    }),
    expressionValidationPass(),
    spreadContextPass(),
    identifierValidationPass(),
    agentIqValidationPass(),
    gbaOnlyBlocksPass(),
    systemInstructionsPass(),
    onExitHandoffsPass(),
    runTargetPass(),
    // AgentScript analyzers
    typeMapAnalyzer(),
    reasoningActionsAnalyzer(),
    connectionFormatsAnalyzer(),
    // Must run before undefinedReferencePass — pre-marks `render:` value
    // expressions as validated so their non-referenceable/unknown-property
    // chains don't produce spurious undefined-reference diagnostics.
    renderTargetExemptionPass(),
    // Validation
    undefinedReferencePass(),
    actionIoRule(),
    variableDefaultTypeCheckRule(),
    askForRule(),
    actionTypeCheckRule(),
    connectedAgentOutputTypeCheckRule(),
    availableWhenTypeCheckRule(),
    functionArgumentTypeCheckRule(),
    setVariablesIoRule(),
    setVariablesChainingRule(),
    transitionIgnoredStatementsRule(),
    setVariablesSetFormRule(),
    renderRulesRule(),
    renderRuleScopePass(),
    instructionTemplateSyntaxPass(),
  ];
}
