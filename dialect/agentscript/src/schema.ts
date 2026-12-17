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
  SymbolKind,
  StringValue,
  BooleanValue,
  ExpressionValue,
  ExpressionSequence,
  SequenceNode,
  StringLiteral,
  Identifier,
  ListLiteral,
  ProcedureValue,
  createSchemaContext,
  VariablesBlock,
  ActionsBlock,
  ReasoningActionBlock,
  InputsBlock,
  OutputsBlock,
  withCst,
  parseResult,
  emitIndent,
  typeMismatchDiagnostic,
} from '@agentscript/language';
import { SystemInstructionValue } from './system-instruction-value.js';
import { WelcomeMessageValue } from './welcome-message-value.js';

import type {
  Diagnostic,
  Dialect,
  EmitContext,
  Expression,
  FieldType,
  SchemaInfo,
  SchemaContext,
  GlobalScopeMemberDecl,
} from '@agentscript/language';
import { toRange, type SyntaxNode } from '@agentscript/types';

export {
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
} from '@agentscript/language';

export type {
  VariableModifier,
  AgentScriptPrimitiveType,
} from '@agentscript/language';

export const MessagesBlock = Block('MessagesBlock', {
  welcome: WelcomeMessageValue.describe(
    'Welcome message shown to the user. Supports {!<expression>} interpolation and conditional welcome text.'
  ),
  error: StringValue.describe('Error message shown on failure.').required(),
})
  .describe('Pre-defined message templates.')
  .example(
    `messages:
    welcome: "Hello! How can I help you today?"
    error: "Sorry, something went wrong. Please try again."`
  );

export const SystemBlock = Block(
  'SystemBlock',
  {
    instructions: SystemInstructionValue.describe(
      'System-level instructions for the agent. Supports {!<expression>} interpolation and conditional instruction text.'
    ),
    messages: MessagesBlock.describe(
      'Default messages for certain situations (e.g., welcome, error).'
    ),
    strip_salesforce_instructions: BooleanValue.describe(
      'When True, the default Salesforce system instructions are stripped. Set at the top-level `system` block to apply to every subagent, or at a subagent-level `system` block to override for that subagent.'
    ),
  },
  { symbol: { kind: SymbolKind.Namespace } }
)
  .describe(
    'System-level instructions and messages that interact with the user.'
  )
  .example(
    `system:
    instructions: |
        You are a helpful, professional assistant for customer support.
        Always be polite, concise, and reassuring.
    messages:
        welcome: "Hello! How can I help you today?"
        error: "Sorry, something went wrong. Please try again."`
  );

export const ConfigBlock = Block('ConfigBlock', {
  description: StringValue.describe('Agent description. Defaults to label.'),
  agent_type: StringValue.describe(
    'Agent type discriminator. Standard agents omit this or use their product type; ' +
      'goal-based agents (AgentIQ) use "GoalBasedAgent". Any valid backend agent type is accepted.'
  )
    .accepts(['StringLiteral'])
    .suggest(['GoalBasedAgent']),
})
  .describe('High-level agent configuration.')
  .example(
    `config:
    agent_name: "My_Agent"
    description: "An AI assistant for customer support"`
  );

/**
 * Normalize a single parsed locale expression to a {@link StringLiteral}.
 *
 * AgentScript is YAML-inspired, so a locale may be written three equivalent
 * ways — quoted (`- "en_GB"`), bare (`- en_GB`), or as an inline-list member
 * (`["en_GB", ...]`). All are accepted and normalized to a `StringLiteral` so
 * downstream consumers (emit, compiler) handle a single representation.
 *
 * Normalizing a bare word here — rather than returning the {@link Identifier}
 * the parser produced — is also what keeps it out of the identifier-validation
 * lint pass: that pass only flags standalone `Identifier` nodes, so a locale
 * that never becomes an `Identifier` in the AST is never mistaken for an
 * undefined reference (the `'en_GB' is not a defined value` error).
 *
 * Non-string forms (numbers, booleans, references, lists) are rejected with a
 * type-mismatch attached to the node so the editor surfaces it.
 */
