/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { CompilerContext } from '../compiler-context.js';
import type { ParsedAgentforce } from '../parsed-types.js';
import type {
  ModelConfiguration,
  ProcessorConfiguration,
  ProcessorsConfiguration,
} from '../types.js';
import { extractModelConfiguration } from './model-config.js';

type ParsedProcessors = NonNullable<ParsedAgentforce['processors']>;
type ParsedProcessor =
  | NonNullable<ParsedProcessors['input']>['short_circuit']
  | NonNullable<ParsedProcessors['output']>['groundedness'];

/**
 * Compile the top-level `processors:` block into agent_version.processors.
 *
 * Emitted only when something is authored, so agents without processor
 * settings compile unchanged. The root `model_config` is never folded in: the
 * runtime owns precedence, and the reasoning-loop model must not leak into
 * processors.
 */
export function compileProcessors(
  block: ParsedAgentforce['processors'],
  ctx: CompilerContext
): ProcessorsConfiguration | undefined {
  if (!block) return undefined;

  const processors: ProcessorsConfiguration = {};

  const defaultModel = extractModelConfiguration(block.model_config, ctx);
  if (defaultModel) processors.model_configuration = defaultModel;

  const input = compileSection(
    {
      short_circuit: block.input?.short_circuit,
      concurrency_judge: block.input?.concurrency_judge,
    },
    ctx
  );
  if (input) processors.input = input;

  const output = compileSection(
    {
      groundedness: block.output?.groundedness,
      progress_indicators: block.output?.progress_indicators,
    },
    ctx
  );
  if (output) processors.output = output;

  return Object.keys(processors).length > 0 ? processors : undefined;
}

function compileSection<K extends string>(
  entries: Record<K, ParsedProcessor>,
  ctx: CompilerContext
): Partial<Record<K, ProcessorConfiguration>> | undefined {
  const section: Partial<Record<K, ProcessorConfiguration>> = {};
  for (const key of Object.keys(entries) as K[]) {
    const modelConfiguration = compileProcessorModel(entries[key], ctx);
    if (modelConfiguration) {
      section[key] = { model_configuration: modelConfiguration };
    }
  }
  return Object.keys(section).length > 0 ? section : undefined;
}

function compileProcessorModel(
  processor: ParsedProcessor,
  ctx: CompilerContext
): ModelConfiguration | undefined {
  return processor
    ? extractModelConfiguration(processor.model_config, ctx)
    : undefined;
}
