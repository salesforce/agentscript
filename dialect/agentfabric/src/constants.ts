/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Connection-kind vocabulary for the AgentFabric dialect, named after the
 * agentic-network entity a connection-target value points to (mirrors the
 * agent-network JSON-LD `@type`): an LLM provider, an MCP server, an agent,
 * or a broker. Consumed via the schema's `.connectionRef([...])` markers so
 * tooling (completion) can offer the available connections of the right kind
 * without sniffing the URI scheme or key name.
 *
 * The kind→URI-scheme mapping ({@link CONNECTION_KIND_SCHEME}) lives here too
 * (e.g. `agent` → `a2a://`) so a kind whose scheme differs from its name is
 * carried losslessly in one place.
 */
export const ConnectionKind = {
  LLM: 'llm',
  MCP: 'mcp',
  Agent: 'agent',
  Broker: 'broker',
} as const;

export type ConnectionKind =
  (typeof ConnectionKind)[keyof typeof ConnectionKind];

/**
 * Maps each {@link ConnectionKind} to the URI scheme its connection-target
 * values use in `.agent` source (e.g. `agent` → `a2a://...`). The scheme
 * is not always the kind name, so the mapping is carried explicitly here as
 * the single source of truth for both authoring (schema patterns) and tooling
 * (completion building `${scheme}://${name}`).
 */
export const CONNECTION_KIND_SCHEME: Record<ConnectionKind, string> = {
  [ConnectionKind.LLM]: 'llm',
  [ConnectionKind.MCP]: 'mcp',
  [ConnectionKind.Agent]: 'a2a',
  [ConnectionKind.Broker]: 'brokers',
};

/**
 * Top-level schema namespaces — the `@namespace` keys declared in
 * `AgentFabricSchema`. Centralized here so reference checks, transition-target
 * allowlists, and node enumeration share one vocabulary instead of repeating
 * bare strings. (Kept in lockstep with the schema keys by hand; deriving it
 * from the schema would create an import cycle since the schema imports this.)
 */
export const Namespace = {
  System: 'system',
  Config: 'config',
  Variables: 'variables',
  LLM: 'llm',
  Actions: 'actions',
  Trigger: 'trigger',
  Orchestrator: 'orchestrator',
  Subagent: 'subagent',
  Generator: 'generator',
  Executor: 'executor',
  Handoff: 'handoff',
  Router: 'router',
  Echo: 'echo',
} as const;

export type Namespace = (typeof Namespace)[keyof typeof Namespace];

/**
 * Namespaces whose entry blocks declare the `transitionTarget` capability —
 * the valid targets of a router route / switch transition. Shared by the
 * schema's `allowedNamespaces(...)` markers and the lint rules' target checks.
 *
 * TODO: derive from the schema itself (every top-level namespace whose entry
 * block declares `'transitionTarget'`) so adding a node kind doesn't require
 * editing this list by hand. (Moved here from schema.ts's ROUTER_TARGET_NAMESPACES.)
 */
export const TRANSITION_TARGET_NAMESPACES: Namespace[] = [
  Namespace.Orchestrator,
  Namespace.Subagent,
  Namespace.Generator,
  Namespace.Executor,
  Namespace.Handoff,
  Namespace.Router,
  Namespace.Echo,
];

/**
 * Type keywords valid in an output-structure property's `type:` field —
 * the JSON-schema 6-subset that AgentFabric's reasoning/generator outputs
 * support. Shared by the schema's `.enum(...)` marker (drives value
 * completion at the type position) and the output-structure lint rule
 * (rejects anything outside the set), so the authored vocabulary and the
 * validated vocabulary cannot drift.
 */
export const OUTPUT_JSON_SCHEMA_TYPES = [
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
] as const;

// Anchor-free identifier fragment for connection-target URIs; embed inside `^…$`.
export const AGENTFABRIC_IDENTIFIER_PATTERN =
  '[a-zA-Z][a-zA-Z0-9_.-]*[a-zA-Z0-9]';

