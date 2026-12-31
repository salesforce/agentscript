/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  ContextConfiguration,
  MemoryPromptConfiguration,
  MemoryPromptsConfiguration,
  MemorySemanticConfiguration,
} from '../types.js';
import type { CompilerContext } from '../compiler-context.js';
import {
  extractBooleanValue,
  extractStringValue,
  getCstRange,
} from '../ast-helpers.js';
import { toAgentJsonActionTargetType } from '../nodes/action-types.js';
import { parseUri } from '../utils.js';

/**
 * Split an authored prompt-template reference (`type://name`, e.g.
 * `prompt://My_Prompt`) into the invocation target type + name that core
 * consumes, mirroring how action targets are split in compile-actions.ts.
 *
 * The supported-scheme allow-list is owned by the agentforce dialect's
 * `memoryPromptTargetSchemeRule` lint pass; here we only split into a *complete*
 * reference and map the author scheme to the canonical invocation target type via
 * the shared `toAgentJsonActionTargetType` (`prompt` → `generatePromptResponse`),
 * so a memory prompt reference and an action target resolve the same scheme to the
 * same value.
 *
 * Parsing mirrors the lint exactly: the value is trimmed, then split on the `://`
 * separator via parseUri; both the scheme and the (trimmed) name must be
 * non-empty. An absent field, an empty string, or a whitespace-only value is
 * treated as "omitted" and yields no reference (the shared default prompt is
 * used). A non-empty value that does not resolve to a usable `type://name`
 * reference is reported via `ctx.error` rather than silently dropped, so the
 * override is never lost without feedback — this also guards the compiler against
 * being run without the lint (a different dialect, or the lint disabled).
 */
function splitPromptReference(
  field: { value?: string } | undefined,
  fieldName: string,
  ctx: CompilerContext
): MemoryPromptConfiguration | undefined {
  const rawValue = extractStringValue(field);
  if (rawValue === undefined) return undefined;
  const trimmed = rawValue.trim();
  if (trimmed === '') return undefined;

  const { scheme, path } = parseUri(trimmed);
  const name = path.trim();
  if (!scheme || !name) {
    ctx.error(
      `Context memory prompt '${fieldName}' reference "${rawValue}" is not a ` +
        `valid '<type>://<name>' reference (e.g. 'prompt://My_Prompt').`,
      getCstRange(field)
    );
    return undefined;
  }

  return {
    invocation_target_type: toAgentJsonActionTargetType(scheme),
    invocation_target_name: name,
  };
}

/**
 * Compile context configuration from top-level context block.
 *
 * The context block contains:
 * - memory: memory configuration with enabled flag (boolean) and an optional
 *   semantic block. The semantic block holds an optional sharing block
 *   (user_agent_scoped with a required enabled) and an optional prompts block with
 *   curate / reconcile prompts, each carrying a `target` prompt template
 *   reference (prompt:// scheme). The semantic and prompts blocks may
 *   each be empty.
 * - search: Enterprise Search configuration with enabled flag (boolean)
 * - user_profile: user profile configuration with enabled flag (boolean)
 * - past_conversations: conversation history configuration with enabled flag (boolean)
 * - salesforce: Salesforce context provider configuration with enabled flag (boolean)
 * - data_cloud: Data Cloud context provider configuration with enabled flag (boolean)
 *
 * @param contextBlock - The parsed context block from AST
 * @param ctx - Compiler context for error reporting
 * @returns Compiled ContextConfiguration or undefined if context block is not present
 */
