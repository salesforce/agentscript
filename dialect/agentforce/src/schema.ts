/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  Block,
  NamedBlock,
  CollectionBlock,
  NamedCollectionBlock,
  TypedMap,
  TypeDescriptor,
  SymbolKind,
  StringValue,
  NullableStringValue,
  NumberValue,
  BooleanValue,
  ReferenceValue,
  ExpressionSequence,
  createSchemaContext,
  ExpressionValue,
  buildKindToSchemaKey,
  AGENTSCRIPT_PRIMITIVE_TYPES,
  InputPropertiesBlock,
} from '@agentscript/language';

import type {
  FieldType,
  FieldMetadata,
  SchemaInfo,
  SchemaContext,
  Parsed,
  InferFields,
  AstRoot,
} from '@agentscript/language';

import {
  ActionBlock,
  ReasoningActionBlock,
  ReasoningBlock,
  VariablesBlock,
  InputsBlock,
  OutputsBlock,
  ConfigBlock,
  ConnectedSubagentBlock,
  StartAgentBlock,
  SystemBlock,
  OrchestratorBlock,
  WorkflowProcedureBlock,
  AgentScriptSchema,
  SystemInstructionValue,
  AgentScriptSchemaAliases,
  AgentScriptSchemaInfo,
  defaultSubagentFields,
  customSubagentFields,
} from '@agentscript/agentscript-dialect';

import { A2UIBlock } from './a2ui.js';
import { ScalarValue } from './scalar-value.js';
import { ConnectionCapabilitiesBlock } from './connection-capabilities.js';
import {
  COMMERCE_SHOPPER_SCHEMA,
  commerceShopperVariantFields,
} from './variants/commerce-cloud-shopper.js';
import {
  TABLEAU_ANALYZE_DATA_SCHEMA,
  tableauAnalyzeDataVariantFields,
} from './variants/tableau-analyze-data.js';
import {
  BYON_SCHEMA_PREFIX,
  byonSubagentVariantFields,
} from './variants/byon.js';
import { AFSkillDefinitionsBlock } from './variants/skills.js';
import { VoiceModalitySchema } from './voice-schema.js';
import { ALLOWED_AGENT_TYPES } from './lint/agent-types.js';
export {
  AdditionalConfigsBlock,
  BeepBoopConfigBlock,
  EndpointingConfigBlock,
  InboundKeywordsBlock,
  PronunciationDictEntryBlock,
  SpeakUpConfigBlock,
  VoiceModalitySchema,
} from './voice-schema.js';

const AFVariablesBlock = VariablesBlock.extendProperties({
  source: ReferenceValue.describe(
    'Where the variable gets its value. Required for linked variables, not allowed for mutable variables (e.g., @MessagingSession.Id).'
  ).allowedNamespaces(['MessagingSession', 'MessagingEndUser', 'VoiceCall']),
  visibility: StringValue.describe('Visibility level for the variable.').enum([
    'Internal',
    'External',
    'internal',
    'external',
  ]),
  is_displayable: BooleanValue.describe(
    'Whether this variable is visible in the UI.'
  ),
  is_used_by_planner: BooleanValue.describe(
    'Whether the planner can read this variable.'
  ),
}).withKeyPattern('^(?!.*__)[a-zA-Z][a-zA-Z0-9_]*$');

const AFInputsBlock = InputsBlock.extendProperties({
  complex_data_type_name: StringValue.describe(
    'Complex data type name (e.g., "@apexClassType/c__RequestMetadata"). For object type, defaults to "lightning__objectType".'
  ),
  schema: StringValue.describe(
    'Schema URI for input validation (e.g., "schema://city_schema").'
  ),
  is_user_input: BooleanValue.describe(
    'Whether this input comes from the user.'
  ),
  filter_from_agent: BooleanValue.describe(
    'Whether to filter this input from the agent context.'
  ),
  is_displayable: BooleanValue.describe(
    'Whether this input can be shown to users.'
  ),
  is_used_by_planner: BooleanValue.describe(
    'Whether the planner can use this input.'
  ),
});

// Connection inputs - Cross-block referenceable
const AFConnectionInputsBlock = InputsBlock.crossBlockReferenceable();

const AFOutputsBlock = OutputsBlock.extendProperties({
  developer_name: StringValue.describe(
    'Developer name identifier for the output field.'
  ),
  is_displayable: BooleanValue.describe(
    'Whether this output can be shown to users.'
  ),
  is_used_by_planner: BooleanValue.describe(
    'Whether the planner can read this output.'
  ),
  complex_data_type_name: StringValue.describe(
    'Complex data type name. For object type, defaults to "lightning__objectType".'
  ),
  filter_from_agent: BooleanValue.describe(
    'Whether to filter this output from the agent context.'
  ),
});

const ModelConfigParamsBlock = Block(
  'ModelConfigParamsBlock',
  {},
  {
    wildcardPrefixes: [{ prefix: '', fieldType: ExpressionValue }],
  }
).describe(
  'Model parameters as key-value pairs. Accepts arbitrary parameters that vary by model (e.g., temperature, max_tokens, top_p). Values can be strings, numbers, booleans, or arrays. Parameters are dynamically extracted at compile time.'
);

export const ModelConfigBlock = Block('ModelConfigBlock', {
  model: StringValue.describe('Model identifier URI (e.g., "model://...")'),
  params: ModelConfigParamsBlock.describe(
    'Additional model parameters (e.g., temperature: 0.7, max_tokens: 2000)'
  ),
}).describe('Model selection and parameter configuration.');

// Processors only pick models. Whether a processor runs is decided elsewhere
// (e.g. config.runtime.groundedness), so there is no `enabled` field here.
// Clone before `.describe()`: it mutates the shared block in place, so the last
// call would otherwise win for every processor and every model_config.
const ProcessorBlock = Block('ProcessorBlock', {
  model_config: ModelConfigBlock.clone().describe(
    'Model for this processor. Overrides processors.model_config.'
  ),
}).describe('Settings for one processor.');

const InputProcessorsBlock = Block('InputProcessorsBlock', {
  short_circuit: ProcessorBlock.clone().describe(
    'Answers simple messages directly, before the reasoning loop.'
  ),
  concurrency_judge: ProcessorBlock.clone().describe(
    'Decides how to handle a new message that arrives while the agent is still responding.'
  ),
}).describe("Processors that handle the user's message before reasoning.");