function normalizeLocale(expression: Expression, node: SyntaxNode) {
  if (expression instanceof StringLiteral) {
    return parseResult(withCst(expression, node), []);
  }
  if (expression instanceof Identifier) {
    // Bare word (e.g. `- en_GB`): accept it as the quoted equivalent.
    return parseResult(withCst(new StringLiteral(expression.name), node), []);
  }
  // Attach the diagnostic to the node itself, not just the returned list:
  // `LanguageService`/`collectDiagnostics` only surface node-attached
  // diagnostics, so a list-only diagnostic would be dropped and the bad locale
  // would silently vanish in the editor. Push the same object into both
  // channels — `parseAndLint` dedupes by identity.
  const placeholder = withCst(new StringLiteral(''), node);
  const diagnostic = typeMismatchDiagnostic(
    toRange(node),
    `Expected a locale string (e.g. "en_GB" or en_GB), got ${expression.__describe()}`,
    'StringLiteral',
    expression.__kind
  );
  placeholder.__diagnostics.push(diagnostic);
  return parseResult(placeholder, [diagnostic]);
}

/**
 * A single locale in a locale list. Accepts quoted (`"en_GB"`) and bare
 * (`en_GB`) forms, both normalized to a {@link StringLiteral}.
 */
const LocaleValue = {
  __fieldKind: 'Primitive' as const,
  __accepts: ['StringLiteral', 'Identifier'] as const,
  parse(node: SyntaxNode, dialect: Dialect) {
    return normalizeLocale(dialect.parseExpression(node), node);
  },
  emit(value: StringLiteral, ctx: EmitContext) {
    return value.__emit(ctx);
  },
} satisfies FieldType<StringLiteral>;
const LocaleSequenceValue = ExpressionSequence(LocaleValue);

/**
 * Additional supported locales. AgentScript is YAML-inspired, so three
 * equivalent forms are accepted, all normalized to the same SequenceNode of
 * {@link StringLiteral} members:
 *
 *   - block list, quoted or bare:  `- "fr"` / `- fr`
 *   - inline list:                 `["fr", "de"]`
 *
 * The comma-separated string (`"fr, de"`) is also accepted and normalized to
 * the same shape. All forms are equally valid — none is warned about.
 *
 * Every accepted form normalizes to a `SequenceNode` for downstream consumers,
 * but emit is a lossless round-trip: inline forms (scalar string, comma string,
 * inline list) are reproduced verbatim from the original CST rather than
 * expanded into a block list. See `emitField` below.
 *
 * Type-mismatch diagnostics on bad members are attached to the SequenceNode's
 * `__diagnostics`, not just returned in the list. Sequence fields (unlike
 * Primitive fields — see the auto-attach in dialect.ts) are not auto-attached,
 * so a list-only diagnostic is dropped by `LanguageService`/`collectDiagnostics`
 * and the editor shows nothing. Push the same object into both channels —
 * `parseAndLint` dedupes by identity.
 */
const AdditionalLocalesValue = {
  __fieldKind: 'Sequence' as const,
  __metadata: {
    description: 'Additional supported locales.',
    example: `additional_locales:
    - "fr"
    - "de"`,
  },
  parse(node: SyntaxNode, dialect: Dialect) {
    // Block-list syntax (`- fr` / `- "fr"`) — members validated by LocaleValue.
    if (node.namedChildren.some(child => child.type === 'sequence_element')) {
      return LocaleSequenceValue.parse(node, dialect);
    }

    const expression = dialect.parseExpression(node);

    // Inline-list syntax (`["fr", "de"]`): normalize each member the same way
    // block-list members are normalized (quoted or bare accepted).
    if (expression instanceof ListLiteral) {
      const locales: StringLiteral[] = [];
      const diagnostics: Diagnostic[] = [];
      for (const element of expression.elements) {
        const elementNode = element.__cst?.node ?? node;
        const result = normalizeLocale(element, elementNode);
        locales.push(result.value as StringLiteral);
        diagnostics.push(...result.diagnostics);
      }
      const sequence = withCst(new SequenceNode(locales), node);
      sequence.__diagnostics.push(...diagnostics);
      return parseResult(sequence, diagnostics);
    }

    // Comma-separated string (`"fr, de"`): normalized to the same shape.
    if (expression instanceof StringLiteral) {
      const locales = expression.value
        .split(',')
        .map(locale => locale.trim())
        .filter(Boolean)
        .map(locale => new StringLiteral(locale));
      return parseResult(withCst(new SequenceNode(locales), node), []);
    }

    // Any other scalar (number, boolean, reference) is not a valid locale list.
    const rejected = withCst(new SequenceNode(), node);
    const diagnostic = typeMismatchDiagnostic(
      toRange(node),
      `Expected a list of locale strings, got ${expression.__describe()}`,
      'StringLiteral',
      expression.__kind
    );
    rejected.__diagnostics.push(diagnostic);
    return parseResult(rejected, [diagnostic]);
  },
  emit(value: SequenceNode, ctx: EmitContext) {
    return LocaleSequenceValue.emit(value, ctx);
  },
  emitField(key: string, value: SequenceNode, ctx: EmitContext) {
    // Lossless round-trip: when the source used an inline form (scalar string,
    // comma-separated string, or inline list) rather than a block list,
    // reproduce it verbatim from the original CST instead of expanding into a
    // normalized block list. A block list — or a programmatically built node
    // with no CST — falls through to the canonical block-list emit.
    const node = value.__cst?.node;
    const isBlockList = node?.namedChildren.some(
      child => child.type === 'sequence_element'
    );
    if (node && !isBlockList) {
      return `${emitIndent(ctx)}${key}: ${node.text}`;
    }
    return LocaleSequenceValue.emitField!(key, value, ctx);
  },
} satisfies FieldType<SequenceNode>;