export function compileContext(
  contextBlock:
    | {
        memory?: {
          enabled?: { value?: boolean };
          semantic?: {
            sharing?: {
              user_agent_scoped?: { enabled?: { value?: boolean } };
            };
            prompts?: {
              curate?: { target?: { value?: string } };
              reconcile?: { target?: { value?: string } };
            };
          };
        };
        search?: { enabled?: { value?: boolean } };
        user_profile?: { enabled?: { value?: boolean } };
        past_conversations?: { enabled?: { value?: boolean } };
        salesforce?: {
          enabled?: { value?: boolean };
          auto_enabled?: { value?: boolean };
        };
        data_cloud?: {
          enabled?: { value?: boolean };
          auto_enabled?: { value?: boolean };
        };
      }
    | null
    | undefined,
  ctx: CompilerContext
): ContextConfiguration | undefined {
  if (!contextBlock) {
    return undefined;
  }

  const result: ContextConfiguration = {};

  // Extract memory configuration if present
  if (contextBlock.memory) {
    const enabled = extractBooleanValue(contextBlock.memory.enabled);

    if (enabled === null || enabled === undefined) {
      ctx.error(
        'Context memory block requires an "enabled" field with a boolean value'
      );
    } else {
      result.memory = { enabled };

      // Optional semantic memory configuration. The `semantic` block holds a
      // `prompts` block with curate / reconcile prompts, each authored as a
      // `target` prompt template reference (prompt:// scheme). Each
      // authored `type://name` target is split into the invocation target type +
      // name core consumes and carried directly on the prompt (no `target`
      // wrapper), mirroring how action targets are flattened in compile-actions.ts.
      // Each block is emitted whenever the author provides it (even empty) so an
      // explicit empty block is preserved; scripts that set only `enabled` leave
      // them absent entirely.
      const semanticBlock = contextBlock.memory.semantic;
      if (semanticBlock) {
        const semantic: MemorySemanticConfiguration = {};

        // Each sharing scope is its own block with a required `enabled`, so an
        // empty scope block is an error. An empty `sharing` block is kept as
        // authored; an absent one emits nothing (memories stay unshared).
        const sharingBlock = semanticBlock.sharing;
        if (sharingBlock) {
          const scoped = sharingBlock.user_agent_scoped;
          if (!scoped) {
            semantic.sharing = {};
          } else {
            const enabled = extractBooleanValue(scoped.enabled);
            // A missing `enabled` is reported by the schema's required-field
            // lint; an invalid block emits nothing.
            if (enabled !== null && enabled !== undefined) {
              semantic.sharing = { user_agent_scoped: { enabled } };
            }
          }
        }

        const promptsBlock = semanticBlock.prompts;
        if (promptsBlock) {
          const prompts: MemoryPromptsConfiguration = {};

          for (const field of ['curate', 'reconcile'] as const) {
            const prompt = splitPromptReference(
              promptsBlock[field]?.target,
              field,
              ctx
            );
            if (prompt !== undefined) {
              prompts[field] = prompt;
            }
          }

          semantic.prompts = prompts;
        }

        result.memory.semantic = semantic;
      }
    }
  }

  if (contextBlock.search) {
    const enabled = extractBooleanValue(contextBlock.search.enabled);

    if (enabled === null || enabled === undefined) {
      ctx.error(
        'Context search block requires an "enabled" field with a boolean value'
      );
    } else {
      result.search = { enabled };
    }
  }

  // Extract user_profile configuration if present
  if (contextBlock.user_profile) {
    const enabled = extractBooleanValue(contextBlock.user_profile.enabled);

    if (enabled === null || enabled === undefined) {
      ctx.error(
        'Context user_profile block requires an "enabled" field with a boolean value'
      );
    } else {
      result.user_profile = { enabled };
    }
  }

  // Extract past_conversations configuration if present
  if (contextBlock.past_conversations) {
    const enabled = extractBooleanValue(
      contextBlock.past_conversations.enabled
    );

    if (enabled === null || enabled === undefined) {
      ctx.error(
        'Context past_conversations block requires an "enabled" field with a boolean value'
      );
    } else {
      result.past_conversations = { enabled };
    }
  }

  // Extract salesforce configuration if present
  if (contextBlock.salesforce) {
    const enabled = extractBooleanValue(contextBlock.salesforce.enabled);

    if (enabled === null || enabled === undefined) {
      ctx.error(
        'Context salesforce block requires an "enabled" field with a boolean value'
      );
    } else {
      result.salesforce = { enabled };
    }
  }

  // Extract data_cloud configuration if present
  if (contextBlock.data_cloud) {
    const enabled = extractBooleanValue(contextBlock.data_cloud.enabled);

    if (enabled === null || enabled === undefined) {
      ctx.error(
        'Context data_cloud block requires an "enabled" field with a boolean value'
      );
    } else {
      result.data_cloud = { enabled };
    }
  }

  // Return undefined if context block is empty
  if (Object.keys(result).length === 0) {
    return undefined;
  }

  return result;
}