const OutputProcessorsBlock = Block('OutputProcessorsBlock', {
  groundedness: ProcessorBlock.clone().describe(
    "Checks that the agent's response is grounded in its sources. Runs only when config.runtime.groundedness allows it."
  ),
  progress_indicators: ProcessorBlock.clone().describe(
    'Writes the progress messages shown while the agent works.'
  ),
}).describe("Processors that check or accompany the agent's response.");

// Only the model is shared: params don't inherit, so the runtime ignores them
// here. `params` stays in the schema so the processors-default-params lint can
// point authors to the step instead of reporting a bare unknown field.
const ProcessorsDefaultModelConfigBlock = Block(
  'ProcessorsDefaultModelConfigBlock',
  {
    model: StringValue.describe('Model identifier URI (e.g., "model://...")'),
    params: ModelConfigParamsBlock.clone().describe(
      "Not allowed here: processors do not inherit params. Set params on each processor's own model_config."
    ),
  }
);

export const ProcessorsBlock = Block('ProcessorsBlock', {
  model_config: ProcessorsDefaultModelConfigBlock.describe(
    "Default model for every processor, and for internal LLM steps not listed under input or output (for example translating messages, action simulation). Does not apply to the reasoning loop (which uses the top-level model_config), prompt-template actions (the template picks the model), skill ranking, or topic classification. Set only model here; params are not allowed. Set params on each processor's own model_config."
  ),
  input: InputProcessorsBlock,
  output: OutputProcessorsBlock,
}).describe(
  "Model settings for the agent's internal LLM steps. Each processor uses its own model_config, else processors.model_config, else the runtime's default."
);

const LiveParamsBlock = Block(
  'LiveParamsBlock',
  {},
  {
    wildcardPrefixes: [{ prefix: '', fieldType: ExpressionValue }],
  }
).describe(
  'Live parameters as key-value pairs. Accepts arbitrary parameters (e.g., provider: "openai", model: "gpt-live"). Values can be strings, numbers, booleans, or arrays.'
);

export const LiveBlock = Block('LiveBlock', {
  enabled: BooleanValue.describe('True to enable Agentforce Live'),
  params: LiveParamsBlock.describe(
    'Additional live parameters (e.g., provider: "openai", model: "gpt-live")'
  ),
}).describe('Agentforce Live layer configuration.');

const ContextMemoryPromptBlock = Block('ContextMemoryPromptBlock', {
  // `target` is a reference string in `type://name` form (e.g.
  // prompt://My_Prompt), mirroring an action's `target` — the same `prompt://`
  // scheme used to reference a prompt template from an action. The
  // supported-scheme allow-list is enforced by the memoryPromptTargetSchemeRule
  // lint pass, not a schema pattern, so new reference types are a one-line
  // addition there with no schema change.
  target: StringValue.describe(
    'Specifies the type and API name of the prompt template to use.'
  ).required(),
}).describe(
  'Override for a single semantic memory prompt. Carries the prompt template target to use in place of the shared default for this operation.'
);

const ContextMemoryPromptsBlock = Block('ContextMemoryPromptsBlock', {
  curate: ContextMemoryPromptBlock.describe(
    'Specifies the prompt template to override the default prompt used for user memory curation.'
  ),
  reconcile: ContextMemoryPromptBlock.describe(
    'Specifies the prompt template to override the default prompt used for user memory reconciliation.'
  ),
}).describe(
  'Optional overrides for prompts used in semantic memory operations. Unspecified prompts use the shared defaults.'
);

const ContextMemoryUserAgentScopedSharingBlock = Block(
  'ContextMemoryUserAgentScopedSharingBlock',
  {
    enabled: BooleanValue.describe(
      "Indicates whether each agent's user-agent scoped memories are shared with other agents."
    ).required(),
  }
).describe(
  "Shares each agent's user-agent scoped memories (its memories about a user) with other agents."
);

const ContextMemorySharingBlock = Block('ContextMemorySharingBlock', {
  user_agent_scoped: ContextMemoryUserAgentScopedSharingBlock,
}).describe(
  'Opt-in sharing of memories with other agents. Memories are not shared unless a scope is enabled.'
);

const ContextMemorySemanticBlock = Block('ContextMemorySemanticBlock', {
  prompts: ContextMemoryPromptsBlock.describe(
    'Optional overrides for prompts used in semantic memory operations. Unspecified prompts use the shared defaults.'
  ),
  sharing: ContextMemorySharingBlock,
}).describe(
  'Optional overrides for semantic memory configuration. Unspecified settings use their default values.'
);

const ContextMemoryBlock = Block('ContextMemoryBlock', {
  enabled: BooleanValue.describe(
    "Indicates whether the agent can use memories from the end user's conversation."
  ),
  semantic: ContextMemorySemanticBlock.describe(
    'Optional overrides for semantic memory configuration. Unspecified settings use their default values.'
  ),
}).describe('Memory configuration for the agent.');

const ContextSearchBlock = Block('ContextSearchBlock', {
  enabled: BooleanValue.describe(
    'Whether Enterprise Search grounding is enabled for the agent.'
  ),
}).describe('Enterprise Search context configuration for the agent.');

const ContextUserProfileBlock = Block('ContextUserProfileBlock', {
  enabled: BooleanValue.describe(
    "Specifies whether user profile is enabled for the agent. When user profile is enabled, the agent can use the end user's profile attributes as context."
  ),
}).describe(
  "The configuration for user profile capabilities that allow the agent to use the end user's profile attributes as context."
);

const ContextPastConversationsBlock = Block('ContextPastConversationsBlock', {
  enabled: BooleanValue.describe(
    'Specifies whether conversation history is enabled for the agent. When conversation history is enabled, the agent can use past conversations with the end user as context.'
  ),
}).describe(
  'The configuration for conversation history capabilities that allow the agent to use past conversations with the end user as context.'
);

/**
 * A single external context provider the agent can draw on during execution
 * (e.g., Salesforce org data, Data Cloud). The set of providers is constrained
 * by the authoring and runtime layers for now; BYO Context is future work.
 */
const ContextProviderBlock = Block('ContextProviderBlock', {
  auto_enabled: BooleanValue.describe(
    'When True, this context source is gathered automatically during execution.'
  ),
  enabled: BooleanValue.describe(
    'When True, this context source is available to the agent.'
  ),
}).describe('Configuration for a single external context provider.');