export const LanguageBlock = Block('LanguageBlock', {
  adaptive: BooleanValue.describe(
    'When True, the agent infers the locale from the user and other language fields are ignored.'
  ),
  default_locale: StringValue.describe(
    'The primary locale for the agent (e.g., "en_US", "de", "fr").'
  ),
  additional_locales: AdditionalLocalesValue,
  all_additional_locales: BooleanValue.describe(
    'Whether to support all available locales.'
  ),
})
  .describe('Locale and language configuration.')
  .example(
    `language:
    default_locale: "en_US"
    additional_locales:
        - "fr"
        - "de"
    all_additional_locales: True`
  );

const DialectReasoningActionBlock = ReasoningActionBlock.extend(
  {},
  { colinear: ExpressionValue.resolvedType('invocationTarget') }
);
const DialectReasoningActionsBlock = CollectionBlock(
  DialectReasoningActionBlock
).describe('Collection of reasoning action bindings.');

export const ReasoningBlock = Block(
  'ReasoningBlock',
  {
    instructions: ProcedureValue.describe(
      'Procedural instructions for the reasoning loop. Supports templating and directives.'
    ),
    actions: DialectReasoningActionsBlock.describe(
      'Actions available to the agent during the reasoning loop.'
    ),
  },
  { symbol: { kind: SymbolKind.Namespace } }
)
  .describe("Instructions and actions for the agent's reasoning loop.")
  .example(
    `    reasoning:
        instructions: ->
            # Conditional logic can be embedded in instructions
            if @variables.checked_loyalty_tier == False:
                run @actions.Get_Loyalty_Tier
                    with member_email = @variables.member_email
                    set @variables.loyalty_tier = @outputs.loyalty_tier
                set @variables.checked_loyalty_tier = True
            if @variables.loyalty_tier != "Premium":
                | Basic members are not eligible for returns. Apologize and
                  explain alternatives like exchanges or store credit.
            else:
                | If the user wants a return, confirm which order and process
                  with {!@actions.create_return}.

            # Main instructions use {!@variables.x} and {!@actions.Name} for interpolation
            | Analyze the user's request. Use {!@actions.lookup_order} to retrieve
              order details. Current status: {! @variables.request_status }
        actions:
            # Bind an action — LLM can invoke during reasoning
            lookup_order: @actions.Lookup_Order
                with order_number=@variables.order_number
                set @variables.status = @outputs.status
                set @variables.order_id = @outputs.order_id

            # LLM slot-filled input (... = LLM provides the value from conversation)
            search: @actions.Search_Products
                with query=...
                set @variables.results = @outputs.products

            # Conditional availability guard
            create_return: @actions.Create_Return
                available when @variables.return_eligible == True
                with order_id = @variables.order_id
                set @variables.rma_number = @outputs.rma_number

            # Chained run — execute a follow-up action after the first completes
            lookup_by_email: @actions.Lookup_Order_By_Email
                with email=@variables.member_email
                set @variables.order_number = @outputs.order_number
                run @actions.Lookup_Order
                    with order_number=@variables.order_number
                    set @variables.status = @outputs.status

            # Transition to another subagent
            go_to_returns: @utils.transition to @subagent.Return_Management
                description: "Route to returns when user wants to return items"
                available when @variables.verified is True

            # Set variables from conversation (LLM fills values)
            capture_info: @utils.setVariables
                description: "Capture customer information from conversation"
                with member_email=...
                with member_number=...

            # Escalate to a human agent
            escalate: @utils.escalate
                description: "Hand off to a live human agent"`
  );

