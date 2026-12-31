/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  DialectConfig,
  InferFields,
  InferFieldType,
  Parsed,
} from '@agentscript/language';
import { AgentScriptSchema, AgentScriptSchemaInfo } from './schema.js';
import { defaultRules } from './lint/passes/index.js';
import { DIALECT_NAME, DIALECT_VERSION } from './pkg-meta.js';

export {
  MessagesBlock,
  SystemBlock,
  ConfigBlock,
  LanguageBlock,
  WorkflowBlock,
  WorkflowProcedureBlock,
  WorkflowStepBlock,
  BundleBlock,
  TriggerBlock,
  OrchestratorBlock,
  ReasoningBlock,
  SubagentBlock,
  StartAgentBlock,
  ConnectedSubagentBlock,
  VariablePropertiesBlock,
  InputPropertiesBlock,
  OutputPropertiesBlock,
  VariablesBlock,
  InputsBlock,
  OutputsBlock,
  ActionBlock,
  ActionsBlock,
  ReasoningActionBlock,
  ReasoningActionsBlock,
  VARIABLE_MODIFIERS,
  AGENTSCRIPT_PRIMITIVE_TYPES,
  AgentScriptSchema,
  AgentScriptSchemaAliases,
  AgentScriptSchemaInfo,
  NodeMemberAccess,
  agentScriptSchemaContext,
  baseSubagentFields,
  defaultSubagentFields,
  customSubagentFields,
} from './schema.js';
export {
  SystemInstructionValue,
  type SystemInstructionValue as SystemInstructionValueType,
} from './system-instruction-value.js';
export {
  WelcomeMessageValue,
  type WelcomeMessageValue as WelcomeMessageValueType,
} from './welcome-message-value.js';

export type { AgentScriptSchema as AgentScriptSchemaType } from './schema.js';
export {
  workflowValidationPass,
  validateStepsWorkflow,
  resolveWorkflowAction,
  workflowUnknownActionMessage,
  workflowNameCollisions,
  WORKFLOW_DO_MAX_LENGTH,
  workflowDoReferenceError,
} from './workflow/index.js';
export type {
  WorkflowDoReferenceError,
  WorkflowNameCollision,
} from './workflow/index.js';

// Parsed types derived from schema via InferFields (replaces codegen)
import type {
  MessagesBlock,
  SystemBlock,
  ConfigBlock,
  LanguageBlock,
  WorkflowBlock,
  WorkflowProcedureBlock,
  WorkflowStepBlock,
  BundleBlock,
  TriggerBlock,
  OrchestratorBlock,
  ReasoningBlock,
  SubagentBlock,
  StartAgentBlock,
  ConnectedSubagentBlock,
} from './schema.js';

import type { ActionBlock, ReasoningActionBlock } from '@agentscript/language';

export type ParsedDocumentFields = InferFields<typeof AgentScriptSchema>;
export type ParsedDocument = Parsed<ParsedDocumentFields>;
export type ParsedSystem = InferFieldType<typeof SystemBlock>;
export type ParsedConfig = InferFieldType<typeof ConfigBlock>;
export type ParsedLanguage = InferFieldType<typeof LanguageBlock>;
export type ParsedWorkflow = InferFieldType<typeof WorkflowBlock>;
export type ParsedWorkflowProcedure = InferFieldType<
  typeof WorkflowProcedureBlock
>;
export type ParsedWorkflowStep = InferFieldType<typeof WorkflowStepBlock>;
export type ParsedBundle = InferFieldType<typeof BundleBlock>;
export type ParsedTrigger = InferFieldType<typeof TriggerBlock>;
export type ParsedOrchestrator = InferFieldType<typeof OrchestratorBlock>;
export type ParsedSubagent = InferFieldType<typeof SubagentBlock>;
export type ParsedStartAgent = InferFieldType<typeof StartAgentBlock>;
export type ParsedAction = InferFieldType<typeof ActionBlock>;
export type ParsedReasoning = InferFieldType<typeof ReasoningBlock>;
export type ParsedReasoningAction = InferFieldType<typeof ReasoningActionBlock>;
export type ParsedMessages = InferFieldType<typeof MessagesBlock>;
export type ParsedConnectedAgent = InferFieldType<
  typeof ConnectedSubagentBlock
>;

export type { VariableModifier, AgentScriptPrimitiveType } from './schema.js';

export {
  defaultRules,
  typeMapAnalyzer,
  typeMapKey,
  reasoningActionsAnalyzer,
  reasoningActionsKey,
  connectionFormatsAnalyzer,
  connectionFormatsIndexKey,
  actionIoRule,
  analyzeActionIo,
  isRequiredInput,
  extractActionSignature,
  actionTypeCheckRule,
  connectedAgentOutputTypeCheckRule,
  parseFormatRef,
  validateStatements,
  collectSetVariablesTargets,
  instructionTemplateSyntaxPass,
  gbaOnlyBlocksPass,
  runUtilsMessage,
  reasoningOnlyActions,
  type ReasoningOnlyAction,
  RUN_UTILS_CODE,
  SUBAGENT_UNKNOWN_ACTION_CODE,
} from './lint/passes/index.js';

export type {
  ParsedFormatRef,
  TypeMap,
  VariableTypeInfo,
  ParamInfo,
  OutputParamInfo,
  BooleanField,
  StringField,
  ActionSignature,
  ConnectedAgentInfo,
  ConnectedAgentInputInfo,
  ReasoningActionEntry,
  ActionInvocation,
  ActionIoIssue,
  InstructionTemplateSyntaxOptions,
  GbaOnlyBlocksOptions,
} from './lint/passes/index.js';

export { createLintEngine } from './lint/index.js';
export {
  SCRIPT_TYPE_TO_OUTPUT_TYPE,
  outputDeclarationType,
  scriptOutputType,
} from './output-types.js';
export type { ScriptOutputType } from './output-types.js';

export const agentscriptDialect: DialectConfig = {
  name: DIALECT_NAME,
  displayName: 'AgentScript',
  description: 'Standard AgentScript dialect',
  version: DIALECT_VERSION,
  schemaInfo: AgentScriptSchemaInfo,
  createRules: defaultRules,
  source: 'agentscript-lint',
};