export const ContextBlock = Block('ContextBlock', {
  memory: ContextMemoryBlock.describe(
    "Select and retrieve memories from the end user's conversation."
  ),
  search: ContextSearchBlock.describe(
    'Gather Enterprise Search evidence before the agent responds.'
  ),
  user_profile: ContextUserProfileBlock.describe(
    "The configuration for user profile capabilities that allow the agent to use the end user's profile attributes as context."
  ),
  past_conversations: ContextPastConversationsBlock.describe(
    'The configuration for conversation history capabilities that allow the agent to use past conversations with the end user as context.'
  ),
  salesforce: ContextProviderBlock.describe(
    'Salesforce org context (records, metadata) available to the agent.'
  ),
  data_cloud: ContextProviderBlock.describe(
    'Data Cloud context available to the agent.'
  ),
}).describe('Context configuration for the agent.');

const RuntimeConfigBlock = Block('RuntimeConfigBlock', {
  streaming: BooleanValue.describe(
    'When True, stream incremental SSE chunks over /messages/stream; when False, ' +
      "collapse into a single terminal SSE chunk. Omit to defer to the caller's runtime policy."
  ),
  thought_chunks: BooleanValue.describe(
    'When True, the agent runtime buffers planner prose into ThoughtTextChunks ' +
      '(reasoning trace events) alongside response chunks when the client supports it. ' +
      "Omit to defer to the caller's runtime policy."
  ),
  citation: BooleanValue.describe(
    'When True, run the citation enrichment post-orchestration step; when False, ' +
      "skip it. Omit to defer to the caller's runtime policy."
  ),
  groundedness: BooleanValue.describe(
    'When True, run the groundedness post-orchestration step; when False, force it ' +
      'off (overrides the agent-type default). Omit to use the agent-type default ' +
      '(enabled for the Agentforce Service Agent, disabled otherwise).'
  ),
  reset_to_initial_node: BooleanValue.describe(
    'When True, rewind current_node to the initial node after each terminal node is ' +
      "reached. Omit to defer to the caller's runtime policy."
  ),
  user_skills: BooleanValue.describe(
    'When True, the agent runtime adds skill CRUD tools and retrieves user skill ' +
      "frontmatter into all subagent nodes' system prompts; when False, they are " +
      "disabled. Omit to defer to the caller's runtime policy."
  ),
}).describe('Runtime behavior settings for the agent.');

export const RecommendedPromptsBlock = Block('RecommendedPromptsBlock', {
  in_conversation: BooleanValue.describe(
    'Whether in-conversation recommendations are enabled for the agent.'
  ),
  welcome_screen: BooleanValue.describe(
    'Whether welcome screen recommendations are enabled for the agent.'
  ),
  starter_prompts: ExpressionSequence().describe(
    'Up to 20 starter prompt strings, each between 1 and 100 characters. Only allowed when welcome_screen is True. Min 3 entries.'
  ),
}).describe(
  'Recommended prompts configuration. Only supported for AgentforceEmployeeAgent.'
);

export const AFSystemBlock = SystemBlock.extend({
  recommended_prompts: RecommendedPromptsBlock.describe(
    'Recommended prompts configuration for welcome and in-conversation suggestions.'
  ),
});

const AFConfigBlock = ConfigBlock.extend(
  {
    developer_name: StringValue.describe(
      'Agent identifier. Must follow standard name field requirements. Set this or agent_name (not both).'
    ),
    agent_label: StringValue.describe(
      'Display label for the agent. Defaults to normalized developer_name.'
    ).accepts(['StringLiteral']),
    agent_description: StringValue.describe(
      'Agent description used in prompts and routing. Distinct from description (internal documentation).'
    ),
    agent_type: StringValue.describe(
      'Agent type (e.g., "AgentforceServiceAgent", "AgentforceEmployeeAgent", "SalesEinsteinCoach"). Any valid backend agent type is accepted.'
    ).suggest(ALLOWED_AGENT_TYPES),
    agent_id: StringValue.describe('Unique identifier for the agent.'),
    agent_name: StringValue.describe('Internal name for the agent.'),
    default_agent_user: NullableStringValue.describe(
      'Default user identity. Required for AgentforceServiceAgent type. May be `None` only for AgentforceEmployeeAgent. Deprecated — move to the top-level `access` block.'
    ).deprecated(
      'Property default_agent_user has moved from config to access. Move field to access block.',
      {
        replacement: 'access.default_agent_user',
      }
    ),
    agent_version: StringValue.describe(
      'Version identifier for the agent (e.g., "v1").'
    ),
    enable_enhanced_event_logs: BooleanValue.describe(
      'Whether to record enhanced event logs for debugging and analytics.'
    ),
    company: StringValue.describe(
      'Company information. Can be embedded in subagent prompts for context.'
    ),
    role: StringValue.describe('Job description or role for the agent.'),
    planner_type: StringValue.describe(
      'Planner type (e.g., "AiCopilot__ReAct", "Atlas__ConcurrentMultiAgentOrchestration").'
    ),
    additional_parameter__reset_to_initial_node: BooleanValue.describe(
      'Whether to reset to the initial node between turns.'
    ).hidden(),
    additional_parameter__DISABLE_GROUNDEDNESS: BooleanValue.describe(
      'Whether to disable groundedness checking.'
    ).hidden(),
    debug: BooleanValue.describe('Whether to enable debug mode.'),
    max_tokens: NumberValue.describe('Maximum number of tokens for responses.'),
    temperature: NumberValue.describe(
      'Sampling temperature for model responses.'
    ),
    agent_template: StringValue.describe(
      'Template name identifier for the agent.'
    ),
    outbound_flow: StringValue.describe(
      'API name of the default outbound flow for escalation routing.'
    ),
    user_locale: StringValue.describe(
      'User locale override (e.g., "en_US").'
    ).deprecated('Use the language block instead.'),
    runtime: RuntimeConfigBlock.describe(
      'Runtime behavior settings for the agent.'
    ),
    file_upload: Block('FileUploadConfig', {
      mode: StringValue.describe(
        'How the agent handles user-uploaded files. "auto" (default) surfaces every ' +
          'file to every subagent; "managed" surfaces a file only when an author ' +
          'references it (e.g. @system_variables.uploaded_files[0]); "disabled" ' +
          'drops uploads silently; "error" rejects uploads with an error message.'
      ).enum(['auto', 'managed', 'disabled', 'error']),
      message: NullableStringValue.describe(
        'Custom message to display when mode is "error" or "disabled". ' +
          'If not provided, a default message will be used.'
      ),
    }).describe('Configuration for how the agent handles user-uploaded files.'),
    billing: Block('BillingConfig', {
      mode: StringValue.describe(
        'How usage of the agent is billed. "ACTION_BASED" (default) bills per ' +
          'action and matches legacy behavior; "RESOLUTION_BASED" bills per ' +
          'resolution rather than per action. "OUTCOME_BASED" is a deprecated ' +
          'alias for RESOLUTION_BASED. When omitted, the agent behaves as ACTION_BASED.'
      ).enum(['ACTION_BASED', 'RESOLUTION_BASED', 'OUTCOME_BASED']),
    }).describe(
      'Billing configuration for the agent. Only supported for AgentforceServiceAgent.'
    ),
    isolation: Block('IsolationConfig', {
      mode: StringValue.describe(
        'Isolation mode for the agent. "microvm" runs the agent\'s skills, scripts, files, and MCP servers in a micro virtual machine.'
      )
        .accepts(['StringLiteral'])
        .enum(['microvm'])
        .required(),
    }).describe(
      'Optional isolation configuration. When omitted, the agent runs without a virtual machine.'
    ),
  },
  {
    wildcardPrefixes: [
      { prefix: 'additional_parameter__', fieldType: ExpressionValue },
    ],
  }
).example(
  `config:
    developer_name: "customer_support_agent"
    agent_label: "Customer Support Agent"
    description: "Assists customers with orders, returns, and account management"
    default_agent_user: "support@example.com"
    agent_type: "AgentforceServiceAgent"
    enable_enhanced_event_logs: True
    file_upload:
        mode: "auto"
    isolation:
        mode: "microvm"
    additional_parameter__reset_to_initial_node: True`
);

