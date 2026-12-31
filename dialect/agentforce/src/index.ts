/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  DialectConfig,
  InferFieldType,
  InferFields,
  Parsed,
} from '@agentscript/language';
import { AgentforceSchema, AgentforceSchemaInfo } from './schema.js';
import { defaultRules } from './lint/passes/index.js';
import { DIALECT_NAME, DIALECT_VERSION } from './pkg-meta.js';

export {
  KnowledgeBlock,
  ConnectionBlock,
  ConnectionsBlock,
  McpServerBlock,
  McpServersBlock,
  ConnectionReasoningBlock,
  AvailableFormatBlock,
  AvailableFormatsBlock,
  ResponseFormatBlock,
  ResponseFormatsBlock,
  ResponseFormatInputsBlock,
  ResponseFormatInputPropertiesBlock,
  AccessBlock,
  AFActionsBlock,
  AFSystemBlock,
  AFSubagentBlock,
  ModelConfigBlock,
  ContextBlock,
  RecommendedPromptsBlock,
  AgentforceSchema,
  AgentforceKindToSchemaKey,
  AgentforceSchemaAliases,
  AgentforceSchemaInfo,
  agentforceSchemaContext,
  InboundKeywordsBlock,
  PronunciationDictEntryBlock,
} from './schema.js';

export { COMMERCE_SHOPPER_SCHEMA } from './variants/commerce-cloud-shopper.js';
export { analyzeRunOptions } from './run-options.js';
export { TABLEAU_ANALYZE_DATA_SCHEMA } from './variants/tableau-analyze-data.js';
export { BYON_SCHEMA_PREFIX } from './variants/byon.js';

export type {
  AgentforceSchema as AgentforceSchemaType,
  ParsedAgentforce,
} from './schema.js';

// Re-export base dialect parsed types
export type {
  ParsedSystem,
  ParsedLanguage,
  ParsedReasoningAction,
  ParsedMessages,
} from '@agentscript/agentscript-dialect';

import type { ReasoningBlock } from '@agentscript/agentscript-dialect';
export type ParsedTopicReasoning = InferFieldType<typeof ReasoningBlock>;

// Re-export block types that agentforce uses unchanged from the base dialect
export type {
  ParsedConnectedAgent,
  ParsedWorkflowStep,
} from '@agentscript/agentscript-dialect';

// Agentforce-specific block types derived from schema
import type {
  KnowledgeBlock,
  AFTopicBlock,
  AFSubagentBlock,
  AFStartAgentBlock,
  AFWorkflowProcedureBlock,
  ConnectionBlock,
  McpServerBlock,
  AccessBlock,
  ModalityBlock,
  VoiceModalitySchema,
  AdditionalConfigsBlock,
  SpeakUpConfigBlock,
  EndpointingConfigBlock,
  BeepBoopConfigBlock,
  ContextBlock,
  RecommendedPromptsBlock,
} from './schema.js';

export type ParsedConfig = InferFieldType<typeof AgentforceSchema.config>;
export type ParsedTopic = InferFieldType<typeof AFTopicBlock>;
export type ParsedSubagent = InferFieldType<typeof AFSubagentBlock>;
export type ParsedStartAgent = InferFieldType<typeof AFStartAgentBlock>;
export type ParsedWorkflowProcedure = InferFieldType<
  typeof AFWorkflowProcedureBlock
>;
export type ParsedKnowledge = InferFieldType<typeof KnowledgeBlock>;
export type ParsedConnection = InferFieldType<typeof ConnectionBlock>;
export type ParsedMcpServer = InferFieldType<typeof McpServerBlock>;
export type ParsedAccess = InferFieldType<typeof AccessBlock>;
export type ParsedModality = InferFieldType<typeof ModalityBlock>;
export type ParsedVoiceModality = InferFields<typeof VoiceModalitySchema>;
export type ParsedAdditionalConfigs = InferFieldType<
  typeof AdditionalConfigsBlock
>;
export type ParsedSpeakUpConfig = InferFieldType<typeof SpeakUpConfigBlock>;
export type ParsedEndpointingConfig = InferFieldType<
  typeof EndpointingConfigBlock
>;
export type ParsedBeepBoopConfig = InferFieldType<typeof BeepBoopConfigBlock>;
export type ParsedContext = InferFieldType<typeof ContextBlock>;
export type ParsedRecommendedPrompts = InferFieldType<
  typeof RecommendedPromptsBlock
>;

export { defaultRules } from './lint/passes/index.js';
export { SCHEMA_COMPONENT_TYPES } from './lint/passes/connection-validation.js';
export { parseSchemaComponent } from './lint/passes/response-format-shape.js';
export {
  UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE,
  UNSUPPORTED_WELCOME_STATEMENT_MESSAGE,
  findWelcomeJinjaTagLines,
  findUnsupportedWelcomeReferences,
  unsupportedWelcomeConditionMessage,
} from './lint/passes/system-message-variables.js';

export { buildSerializedSchema } from './schema-serialize.js';
export type {
  SerializedSchema,
  SerializedField,
  SerializedBlockField,
  SerializedTypedMapField,
  SerializedPrimitiveField,
  SerializedSequenceField,
  SerializedCollectionField,
  SerializedGlobalScopeMember,
  SerializedGlobalScope,
  SerializedLintRule,
  SerializedDiagnosticCode,
} from './schema-serialize.js';

export const agentforceDialect: DialectConfig = {
  name: DIALECT_NAME,
  displayName: 'Agentforce',
  description: 'Agentforce dialect with Salesforce-specific blocks and rules',
  version: DIALECT_VERSION,
  schemaInfo: AgentforceSchemaInfo,
  createRules: defaultRules,
  source: 'agentforce-lint',
};

export {
  AGENTFORCE_PLUGIN_DIALECT_NAME,
  AgentforcePluginSchema,
  AgentforcePluginSchemaAliases,
  AgentforcePluginSchemaInfo,
  agentforcePluginSchemaContext,
  agentforcePluginDialect,
} from './bundle-schema.js';

import type { AgentforcePluginSchema } from './bundle-schema.js';

export type ParsedAgentforcePluginDocumentFields =
  InferFields<AgentforcePluginSchema>;
export type ParsedAgentforcePluginDocument =
  Parsed<ParsedAgentforcePluginDocumentFields>;
