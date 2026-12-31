/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { AstNodeLike, LintPass } from '@agentscript/language';
import {
  unusedVariablePass,
  decomposeAtMemberExpression,
} from '@agentscript/language';
import {
  defaultRules as agentscriptRules,
  collectSetVariablesTargets,
  gbaOnlyBlocksPass,
  instructionTemplateSyntaxPass,
} from '@agentscript/agentscript-dialect';

/**
 * Variables the Agentforce runtime reads by name from the messaging session,
 * even when the script never references them. Each entry pins the name to its
 * required `source:` binding so a custom variable that happens to share a name
 * (e.g. a `mutable` `ContactId`) does not get the runtime-required message.
 */
const REQUIRED_PLATFORM_VARIABLE_SOURCES: ReadonlyMap<string, string> = new Map(
  [
    ['EndUserId', '@MessagingSession.MessagingEndUserId'],
    ['ChannelType', '@MessagingSession.ChannelType'],
    ['RoutableId', '@MessagingSession.Id'],
    ['EndUserLanguage', '@MessagingSession.EndUserLanguage'],
    ['ContactId', '@MessagingEndUser.ContactId'],
  ]
);

/** Returns `@Namespace.Property` for a variable's `source:`, or undefined. */
function readSourceBinding(decl: AstNodeLike): string | undefined {
  const properties = decl.properties as Record<string, unknown> | undefined;
  const source = properties?.['source'];
  if (!source) return undefined;
  const decomposed = decomposeAtMemberExpression(source);
  if (!decomposed) return undefined;
  return `@${decomposed.namespace}.${decomposed.property}`;
}

export { actionTargetSchemeRule } from './action-target.js';
export { executionModeRule } from './execution-mode.js';
export { skillTargetSchemeRule } from './skill-target.js';
export { memoryPromptTargetSchemeRule } from './memory-prompt-target.js';
export {
  hyperclassifierExtractor,
  hyperclassifierConstraintsRule,
} from './hyperclassifier.js';
export { connectionValidationRule } from './connection-validation.js';
export {
  responseFormatShapeAnalyzer,
  responseFormatShapeIndexKey,
  connectionInputsIndexKey,
} from './response-format-shape.js';
export { renderWithBindingsRule } from './render-with-bindings.js';
export { a2uiValidationRule } from './a2ui-validation.js';
export { connectionCapabilitiesRule } from './connection-capabilities.js';
export type {
  RenderInputInfo,
  RenderInputConstraints,
  ResponseFormatInfo,
  ResponseFormatShapeIndex,
  ConnectionInputsIndex,
} from './response-format-shape.js';
export { systemMessageVariablesRule } from './system-message-variables.js';
export {
  boundInputsRule,
  isSimpleVariableReference,
  connectedAgentTargetPass,
  templateReferenceValidationPass,
} from './connected-agents/index.js';
export { configValidationRule } from './config-validation.js';
export { variableValidationRule } from './variable-validation.js';
export { complexDataTypeWarningRule } from './complex-data-type.js';
export { actionOutputsAllFilteredRule } from './action-outputs-all-filtered.js';
export { customSubagentValidationRule } from './custom-subagent-validation.js';
export { adaptiveLanguageValidationRule } from './adaptive-language-validation.js';
export { governedAdditionalParametersRule } from './governed-additional-parameters.js';
export {
  voiceLanguageValidationRule,
  voiceVersionMixingRule,
  voicePronunciationsRule,
} from './voice-language-validation.js';
export { voiceSmartFormatRule } from './voice-model-parameters.js';
export { emptyBlockRule } from './empty-block.js';
export { recommendedPromptsValidationRule } from './recommended-prompts-validation.js';
export { workflowBetaNoticeRule } from './workflow-beta-notice.js';
export { workflowSelfTransitionRule } from './workflow-self-transition.js';
export { liveExperimentalRule } from './live-experimental.js';
export { processorsDefaultParamsRule } from './processors-default-params.js';
export { isolationRule, isIsolated, hasIsolationConfig } from './isolation.js';