export const baseSubagentFields = {
  label: StringValue.describe('Display label shown in the UI.')
    .accepts(['StringLiteral'])
    .displayLabelField(),
  description: StringValue.describe(
    'Block description. Influences transitions to this block.'
  ).required(),
  system: SystemBlock.pick(['instructions', 'strip_salesforce_instructions']),
  actions: ActionsBlock.describe('Action definitions available to this block.'),
  bundles: ExpressionSequence().describe(
    'Node-level bundle references, e.g. @bundles.targeting. ' +
      'Each entry must reference a top-level bundle declared in the bundles block.'
  ),
  reasoning: ReasoningBlock.describe(
    'Reasoning block containing instructions and actions for the agent reasoning loop.'
  ),
  schema: StringValue.describe(
    'URI identifying the subagent schema variant (e.g., "node://CustomSubagent"). When specified, enables custom field validation.'
  )
    .pattern(/^node:\/\/\S+$/)
    .accepts(['StringLiteral']),
};

/**
 * Default subagent fields adding the pre/post reasoning hooks.
 * Used by SubagentBlock and StartAgentBlock for standard agent behavior.
 */
export const defaultSubagentFields = {
  ...baseSubagentFields,
  before_reasoning: ProcedureValue.describe(
    'Procedures that run before the reasoning loop starts, once per turn.'
  )
    .omitArrow()
    .disallowTemplates(
      'Templates are for LLM instructions and should only be used in reasoning.instructions.'
    ),
  after_reasoning: ProcedureValue.describe(
    'Procedures that run after the reasoning loop completes, once per turn.'
  )
    .omitArrow()
    .disallowTemplates(
      'Templates are for LLM instructions and should only be used in reasoning.instructions.'
    ),
};

/**
 * Custom subagent fields for schema variants.
 * Adds the BYON-only fields (parameters, on_init, on_exit) on top of
 * baseSubagentFields. Each variant supplies its own `reasoning` (e.g.
 * `BYONReasoningBlock` for actions-only).
 *
 * Used when registering custom schema variants with .variant() / .variantMatch().
 */
export const customSubagentFields = {
  ...baseSubagentFields,
  parameters: Block('ParametersBlock', {}).describe(
    'Custom parameters for schema variants. Structure is defined by the schema variant.'
  ),
  on_init: ProcedureValue.describe(
    'Procedures that run when the subagent is initialized.'
  )
    .omitArrow()
    .disallowTemplates(
      'Templates are for LLM instructions and should only be used in reasoning.instructions.'
    ),
  on_exit: ProcedureValue.describe(
    'Procedures that run when the subagent is exited from.'
  )
    .omitArrow()
    .disallowTemplates(
      'Templates are for LLM instructions and should only be used in reasoning.instructions.'
    ),
};

const baseAgentOpts = {
  allowAnonymous: true,
  capabilities: ['invocationTarget', 'transitionTarget'] as const,
};

export const SubagentBlock = NamedBlock(
  'SubagentBlock',
  { ...defaultSubagentFields },
  {
    scopeAlias: 'subagent',
    ...baseAgentOpts,
  }
).describe('A subagent defining agent logic with actions and reasoning.');

export const StartAgentBlock = NamedBlock(
  'StartAgentBlock',
  { ...defaultSubagentFields },
  {
    scopeAlias: 'subagent',
    ...baseAgentOpts,
  }
).describe('The entry-point agent block.');