const ActionCacheBlock = Block('ActionCacheBlock', {
  expiration: NumberValue.min(0.001)
    .max(Number.MAX_SAFE_INTEGER / 1000)
    .required()
    .describe(
      'Cache expiration in seconds, including fractional seconds. Minimum 0.001 seconds.'
    ),
}).describe('Cache action results for the specified expiration duration.');

const AFActionBlock = ActionBlock.extend({
  source: StringValue.describe(
    'Source URI for the action (e.g., "custom://weather_api").'
  ),
  require_user_confirmation: BooleanValue.describe(
    'Whether to require user confirmation before executing.'
  ),
  include_in_progress_indicator: BooleanValue.describe(
    'Whether to show a progress indicator during execution.'
  ),
  progress_indicator_message: StringValue.describe(
    'Message shown during execution. Only used if include_in_progress_indicator is True.'
  ),
  async_mode: BooleanValue.describe(
    'When true, the action is invoked asynchronously and its result is not awaited ' +
      'inline during tool selection. Only supported for standard invocable actions ' +
      '(target: "standardInvocableAction://..."); other target schemes must leave this false.'
  ),
  cache: ActionCacheBlock.describe('Cache results for this action definition.'),
  inputs: AFInputsBlock,
  outputs: AFOutputsBlock,
}).example(
  `    actions:
        Lookup_Order:
            description: "Retrieve order details by order number"
            label: "Lookup Order"
            require_user_confirmation: False
            include_in_progress_indicator: True
            progress_indicator_message: "Looking up your order..."
            cache:
                expiration: 60
            inputs:
                order_number: string
                    description: "The order number to look up"
                    is_required: True
                    is_user_input: True
                email: string
                    description: "Customer email for verification"
                    is_required: False
                    is_user_input: False
            outputs:
                status: string
                    description: "Order status"
                    is_displayable: True
                order_id: string
                    description: "Internal order record ID"
                    is_displayable: False
                    filter_from_agent: True
                items: list[object]
                    description: "Items in the order"
                    is_displayable: True
            target: "flow://Lookup_Order_By_Number"

        # Target URI formats:
        #   flow://Flow_API_Name                        — Salesforce Flow
        #   apex://Apex_Class_Name                      — Apex invocable action
        #   externalService://endpoint_name             — External service
        #   standardInvocableAction://Action_Name       — Standard Salesforce invocable action`
);

export const AFActionsBlock = CollectionBlock(AFActionBlock);

export const AccessBlock = Block('AccessBlock', {
  default_agent_user: NullableStringValue.describe(
    'Default user identity. Required for AgentforceServiceAgent type. May be `None` only for AgentforceEmployeeAgent.'
  ),
  sharing_policy: Block('SharingPolicyBlock', {
    use_default_sharing_entities: BooleanValue.describe(
      'Sharing policy for the agent.'
    ),
    custom_sharing_entities: ExpressionSequence().describe(
      'Custom sharing entities for the agent.'
    ),
  }).describe('Sharing policy for the agent.'),
  verified_customer_record_access: Block('VerifiedCustomerRecordAccessBlock', {
    use_default_objects: BooleanValue.describe(
      'Whether to use the default set of objects for record access filtering.'
    ),
    additional_objects: ExpressionSequence().describe(
      'Additional objects for record access filtering.'
    ),
  }).describe('Verified customer record access configuration.'),
}).describe(
  'Agent access configuration (user identity, sharing, record access).'
);

// ---------------------------------------------------------------------------
// Reasoning block (Agentforce)
// ---------------------------------------------------------------------------

// A single node-level skill binding: `<local_handle>: @skill_definitions.<name>`.
// The map key is the local handle presented to the reasoner/LLM (mirroring a
// reasoning action's key); the colinear value references a skill declared in the
// top-level `skill_definitions` block. Reference-only, so no additional fields —
// modeled on AvailableFormatBlock (`response_actions`).
export const AFReasoningSkillBlock = NamedBlock(
  'ReasoningSkillBlock',
  {},
  {
    colinear: ExpressionValue.resolvedType('invocationTarget'),
    symbol: { kind: SymbolKind.Method },
    scopeAlias: 'skills',
  }
)
  .describe('A node-level skill reference bound to a local handle.')
  .example(
    `skills:
            my_stored_skill: @skill_definitions.myStoredSkill
            my_inline_skill: @skill_definitions.myInlineSkill`
  );

// Collection of node-level skill references, keyed by local handle.
export const AFReasoningSkillsBlock = CollectionBlock(
  AFReasoningSkillBlock
).describe(
  'Node-level skill references, keyed by a local handle: ' +
    'my_skill: @skill_definitions.myStoredSkill. Each value must reference a ' +
    'skill declared in the top-level skill_definitions block. The handle is ' +
    'presented to the reasoner/LLM (compiles to the wire name); the referenced ' +
    'definition name compiles to target.'
);