import { actionTargetSchemeRule } from './action-target.js';
import { executionModeRule } from './execution-mode.js';
import { skillTargetSchemeRule } from './skill-target.js';
import { memoryPromptTargetSchemeRule } from './memory-prompt-target.js';
import {
  hyperclassifierExtractor,
  hyperclassifierConstraintsRule,
} from './hyperclassifier.js';
import { connectionValidationRule } from './connection-validation.js';
import { responseFormatShapeAnalyzer } from './response-format-shape.js';
import { renderWithBindingsRule } from './render-with-bindings.js';
import { a2uiValidationRule } from './a2ui-validation.js';
import { connectionCapabilitiesRule } from './connection-capabilities.js';
import { systemMessageVariablesRule } from './system-message-variables.js';
import {
  boundInputsRule,
  connectedAgentTargetPass,
  templateReferenceValidationPass,
} from './connected-agents/index.js';
import { configValidationRule } from './config-validation.js';
import { variableValidationRule } from './variable-validation.js';
import { complexDataTypeWarningRule } from './complex-data-type.js';
import { actionOutputsAllFilteredRule } from './action-outputs-all-filtered.js';
import { customSubagentValidationRule } from './custom-subagent-validation.js';
import { adaptiveLanguageValidationRule } from './adaptive-language-validation.js';
import { governedAdditionalParametersRule } from './governed-additional-parameters.js';
import {
  voiceLanguageValidationRule,
  voiceVersionMixingRule,
  voicePronunciationsRule,
} from './voice-language-validation.js';
import { voiceSmartFormatRule } from './voice-model-parameters.js';
import { emptyBlockRule } from './empty-block.js';
import { recommendedPromptsValidationRule } from './recommended-prompts-validation.js';
import { workflowBetaNoticeRule } from './workflow-beta-notice.js';
import { workflowSelfTransitionRule } from './workflow-self-transition.js';
import { liveExperimentalRule } from './live-experimental.js';
import { processorsDefaultParamsRule } from './processors-default-params.js';
import { isolationRule, isIsolated, hasIsolationConfig } from './isolation.js';

/** All Agentforce lint rules — extends AgentScript rules with security checks. */
export function defaultRules(): LintPass[] {
  const baseRules = agentscriptRules().map(rule => {
    switch (rule.id) {
      case 'unused-variable':
        return unusedVariablePass({
          collectExternallyUsedVariables: store =>
            collectSetVariablesTargets(store),
          overrideMessageForVariable: (name, decl) => {
            const expectedSource = REQUIRED_PLATFORM_VARIABLE_SOURCES.get(name);
            if (!expectedSource) return undefined;
            if (readSourceBinding(decl) !== expectedSource) return undefined;
            return `Variable '${name}' is not used but is required by Agentforce. Removing this variable can cause issues when running the agent.`;
          },
        });
      case 'instruction-template-syntax':
        return instructionTemplateSyntaxPass({
          instructionFields: ['additional_system_instructions'],
        });
      case 'gba-only-blocks':
        return gbaOnlyBlocksPass({
          isIsolated,
          allowsOrchestrator: hasIsolationConfig,
        });
      default:
        return rule;
    }
  });
  return [
    ...baseRules,
    actionTargetSchemeRule(),
    executionModeRule(),
    skillTargetSchemeRule(),
    memoryPromptTargetSchemeRule(),
    hyperclassifierExtractor(),
    hyperclassifierConstraintsRule(),
    connectionValidationRule(),
    responseFormatShapeAnalyzer(),
    renderWithBindingsRule(),
    a2uiValidationRule(),
    connectionCapabilitiesRule(),
    systemMessageVariablesRule(),
    boundInputsRule(),
    connectedAgentTargetPass(),
    templateReferenceValidationPass(),
    configValidationRule(),
    variableValidationRule(),
    complexDataTypeWarningRule(),
    actionOutputsAllFilteredRule(),
    customSubagentValidationRule(),
    adaptiveLanguageValidationRule(),
    governedAdditionalParametersRule(),
    voiceLanguageValidationRule(),
    voiceVersionMixingRule(),
    voicePronunciationsRule(),
    voiceSmartFormatRule(),
    emptyBlockRule(),
    recommendedPromptsValidationRule(),
    workflowBetaNoticeRule(),
    workflowSelfTransitionRule(),
    liveExperimentalRule(),
    processorsDefaultParamsRule(),
    isolationRule(),
  ];
}