export const ConnectedSubagentBlock = NamedBlock(
  'ConnectedSubagentBlock',
  {
    target: StringValue.accepts(['StringLiteral'])
      .describe(
        'URI identifying the connected agent (e.g., "agent://Agent_Name").'
      )
      .required()
      .pattern(/^[a-zA-Z][a-zA-Z0-9_]*:\/\/\S+$/),
    label: StringValue.describe(
      'Human-readable label for the connected agent.'
    ),
    description: StringValue.describe(
      "Description of the connected agent's capabilities or when it should be called."
    ),
    loading_text: StringValue.describe(
      'Message to display while the connected agent is executing.'
    ),
    inputs: InputsBlock,
    outputs: OutputsBlock.describe(
      'Outputs to read back from the related agent after it returns. ' +
        'Each entry has a name and a type. ' +
        'The name is the name of the output to read back. ' +
        'The type is the expected type of the output on the related agent. ' +
        'Use `list[type]` when the value is a list of that type. ' +
        'For example `caseStatus: string` or `caseIds: list[id]`.'
    ),
    after_response: ProcedureValue.describe(
      'Procedures that run after the connected agent returns a response. ' +
        'Supports run/set/if/transition for post-response state updates and handoffs.'
    )
      .omitArrow()
      .disallowTemplates(
        'Templates are for LLM instructions; connected agents have no reasoning loop.'
      ),
    delegate_escalation: BooleanValue.describe(
      'When True (default), use the outbound flow and message of the connected subagent. ' +
        'When False, use the outbound flow and message of the orchestrator agent.'
    ),
  },
  { capabilities: ['invocationTarget', 'transitionTarget'] }
);

/** A named group of directives within a steps workflow procedure. */
export const WorkflowStepBlock = NamedBlock(
  'WorkflowStepBlock',
  {},
  {
    body: ProcedureValue,
    capabilities: ['transitionTarget'],
    symbol: { kind: SymbolKind.Method },
  }
).describe('A named, ordered group of workflow directives.');

/**
 * A named workflow containing an executable directive flow. Generic action
 * definitions live here; platform dialects extend actions with their metadata.
 */
export const WorkflowProcedureBlock = NamedBlock(
  'WorkflowProcedureBlock',
  {
    label: StringValue.describe('Display label shown in the UI.'),
    description: StringValue.describe(
      'Human-readable description of the workflow.'
    ).required(),
    actions: ActionsBlock.describe(
      'Action definitions scoped to this workflow. A workflow can only run its own actions.'
    ),
    steps: ProcedureValue,
    step: NamedCollectionBlock(WorkflowStepBlock).describe(
      'Named, ordered groups of workflow directives.'
    ),
  },
  {
    scopeAlias: 'workflow',
    isolatedNamespaces: ['actions'],
    capabilities: ['transitionTarget'],
    symbol: { kind: SymbolKind.Method },
  }
).describe('A named workflow containing an executable directive flow.');

/**
 * A workflow — a named, independently-executable unit defined in the scope of
 * the agent. A workflow takes exactly one of three forms: routed
 * deterministically to a specific subagent (`agent`, with an optional `prompt`
 * instruction alongside), executed with a free-form `prompt`, or a reference to
 * an externally-stored workflow via a `workflow://<name>` URI (`target`). The
 * `target` form mirrors a bundle reference and is mutually exclusive with
 * `agent`/`prompt`.
 */
export const WorkflowBlock = NamedBlock(
  'WorkflowBlock',
  {
    agent: ExpressionValue.describe(
      'Subagent (or connected subagent) this workflow routes to deterministically, e.g. @subagent.lead_generation.'
    ).resolvedType('invocationTarget'),
    prompt: StringValue.describe(
      'Instruction for this workflow. Required when no agent is set; optional additional context when agent is set.'
    ).accepts(['StringLiteral']),
    target: StringValue.accepts(['StringLiteral'])
      .describe(
        'URI identifying an externally-stored workflow, e.g. "workflow://lead_generation". ' +
          'Mutually exclusive with `agent` and `prompt`.'
      )
      .pattern(/^workflow:\/\/\S+$/),
  },
  {
    symbol: { kind: SymbolKind.Method },
    scopeAlias: 'workflows',
    capabilities: ['invocationTarget'],
  }
)
  .describe('A named, independently-executable workflow scoped to the agent.')
  .example(
    `workflows:
    lead_generation:
        agent: @subagent.lead_generation
    follow_up:
        agent: @subagent.outreach
        prompt: "Follow up on emails from last week that haven't received a reply."
    free_form:
        prompt: "Summarise recent activity for this account."
    stored:
        target: "workflow://account_summary"`
  );

/**
 * A trigger — fires a workflow on a cron schedule. Targets are always
 * references to a workflow (an agent-level workflow or a bundle-exposed one).
 * There can be one or more triggers per workflow.
 */