const AFReasoningActionBlock = ReasoningActionBlock.extend(
  {
    execution_mode: StringValue.enum(['blocking', 'fire_and_forget']).describe(
      'Execution mode for this tool call. Defaults to blocking, which waits for the action result. Fire-and-forget returns dispatch success, not the action result.'
    ),
  },
  { colinear: ExpressionValue.resolvedType('invocationTarget') }
);

/**
 * Agentforce reasoning block: the shared agentscript `ReasoningBlock`
 * (instructions + actions) plus `skills` — a map of node-level references to
 * top-level skill definitions, keyed by local handle
 * (`my_skill: @skill_definitions.myStoredSkill`). Skills are an Agentforce-only
 * concept, so the field lives here rather than on the shared base. Each entry
 * must reference a skill declared in the top-level `skill_definitions` block.
 */
export const AFReasoningBlock = ReasoningBlock.extend({
  actions: CollectionBlock(AFReasoningActionBlock),
  skills: AFReasoningSkillsBlock,
}).describe(
  'Reasoning block containing instructions, actions, and skill references for the agent reasoning loop.'
);

// ---------------------------------------------------------------------------
// Shared fields between Topic, Subagent, and StartAgent blocks
// Extends base agentscript fields with Agentforce-specific fields
// ---------------------------------------------------------------------------

const sharedBlockFields = {
  ...defaultSubagentFields,
  reasoning: AFReasoningBlock,
  // Agentforce-specific fields
  model_config: ModelConfigBlock.describe(
    'Model configuration for this block.'
  ),
};

const sharedBlockOpts = {
  allowAnonymous: true,
  capabilities: ['invocationTarget', 'transitionTarget'] as const,
};

// ---------------------------------------------------------------------------
// Topic block — uses 'actions' and 'reasoning.actions'
// ---------------------------------------------------------------------------

/** Topic block — distinct __kind 'TopicBlock', uses actions + reasoning.actions. */
export const AFTopicBlock = NamedBlock(
  'TopicBlock',
  {
    ...sharedBlockFields,
    actions: AFActionsBlock,
  },
  { scopeAlias: 'topic', ...sharedBlockOpts }
)
  .describe('A topic defining agent logic with actions and reasoning.')
  .discriminant('schema');

// ---------------------------------------------------------------------------
// Subagent block — uses 'actions' and 'reasoning.actions' (same as topic)
// ---------------------------------------------------------------------------

/**
 * Cross-cutting fields available to ALL custom subagent (BYON) variants.
 * Adds the AF-specific blocks (`actions`, `model_config`) on top of base
 * agentscript `customSubagentFields` (`label`, `description`, `system`,
 * `actions`, `reasoning`, `schema` discriminator, `parameters`, `on_init`,
 * `on_exit`). Variants may override `parameters` or `reasoning`.
 */
const afCustomSubagentFields = {
  ...customSubagentFields,
  actions: AFActionsBlock,
  reasoning: AFReasoningBlock,
  model_config: ModelConfigBlock.describe(
    'Model configuration for this block.'
  ),
};

/**
 * Pre-merge variant fields for commerce shopper subagents.
 * Exported so the lint pass can check allowed fields before NamedBlock merges with the base.
 *
 * `reasoning.instructions` is blacklisted: commerce shopper runs deterministic
 * server-side flows and the LLM-instructions surface isn't applicable. Authors
 * may still bind tools via `reasoning.actions`.
 */
export const commerceShopperVariant = {
  ...afCustomSubagentFields,
  ...commerceShopperVariantFields,
  reasoning: AFReasoningBlock.omit('instructions').describe(
    'Reasoning block containing actions available to the agent. ' +
      'Note: `instructions` is not supported on the commerce shopper variant.'
  ),
};

/**
 * Pre-merge variant fields for Tableau Analyze Data subagents.
 * Exported so the lint pass can check allowed fields before NamedBlock merges with the base.
 *
 * `reasoning.instructions` is blacklisted: Tableau Analyze Data runs deterministic
 * server-side flows and the LLM-instructions surface isn't applicable. Authors
 * may still bind tools via `reasoning.actions`.
 */
export const tableauAnalyzeDataVariant = {
  ...afCustomSubagentFields,
  ...tableauAnalyzeDataVariantFields,
  reasoning: AFReasoningBlock.omit('instructions').describe(
    'Reasoning block containing actions available to the agent. ' +
      'Note: `instructions` is not supported on the Tableau Analyze Data variant.'
  ),
};

/**
 * Pre-merge variant fields for generic BYON subagents.
 * Inherits the full `reasoning` block (instructions + actions) from
 * afCustomSubagentFields — no overrides beyond the variant's parameters shape.
 */
const byonSubagentVariant = {
  ...afCustomSubagentFields,
  ...byonSubagentVariantFields,
};

export const AFSubagentBlock = NamedBlock(
  'SubagentBlock',
  {
    ...sharedBlockFields,
    actions: AFActionsBlock,
    reasoning: AFReasoningBlock,
  },
  { scopeAlias: 'subagent', ...sharedBlockOpts }
)
  .describe('A subagent defining agent logic with actions and reasoning.')
  .discriminant('schema')
  .variant(COMMERCE_SHOPPER_SCHEMA, commerceShopperVariant)
  .variant(TABLEAU_ANALYZE_DATA_SCHEMA, tableauAnalyzeDataVariant)
  .variantMatch(
    'byon',
    (value: string) => value.startsWith(BYON_SCHEMA_PREFIX),
    byonSubagentVariant
  );

// ---------------------------------------------------------------------------
// StartAgent block
// ---------------------------------------------------------------------------

/** StartAgent block — uses actions + reasoning.actions. */
export const AFStartAgentBlock = StartAgentBlock.extend(
  {
    actions: AFActionsBlock,
    reasoning: AFReasoningBlock,
    model_config: ModelConfigBlock.describe(
      'Configuration for the model used by this block.'
    ),
  },
  { scopeAlias: 'topic' }
)
  .discriminant('schema')
  .variant(COMMERCE_SHOPPER_SCHEMA, commerceShopperVariant)
  .variant(TABLEAU_ANALYZE_DATA_SCHEMA, tableauAnalyzeDataVariant)
  .variantMatch(
    'byon',
    (value: string) => value.startsWith(BYON_SCHEMA_PREFIX),
    byonSubagentVariant
  );