// Group ids are free-form (UUIDs, reverse-domain names, ...): any run of letters,
// digits, `_`, `.` and `-`, with no constraint on the first or last character.
export const GROUP_ID_PATTERN = '[a-zA-Z0-9_.-]+';

// Anchor-free path fragment for the connection-target portion after the scheme
// (e.g. the `…` in `mcp://…`). Accepts one, two, or three `/`-separated
// identifier segments so that all three connection-reference shapes resolve:
//   - bare connection name — `myConnection`
//   - same-group qualified reference — `<assetId>/<name>`
//     (e.g. `projectA/myConnection`)
//   - fully-qualified cross-project reference — `<groupId>/<assetId>/<name>`
//     (e.g. `cocacola/projectA/myConnection`)
export const AGENTFABRIC_TARGET_PATTERN = `(?:${GROUP_ID_PATTERN}/${AGENTFABRIC_IDENTIFIER_PATTERN}/${AGENTFABRIC_IDENTIFIER_PATTERN}|(?:${AGENTFABRIC_IDENTIFIER_PATTERN}/)?${AGENTFABRIC_IDENTIFIER_PATTERN})`;

/**
 * The two Claude authoring kinds. `Anthropic` targets the first-party
 * Anthropic Messages API; `BedrockAnthropic` targets Claude hosted on AWS
 * Bedrock. Both share an identical author-facing parameter set and differ only
 * in the handler the runtime selects. Shared by the schema's `kind` enum /
 * discriminant variants and the Anthropic lint rules so the authored and
 * validated vocabularies cannot drift.
 */
export const AnthropicKind = {
  Anthropic: 'Anthropic',
  BedrockAnthropic: 'BedrockAnthropic',
} as const;

export type AnthropicKind = (typeof AnthropicKind)[keyof typeof AnthropicKind];

// Claude 4.7 or newer: `<family>-<major>[-<minor>]` with major >= 5, or major 4
// and minor >= 7. A trailing date (e.g. `-20251001`) never matches.
const CLAUDE_MODEL = String.raw`claude-[a-z]+-(?:(?:[5-9]|[1-9]\d+)(?:-\d{1,2})?|4-(?:[7-9]|[1-9]\d))`;

// Salesforce Models API names for Claude on Bedrock, served through an
// Anthropic-format Salesforce LLM model proxy: `<major><minor>` run together
// then the family, e.g. `...Claude47Opus` (4.7), `...Claude5Sonnet` (5),
// `...Claude55Haiku` (5.5). Same Claude 4.7+ floor as CLAUDE_MODEL.
const SFDC_AI_MODEL = String.raw`sfdc_ai__DefaultBedrockAnthropicClaude(?:4[7-9]|[5-9]\d?)[A-Z][a-z]+`;

/**
 * Model ids accepted by the `Anthropic` kind, e.g. `claude-sonnet-5` or
 * `sfdc_ai__DefaultBedrockAnthropicClaude5Sonnet`.
 */
export const ANTHROPIC_MODEL_PATTERN = new RegExp(
  `^(?:${CLAUDE_MODEL}|${SFDC_AI_MODEL})$`
);

/**
 * Model ids accepted by the `BedrockAnthropic` kind: Bedrock inference-profile
 * ids, e.g. `us.anthropic.claude-sonnet-5`, or
 * `sfdc_ai__DefaultBedrockAnthropicClaude5Sonnet`.
 */
export const BEDROCK_MODEL_PATTERN = new RegExp(
  `^(?:(?:us|global)\\.anthropic\\.${CLAUDE_MODEL}|${SFDC_AI_MODEL})$`
);

/** Fable models always think, so they reject `thinking: disabled`. */
export const THINKING_ALWAYS_ON_PATTERN =
  /^(?:(?:us|global)\.anthropic\.)?claude-fable-/;