export const TriggerBlock = NamedBlock(
  'TriggerBlock',
  {
    schedule: StringValue.describe(
      'Cron schedule expression (e.g., "30 8 * * *").'
    )
      .accepts(['StringLiteral'])
      .required(),
    // AgentIQ validation checks the two supported target shapes:
    // @workflows.<workflow> and @bundles.<bundle>.workflows.<workflow>.
    // This cannot use resolvedType('invocationTarget'): bundle declarations
    // are namespaces, not callable targets themselves.
    target: ExpressionValue.describe(
      'Reference to the workflow to execute, e.g. @workflows.follow_up.'
    ).required(),
  },
  {
    symbol: { kind: SymbolKind.Event },
    scopeAlias: 'trigger',
  }
)
  .describe('A scheduled trigger that executes a workflow on a cron schedule.')
  .example(
    `trigger:
    daily_lead_gen:
        schedule: "30 8 * * *"
        target: @workflows.lead_generation`
  );

/**
 * A bundle reference — an agent-level declaration that makes a bundle
 * available to the agent. Bundles are stored as independent packages
 * and referenced by a `bundle://<name>` URI. Once referenced here, the
 * bundle's constructs (workflows, actions, and subagents) become addressable
 * via `@bundles.<name>`, including workflow invocation targets such as
 * `@bundles.<name>.workflows.<workflow>`.
 */
export const BundleBlock = NamedBlock(
  'BundleBlock',
  {
    target: StringValue.accepts(['StringLiteral'])
      .describe(
        'URI identifying the bundle, e.g. "bundle://prospecting". ' +
          'Matches the name of the bundle.'
      )
      .required()
      .pattern(/^bundle:\/\/\S+$/),
  },
  {
    symbol: { kind: SymbolKind.Namespace },
    scopeAlias: 'bundles',
  }
)
  .describe('A bundle the agent can load and route to.')
  .example(
    `bundles:
    prospecting:
        target: "bundle://prospecting"
    outreach:
        target: "bundle://outreach"`
  );

/**
 * The orchestrator — the primary entry point for a goal-based agent.
 * Contains optional top-level action definitions and an optional reasoning
 * block for LLM-facing instructions and reasoning tools. Aliased as `agent`.
 */
export const OrchestratorBlock = NamedBlock(
  'OrchestratorBlock',
  {
    actions: ActionsBlock.describe(
      'Action definitions available to the orchestrator during reasoning.'
    ),
    reasoning: ReasoningBlock.describe(
      'LLM-facing reasoning configuration: instructions and available tools.'
    ),
  },
  {
    scopeAlias: 'orchestrator',
    allowAnonymous: true,
    capabilities: ['invocationTarget', 'transitionTarget'],
  }
)
  .describe('The primary, LLM-driven entry point for a goal-based agent.')
  .example(
    `orchestrator agent:
    actions:
        lookup_account:
            description: "Look up an account by name"
            target: "flow://LookupAccount"
    reasoning:
        instructions: ->
            | You are a goal-based agent. Determine the user's intent and act.
        actions:
            lookup_account:
                description: "Look up an account"`
  );