export const AFOrchestratorBlock = OrchestratorBlock.extend({
  actions: AFActionsBlock,
  reasoning: AFReasoningBlock,
  model_config: ModelConfigBlock.describe(
    'Model configuration for the orchestrator. Falls back to the agent-wide model_config default when omitted.'
  ),
});

export const AFWorkflowProcedureBlock = WorkflowProcedureBlock.extend({
  actions: AFActionsBlock.describe(
    'Action definitions scoped to this workflow. A workflow can only run its own actions.'
  ),
  model_config: ModelConfigBlock.describe(
    'Model configuration for LLM-backed directives in this workflow (e.g. say, ask for). Falls back to the agent-wide model_config default when omitted.'
  ),
}).describe('A named workflow containing an executable directive flow.');

export const KnowledgeBlock = Block('KnowledgeBlock', {
  citations_url: StringValue.describe('URL prefix for citation links.'),
  rag_feature_config_id: StringValue.describe(
    'RAG feature configuration identifier. Typically a UUID-based identifier.'
  ),
  citations_enabled: BooleanValue.describe(
    'Whether to include citations in responses.'
  ),
})
  .describe(
    'Knowledge and citation configuration for RAG-based question answering.'
  )
  .example(
    `knowledge:
    citations_url: "https://help.example.com"
    rag_feature_config_id: "my_knowledge_base"
    citations_enabled: True`
  );

// Type parameters (fields, value, constraints) are expressed via a nested `type:`
// block on each input rather than as direct siblings of input metadata.
//
// The `fields:` TypedMap and the TypeDescriptor reference each other cyclically
// (fields contains inputs which contain type descriptors which contain fields).
// We use deferred proxies to break the cycle.

const _inputsBlockHolder: { block?: FieldType } = {};

const _fieldsMetadata: FieldMetadata = {
  description:
    'Nested parameters of this object input. Each entry is itself an input declaration.',
};

const _fieldsRef = new Proxy({} as FieldType, {
  get(_target, prop, receiver) {
    const block = _inputsBlockHolder.block;
    if (!block) {
      throw new Error(
        'ResponseFormatInputsBlock accessed before initialization'
      );
    }
    if (prop === '__metadata') return _fieldsMetadata;
    return Reflect.get(block, prop, receiver);
  },
  has(_target, prop) {
    if (prop === '__metadata') return true;
    const block = _inputsBlockHolder.block;
    return block ? Reflect.has(block, prop) : false;
  },
}) as FieldType;

// Deferred proxy for the TypeDescriptor (needed for recursive `value:` field)
const _typeDescriptorHolder: { field?: FieldType } = {};

const _typeDescriptorRef = new Proxy({} as FieldType, {
  get(_target, prop, receiver) {
    const field = _typeDescriptorHolder.field;
    if (!field) {
      throw new Error(
        'ResponseFormatTypeDescriptor accessed before initialization'
      );
    }
    return Reflect.get(field, prop, receiver);
  },
  has(_target, prop) {
    const field = _typeDescriptorHolder.field;
    return field ? Reflect.has(field, prop) : false;
  },
}) as FieldType;

// Type parameter schemas: what nested fields are allowed for each type keyword.
// - list → value: (recursive TypeDescriptor for element type)
// - object → fields: (recursive TypedMap of inputs)
const TYPE_PARAMETER_SCHEMAS: Record<string, Record<string, FieldType>> = {
  list: {
    value: _typeDescriptorRef,
    min_items: NumberValue.describe('Minimum number of array items.'),
    max_items: NumberValue.describe('Maximum number of array items.'),
  },
  object: {
    description: StringValue.describe('Description of this object type.'),
    fields: _fieldsRef,
  },
  string: {
    enum: ExpressionSequence().describe('Allowed values.'),
    min_length: NumberValue.describe('Minimum string length.'),
    max_length: NumberValue.describe('Maximum string length.'),
  },
  number: {
    enum: ExpressionSequence().describe('Allowed values.'),
    minimum: NumberValue.describe('Minimum numeric value.'),
    maximum: NumberValue.describe('Maximum numeric value.'),
  },
  integer: {
    enum: ExpressionSequence().describe('Allowed values.'),
    minimum: NumberValue.describe('Minimum numeric value.'),
    maximum: NumberValue.describe('Maximum numeric value.'),
  },
  boolean: {},
  date: {},
  datetime: {},
  id: {},
};

// Create the actual TypeDescriptor field type
const ResponseFormatTypeDescriptor = TypeDescriptor({
  primitiveTypes: AGENTSCRIPT_PRIMITIVE_TYPES,
  typeParameterSchemas: TYPE_PARAMETER_SCHEMAS,
}).describe(
  'Type specification for this input. Use for complex types (list, object with fields).'
);

// Resolve the deferred TypeDescriptor reference
_typeDescriptorHolder.field = ResponseFormatTypeDescriptor;

// Properties block for response format input fields.
// Extends InputPropertiesBlock to inherit: label, description, is_required.
// Type parameters (fields, value, constraints) are under the `type:` block.
export const ResponseFormatInputPropertiesBlock = InputPropertiesBlock.extend(
  {
    schema: StringValue.describe(
      'Schema URI for input validation (e.g., "messaging_component://FormName" or "lightning_web_component://acme__MenuCard").'
    ),
    type: ResponseFormatTypeDescriptor,
  },
  {
    symbol: { kind: SymbolKind.Object, noRecurse: true },
  }
).describe('Properties for a response format input field.');

// Typed map for response format inputs (supports all primitive types).
// allowTypelessEntries permits entries with no colinear type (type comes from the `type:` block).
export const ResponseFormatInputsBlock = TypedMap(
  'ResponseFormatInputsBlock',
  ResponseFormatInputPropertiesBlock,
  { primitiveTypes: AGENTSCRIPT_PRIMITIVE_TYPES, allowTypelessEntries: true }
).describe('Structured input schema for response format definitions.');

// Resolve the deferred `fields` reference to the inputs TypedMap.
_inputsBlockHolder.block = ResponseFormatInputsBlock;

