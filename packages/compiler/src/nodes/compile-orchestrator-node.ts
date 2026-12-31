/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { CompilerContext } from '../compiler-context.js';
import type {
  NodeSkillReference,
  OrchestratorNode,
  Tool,
  SupervisionTool,
  ModelConfiguration,
} from '../types.js';
import type { Sourceable } from '../sourced.js';
import { compileActionDefinitions } from './compile-actions.js';
import { compileReasoningActions } from './compile-reasoning-actions.js';
import {
  extractTopicModelConfiguration,
  mergeModelConfigurations,
} from '../config/model-config.js';
import type { ParsedTopicLike } from '../parsed-types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- compiler handles raw AST shapes
type RawBlock = Record<string, any>;

/**
 * What an orchestrator takes on when `config.isolation` is set and it's the
 * agent's only node.
 */
export interface IsolatedOrchestratorOptions {
  /**
   * Compiled global `system.instructions`, added before its own instructions.
   * Unset for a GoalBasedAgent.
   */
  systemInstructions?: string;
  /** A reference to every skill definition. */
  skills: NodeSkillReference[];
}

/**
 * Compile an orchestrator block into an OrchestratorNode.
 *
 * Maps:
 * - `actions:` → action_definitions[]
 * - `reasoning.instructions` → instructions string
 * - `reasoning.actions` → tools[]
 * - `model_config:` (block-level, falling back to the agent-wide default) →
 *   `model_configuration`. Mirrors the subagent/router path in
 *   compile-subagent-node.ts / compile-router-node.ts: `extractTopicModelConfiguration`
 *   reads the orchestrator block's own `model_config`, then
 *   `mergeModelConfigurations` layers it over `globalModelConfig`. Emitted
 *   ONLY when a config actually resolves — no key is written when both the
 *   block-level and agent-wide model_config are absent (no-regression).
 *
 * When `config.isolation` is set (`isolated`), every skill definition is
 * attached as `skills`, and the global system instructions, when given, come
 * before `reasoning.instructions`, separated by a blank line. The caller leaves
 * them out for a GoalBasedAgent.
 */
export function compileOrchestratorNode(
  name: string,
  block: RawBlock,
  globalModelConfig: ModelConfiguration | undefined,
  ctx: CompilerContext,
  isolated?: IsolatedOrchestratorOptions
): Sourceable<OrchestratorNode> {
  // Compile top-level action definitions
  const actionDefinitions = compileActionDefinitions(block.actions, ctx);

  // Extract orchestrator-level model configuration and merge with the
  // agent-wide default (block-level settings override the global default).
  const blockModelConfig = extractTopicModelConfiguration(
    block as ParsedTopicLike,
    ctx
  );
  const modelConfig = mergeModelConfigurations(
    globalModelConfig,
    blockModelConfig
  );

  const { instructions: ownInstructions, tools } = compileOrchestratorReasoning(
    name,
    block.reasoning as RawBlock | null | undefined,
    ctx
  );

  const node: Sourceable<OrchestratorNode> = {
    type: 'orchestrator',
    developer_name: name,
  };

  if (actionDefinitions.length > 0) {
    node.action_definitions = actionDefinitions;
  }

  const instructions = joinInstructions(
    isolated?.systemInstructions,
    ownInstructions
  );
  if (instructions !== undefined) {
    node.instructions = instructions;
  }

  if (isolated && isolated.skills.length > 0) {
    node.skills = isolated.skills;
  }

  if (tools.length > 0) {
    node.tools = tools as OrchestratorNode['tools'];
  }

  if (modelConfig) {
    node.model_configuration = modelConfig;
  }

  return node;
}

/**
 * Compile `reasoning.instructions` and `reasoning.actions`. Procedural
 * instructions are reported and left out.
 */
function compileOrchestratorReasoning(
  name: string,
  reasoning: RawBlock | null | undefined,
  ctx: CompilerContext
): { instructions?: string; tools: Array<Tool | SupervisionTool> } {
  if (!reasoning) return { tools: [] };

  const result = compileReasoningActions(
    reasoning,
    {
      nodeType: 'orchestrator',
      topicName: name,
      topicDescriptions: {},
    },
    ctx
  );
  const tools = result.tools as Array<Tool | SupervisionTool>;

  if (result.isProcedural) {
    ctx.error(
      'Procedural statements (run, set, if, transition) are not supported in orchestrator reasoning.instructions. ' +
        'Use reasoning.actions to define tools the LLM can invoke.',
      (reasoning.instructions as { __cst?: { range?: unknown } })?.__cst
        ?.range as Parameters<typeof ctx.error>[1]
    );
    return { tools };
  }
  // An empty template means no instructions.
  if (!result.instructionTemplate) return { tools };

  return { instructions: result.instructionTemplate, tools };
}

/**
 * Put the global system instructions, when given, before the orchestrator's
 * own instructions, separated by a blank line.
 */
function joinInstructions(
  systemInstructions: string | undefined,
  instructions: string | undefined
): string | undefined {
  if (!systemInstructions) return instructions;
  return instructions
    ? `${systemInstructions}\n\n${instructions}`
    : systemInstructions;
}