export const AgentScriptSchema = {
  system: SystemBlock,
  config: ConfigBlock,
  variables: VariablesBlock,
  language: LanguageBlock,
  actions: ActionsBlock.describe(
    'Agent-level action definitions. Inherited by every subagent, which can reference them in reasoning actions.'
  ),
  workflow: NamedCollectionBlock(WorkflowProcedureBlock),
  workflows: NamedCollectionBlock(WorkflowBlock),
  bundles: NamedCollectionBlock(BundleBlock),
  trigger: NamedCollectionBlock(TriggerBlock),
  connected_subagent: NamedCollectionBlock(ConnectedSubagentBlock),
  start_agent: NamedCollectionBlock(
    StartAgentBlock.clone().example(
      `# Exactly one start_agent is required as the entry point
start_agent topic_selector:
    label: "Topic Selector"
    description: "Welcome user and route to the right subagent"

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
  orchestrator: NamedCollectionBlock(OrchestratorBlock).singular(),
  subagent: NamedCollectionBlock(
    SubagentBlock.clone().example(
      `# Additional subagents handle specific conversation areas
subagent Order_Management:
    description: "Handles order lookups, updates, and summaries"

    # Optional subagent-level system instruction override
    system:
        instructions: "Focus on helping the user with their order. Never expose internal record IDs."

    # before_reasoning runs BEFORE the LLM reasoning loop on every turn
    before_reasoning:
        if @variables.verified is not True:
            transition to @subagent.Identity
        # Run an action and store results in variables
        run @actions.Check_Business_Hours
            set @variables.is_business_hours = @outputs.is_business_hours

    # Action definitions — external actions the agent can call
    actions:
        Lookup_Order:
            description: "Retrieve order details"
            inputs:
                order_number: string
                    description: "The order number to look up"
                    is_required: True
                    is_user_input: True
            outputs:
                status: string
                    description: "Order status"
                items: string
                order_id: string
            target: "flow://Lookup_Order"

        Check_Business_Hours:
            description: "Check if it is currently business hours"
            inputs:
                query: string
            outputs:
                is_business_hours: boolean
                next_open_time: string
            target: "flow://Check_Business_Hours"

    reasoning:
        instructions: ->
            | Ask for the Order Number and call {!@actions.lookup_order}.
              Summarize: status, items, delivery info.
              Never show the Record ID: {!@variables.order_id}
        actions:
            lookup_order: @actions.Lookup_Order
                with order_number=...
                set @variables.status = @outputs.status
                set @variables.order_id = @outputs.order_id

            go_to_return: @utils.transition to @subagent.Return_Management
                description: "If user wants to return items"

    # after_reasoning runs AFTER the LLM reasoning loop on every turn
    after_reasoning:
        if @variables.severe_weather_alert:
            transition to @subagent.severe_weather_alerts
        set @variables.request_count = @variables.request_count + 1`
    )
  ),
} satisfies Record<string, FieldType>;

export type AgentScriptSchema = typeof AgentScriptSchema;

export const AgentScriptSchemaAliases: Record<string, string> = {
  start_agent: 'subagent',
  agent: 'orchestrator',
};

/**
 * Member surface offered on a resolved node reference inside an expression
 * (`@<nodeType>.<nodeName>.<member>`). Declared here, in the dialect, so the
 * names originate in schema data rather than a core literal. `output`
 * enumerates the node's structured output (located via the
 * `structuredOutputField` field marker); `input` is a non-enumerable
 * sub-surface.
 */
export const NodeMemberAccess = {
  members: ['input', 'output'] as const,
  outputMember: 'output',
} as const;

export const AgentScriptSchemaInfo: SchemaInfo = {
  schema: AgentScriptSchema as Record<string, FieldType>,
  aliases: AgentScriptSchemaAliases,
  nodeMemberAccess: NodeMemberAccess,
  // Global scopes are typed declarations: each member carries an optional
  // capability (so it flows through resolvedType validation) or a primitive
  // type (so it flows through type-mismatch checking), matching the way
  // @variables members are declared.
  globalScopes: {
    // Every @utils member is an invocationTarget — `run @utils.transition` etc.
    utils: new Map<string, GlobalScopeMemberDecl>([
      ['transition', { capability: 'invocationTarget' }],
      ['setVariables', { capability: 'invocationTarget' }],
      ['escalate', { capability: 'invocationTarget' }],
      ['end_session', { capability: 'invocationTarget' }],
    ]),
    // `last_reply` is a nested object exposing voice-barge-in state; its
    // sub-members are accessed as `@system_variables.last_reply.interrupted`
    // (boolean) and `.interrupted_heard_text` (string). The other scalar
    // members are flat typed leaves.
    //
    // `uploaded_files` is the list of user-uploaded files for the turn. Each
    // element is a File object (mirrors the agent-dsl `File` type — required
    // `id` and `file_url`, optional `name` and `mime_type`). Authors reach
    // elements via a subscript or slice —
    // `@system_variables.uploaded_files[0].id`,
    // `@system_variables.uploaded_files[0:3].file_url` — so it is registered
    // with the list-with-element-fields shape: the linter validates that
    // whatever attribute follows the subscript is one of the declared element
    // fields.
    system_variables: new Map<string, GlobalScopeMemberDecl>([
      ['user_input', { type: 'string' }],
      ['current_modality', { type: 'string' }],
      ['current_connection', { type: 'string' }],
      ['user_id', { type: 'string' }],
      [
        'last_reply',
        {
          subMembers: new Map<string, GlobalScopeMemberDecl>([
            ['interrupted', { type: 'boolean' }],
            ['interrupted_heard_text', { type: 'string' }],
          ]),
        },
      ],
      [
        'uploaded_files',
        {
          list: true,
          elementFields: new Set(['id', 'file_url', 'name', 'mime_type']),
        },
      ],
    ]),
  },
};

export const agentScriptSchemaContext: SchemaContext = createSchemaContext(
  AgentScriptSchemaInfo
);