// Response format definition block
export const ResponseFormatBlock = NamedBlock(
  'ResponseFormatBlock',
  {
    label: StringValue.describe(
      'Human-readable label for the format. Not provided to the LLM.'
    ),
    description: StringValue.describe(
      'Tells the LLM when to pick this format over others. Write it as ' +
        'selection guidance: e.g., "Use this when presenting 2–6 choices ' +
        'for the user to pick from."'
    ).required(),
    source: StringValue.describe(
      'Source identifier for an existing format (e.g., "SurfaceAction__MessagingChoices").'
    ),
    target: StringValue.describe(
      'Target URI for custom format (e.g., "apex://SomeApex").'
    ),
    // Clone first: `.describe()` mutates metadata in place, and the bare
    // `ResponseFormatInputsBlock` is shared with every input's `fields:`.
    inputs: ResponseFormatInputsBlock.clone().describe(
      'Structured input schema for this response format.'
    ),
    a2ui: A2UIBlock.describe(
      'A2UI layout for rendering this response format on A2UI-capable clients.'
    ),
  },
  {
    symbol: { kind: SymbolKind.Method },
    scopeAlias: 'response_formats',
    capabilities: ['invocationTarget'],
  }
)
  .describe('Response format definition with schema and target.')
  .example(
    `    response_formats:
        # Custom format with structured input schema
        custom_choices:
            description: "A response action containing UI components. Use this to prompt the
            user to select one of many simple available choices with images."
            target: "apex://ChoicesHandler"
            inputs:
                message: string
                    description: "The message text"
                    is_required: True
                choices: list[string]
                    is_required: True
                title: string
                    description: "Heading for the options"
                    is_required: True`
  );

// Collection of response format definitions (matches ActionsBlock structure)
export const ResponseFormatsBlock = CollectionBlock(
  ResponseFormatBlock
).describe('Collection of response format definitions.');

// Available format block (reference only - no additional fields)
export const AvailableFormatBlock = NamedBlock(
  'AvailableFormatBlock',
  {},
  {
    colinear: ExpressionValue.resolvedType('invocationTarget'),
    symbol: { kind: SymbolKind.Method },
    scopeAlias: 'response_actions',
  }
)
  .describe('Response format made available to the LLM for selection.')
  .example(
    `response_actions:
            messaging_rich_link: @response_formats.messaging_rich_link
            messaging_choices: @response_formats.messaging_choices`
  );

export const AvailableFormatsBlock = CollectionBlock(
  AvailableFormatBlock
).describe('Formats available to the LLM for non-deterministic selection.');

// Connection-level reasoning block
export const ConnectionReasoningBlock = Block(
  'ConnectionReasoningBlock',
  {
    instructions: StringValue.describe(
      'Connection-level instructions for the agent. Supports {!<expression>} template interpolation.'
    ),
    response_actions: AvailableFormatsBlock.describe(
      'Response format tools available to the LLM for non-deterministic selection during reasoning.'
    ),
  },
  { symbol: { kind: SymbolKind.Namespace } }
).describe('Reasoning configuration for the connection.');

export const ConnectionBlock = NamedBlock(
  'ConnectionBlock',
  {
    label: StringValue.describe('Display label for the connection.').accepts([
      'StringLiteral',
    ]),
    description: StringValue.describe('Description of the connection purpose.'),
    source: StringValue.describe('Source identifier for the connection.'),
    inputs: AFConnectionInputsBlock.describe(
      'Parameters defined by connection owners.'
    ),
    additional_system_instructions: SystemInstructionValue.describe(
      'Additional system instructions appended to the system instructions while this connection is active. Supports {!<expression>} template interpolation and if/else conditionals.'
    ),
    reasoning: ConnectionReasoningBlock.describe(
      'Reasoning configuration with instructions and available formats.'
    ),
    response_formats: ResponseFormatsBlock.describe(
      'Response format definitions for this connection.'
    ),
    capabilities: ConnectionCapabilitiesBlock.describe(
      'Client capabilities supported by this connection.'
    ),
    adaptive_response_allowed: BooleanValue.describe(
      'Whether adaptive responses are allowed for this connection.'
    ),
    escalation_message: StringValue.describe(
      'Message sent when escalating to a human agent. Supports {!<expression>} template interpolation.'
    ),
    outbound_route_type: StringValue.describe(
      'Type of outbound route (e.g., "OmniChannelFlow").'
    ),
    outbound_route_name: StringValue.describe(
      'Name of outbound route (e.g., "flow://Route_to_Agent").'
    ),
  },
  {
    symbol: { kind: SymbolKind.Interface },
    scopeAlias: 'connection',
  }
)
  .describe('External connection configuration.')
  .example(
    `connection service_email:
    label: "Email Connection"
    description: "Connection for email channels"

    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route"

    inputs:
        legal_disclosure: string = "this is a disclosure"
            description: "Legal disclosure message"

    additional_system_instructions: |
        Use recipient name if provided

    reasoning:
        instructions: |
            Always append {!@inputs.legal_disclosure}
            Use {!@response_actions.choices} for multiple choice responses

        response_actions:
            choices: @response_formats.email_choices
            rich_link: @response_formats.email_rich_link

    response_formats:
        email_choices:
            description: "Multiple choice format"
            source: "response_format://SurfaceAction__EmailTextChoices"

        email_rich_link:
            source: "response_format://SurfaceAction__EmailTextRichLink"`
  );

export const ConnectionsBlock = NamedCollectionBlock(ConnectionBlock);

const McpServerHeadersBlock = Block(
  'McpServerHeadersBlock',
  {},
  {
    wildcardPrefixes: [{ prefix: '', fieldType: NullableStringValue }],
  }
).describe(
  'HTTP headers sent with requests to this server, keyed by header name. Header names keep their authored spelling; quote names that contain a hyphen (e.g., "x-trace": "on"). Values are strings or None.'
);

const McpServerParamsBlock = Block(
  'McpServerParamsBlock',
  {},
  {
    wildcardPrefixes: [{ prefix: '', fieldType: ScalarValue }],
  }
).describe(
  'Additional parameters passed to the runtime for this server, as key-value pairs. Values must be strings, numbers, booleans, or None.'
);

export const McpServerBlock = NamedBlock('McpServerBlock', {
  target: StringValue.describe(
    'Registry reference to the MCP server, in the form "mcp://<Registry_Name>". The Registry entry defines the server connection and the tools allowlisted for it.'
  )
    .minLength(1)
    .required(),
  read_timeout_seconds: NumberValue.describe(
    'Read timeout in seconds for calls to this server. Must be a positive integer. When omitted, the runtime default applies.'
  )
    .exclusiveMin(0)
    .multipleOf(1),
  headers: McpServerHeadersBlock,
  params: McpServerParamsBlock,
}).describe('An MCP server the agent can connect to, keyed by server name.');

export const McpServersBlock = NamedCollectionBlock(McpServerBlock)
  .describe('Collection of MCP servers available to the agent.')
  .example(
    `mcp_servers:
    weather_server:
        target: "mcp://Weather"
        read_timeout_seconds: 30
        headers:
            "x-trace": "on"
            "X-Unset": None
        params:
            no_tool_validation: True
            max_retries: 3
    inventory_server:
        target: "mcp://Inventory"`
  );

export const ModalityBlock = NamedBlock('ModalityBlock').variant(
  'voice',
  VoiceModalitySchema
);

const ModalitiesBlock = NamedCollectionBlock(ModalityBlock);

export const AgentforceSchema = {
  ...AgentScriptSchema,
  actions: AFActionsBlock,
  system: AFSystemBlock,
  config: AFConfigBlock,
  variables: AFVariablesBlock,
  model_config: ModelConfigBlock.describe(
    'Default model configuration for the agent. Can be overridden at topic level.'
  ).example(
    `model_config:
    model: "model://sfdc_ai__DefaultGPT4"
    params:
        temperature: 0.7
        max_tokens: 2000`
  ),
  processors: ProcessorsBlock.example(
    `processors:
    model_config:
        model: "model://sfdc_ai__DefaultGPT4OmniMini"
    output:
        groundedness:
            model_config:
                model: "model://sfdc_ai__DefaultGPT4"`
  ),
  knowledge: KnowledgeBlock,
  connection: ConnectionsBlock,
  mcp_servers: McpServersBlock,
  connected_subagent: NamedCollectionBlock(ConnectedSubagentBlock),
  live: LiveBlock,
  modality: ModalitiesBlock,
  access: AccessBlock,
  context: ContextBlock,
  skill_definitions: AFSkillDefinitionsBlock.example(
    `skill_definitions:
    myStoredSkill:
        target: "skill://Helper_v1"
    myInlineSkill:
        instructions: "# Helper\\nInline body."
        description: "Helper skill"`
  ),
  subagent: NamedCollectionBlock(
    AFSubagentBlock.clone().example(
      `subagent Order_Management:
    description: "Handles order lookups, updates, and summaries"

    system:
        instructions: "Focus on helping the user with their order. Never expose internal record IDs."

    before_reasoning:
        if @variables.verified is not True:
            transition to @subagent.Identity

    actions:
        Lookup_Order:
            description: "Retrieve order details"
            require_user_confirmation: False
            include_in_progress_indicator: True
            progress_indicator_message: "Looking up your order..."
            inputs:
                order_number: string
                    description: "The order number to look up"
                    is_required: True
                    is_user_input: True
            outputs:
                status: string
                    description: "Order status"
                    is_displayable: True
                order_id: string
                    description: "Internal order record ID"
                    is_displayable: False
                    filter_from_agent: True
            target: "flow://Lookup_Order"

    reasoning:
        instructions: ->
            | Ask for the Order Number and call {!@actions.lookup_order}.
              Summarize: status, items, delivery info.
        actions:
            lookup_order: @actions.Lookup_Order
                with order_number=...
                set @variables.status = @outputs.status
                set @variables.order_id = @outputs.order_id

            go_to_return: @utils.transition to @subagent.Return_Management
                description: "If user wants to return items"

    after_reasoning:
        set @variables.request_count = @variables.request_count + 1`
    )
  ),
  start_agent: NamedCollectionBlock(
    AFStartAgentBlock.clone().example(
      `start_agent topic_selector:
    label: "Topic Selector"
    description: "Welcome user and route to the right topic"
    reasoning:
        instructions: ->
            | Welcome the user. Analyze their request and route accordingly:
              {!@actions.go_to_orders}: For order lookups and updates
              {!@actions.go_to_returns}: For return requests
              {!@actions.go_to_escalation}: When user is upset or asks for a person
        actions:
            go_to_orders: @utils.transition to @subagent.Order_Management
                description: "Handle order inquiries"
                available when @variables.verified == True
            go_to_returns: @utils.transition to @subagent.Return_Management
                description: "Handle return requests"
                available when @variables.verified == True
            go_to_escalation: @utils.transition to @subagent.escalation
                description: "Escalate to human agent"`
    )
  ).singular(),
  topic: NamedCollectionBlock(
    AFTopicBlock.clone().example(
      `topic Order_Management:
    description: "Handles order lookups, updates, and summaries"

    actions:
        Lookup_Order:
            description: "Retrieve order details"
            target: "flow://Lookup_Order"

    reasoning:
        instructions: ->
            | Help the user with their order.
        actions:
            lookup_order: @actions.Lookup_Order
                with order_number=...`
    )
  ).deprecated('Replace topic with subagent.', { replacement: 'subagent' }),
  orchestrator: NamedCollectionBlock(AFOrchestratorBlock).singular(),
  workflow: NamedCollectionBlock(AFWorkflowProcedureBlock),
} satisfies Record<string, FieldType>;

export type AgentforceSchema = typeof AgentforceSchema;

/** Fully-parsed AgentForce document with CST metadata. */
export type ParsedAgentforce = Parsed<InferFields<typeof AgentforceSchema>> &
  AstRoot;

/** Pre-built reverse lookup: block `__kind` → schema key. */
export const AgentforceKindToSchemaKey = buildKindToSchemaKey(
  AgentforceSchema as Record<string, FieldType>
);

export const AgentforceSchemaAliases: Record<string, string> = {
  ...AgentScriptSchemaAliases,
};

export const AgentforceSchemaInfo: SchemaInfo = {
  schema: AgentforceSchema as Record<string, FieldType>,
  aliases: AgentforceSchemaAliases,
  globalScopes: {
    ...AgentScriptSchemaInfo.globalScopes,
    MessagingSession: new Set(['MessagingEndUserId', 'Id', 'EndUserLanguage']),
    MessagingEndUser: new Set(['ContactId']),
    VoiceCall: new Set(['Id']),
  },
  // start_agent blocks are reachable via both @topic.X and @subagent.X
  extraNamespaceKeys: {
    topic: ['start_agent'],
  },
};

export const agentforceSchemaContext: SchemaContext =
  createSchemaContext(AgentforceSchemaInfo);
