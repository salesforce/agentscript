/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Compile pipeline — parse + lint + compile in one call.
 */

import {
  parseAndLint,
  dedupeDiagnostics,
  isGateOpen,
} from '@agentscript/language';
import type { Gates } from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import type { Diagnostic } from '@agentscript/types';
import { agentforceDialect } from '@agentscript/agentforce-dialect';
import type { ParsedAgentforce } from '@agentscript/agentforce-dialect';
import {
  compile,
  agentDslAuthoringSchema,
  snakeKeysToCamel,
} from '@agentscript/compiler';
import type { CompileResult } from '@agentscript/compiler';
import type { AgentDSLAuthoring } from '@agentscript/compiler';
import { getParser } from './parser.js';
import { Document } from './document.js';

/**
 * Result of `compileSource()`.
 */
export interface AgentforceCompileResult {
  /** The compiled AgentJSON output (plain values) */
  output: AgentDSLAuthoring;
  /** Source range data for serializer */
  ranges: CompileResult['ranges'];
  /** Combined parse + compile diagnostics */
  diagnostics: Diagnostic[];
  /** The parsed Document (for mutation, emit, etc.) */
  document: Document;
  /**
   * The `inlineConditionSlots` option passed to the compiler: whether
   * {@link INLINE_CONDITION_SLOTS_GATE} was open. It records the request, not
   * whether any slot was inlined (scripts without a single-read condition
   * compile the same either way).
   */
  inlineConditionSlots: boolean;
}

/**
 * Gate that turns on the compiler's experimental `inlineConditionSlots`
 * optimization. Open it in `CompileSourceOptions.gates` for the orgs that
 * should get it.
 */
export const INLINE_CONDITION_SLOTS_GATE =
  'com.salesforce.agentforce.agentscript.inlineConditionSlots';

/**
 * Options for `compileSource()`.
 */
export interface CompileSourceOptions {
  /**
   * Emit output keys in camelCase instead of the default snake_case. Only
   * keys declared by the AgentJSON schema are renamed; user-controlled keys
   * inside open-dict fields (e.g. variable names in `bound_inputs`,
   * locale codes in `filler_sentences`) pass through unchanged. Source
   * range mappings are remapped to the new keys.
   */
  camelCase?: boolean;

  /**
   * Resolved feature gates for this compile, as a map of gate id → open. The
   * consumer resolves gates itself and injects the booleans here; the library
   * stays gate-agnostic. A gate absent from the map is treated as closed.
   * Drives the authoring/lint diagnostics for gated blocks, fields, and values,
   * and compiler optimizations such as {@link INLINE_CONDITION_SLOTS_GATE}.
   */
  gates?: Gates;
}

/**
 * Parse, lint, and compile an AgentScript source string to AgentJSON.
 *
 * @param source - The AgentScript source text.
 * @param options - Compile options (e.g. `camelCase` for camelCase output keys).
 * @returns The compiled output, diagnostics, and parsed document.
 */
export function compileSource(
  source: string,
  options: CompileSourceOptions = {}
): AgentforceCompileResult {
  const inlineConditionSlots = isGateOpen(
    options.gates,
    INLINE_CONDITION_SLOTS_GATE
  );

  let document: Document;
  let compileResult: CompileResult;
  let diagnostics: Diagnostic[];
  try {
    const parser = getParser();

    const tree = parser.parse(source);
    const parseResult = parseAndLint(tree.rootNode, agentforceDialect, {
      gates: options.gates,
    });

    document = Document.create(
      parseResult.ast as ParsedAgentforce,
      parseResult.diagnostics,
      parseResult.store,
      parser,
      options.gates
    );

    compileResult = compile(parseResult.ast as ParsedAgentforce, {
      inlineConditionSlots,
    });

    // Parse, lint, and compile all run over the same source, so one problem
    // can be reported by more than one step. Collapse repeats (keeping the
    // highest severity, then the earliest step) before surfacing them. The
    // parse+lint diagnostics come first so they win ties over the later
    // compile step.
    diagnostics = dedupeDiagnostics([
      ...parseResult.diagnostics,
      ...compileResult.diagnostics,
    ]);
  } catch (error) {
    // Pathologically deep nesting (e.g. thousands of nested parentheses) can
    // still exhaust the call stack somewhere in the pipeline. Report it as an
    // error diagnostic on an empty document, as `parse()` does for failures,
    // rather than throwing.
    if (!isStackOverflow(error)) throw error;
    const diagnostic: Diagnostic = {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
      message:
        'Compilation failed: the script is nested too deeply to process ' +
        `(${error.message}). Simplify its most deeply nested expressions.`,
      severity: DiagnosticSeverity.Error,
      code: 'stack-overflow',
      source: 'compiler',
    };
    document = Document.empty([diagnostic]);
    compileResult = compile(document.ast, { inlineConditionSlots });
    diagnostics = [diagnostic];
  }

  // Sort diagnostics by severity (Error=1 first), then line, then column
  diagnostics.sort(
    (a, b) =>
      a.severity - b.severity ||
      a.range.start.line - b.range.start.line ||
      a.range.start.character - b.range.start.character
  );

  let output: AgentDSLAuthoring = compileResult.output;
  let ranges = compileResult.ranges;
  if (options.camelCase) {
    const converted = snakeKeysToCamel(output, ranges, agentDslAuthoringSchema);
    output = converted.value as AgentDSLAuthoring;
    ranges = converted.ranges;
  }

  return {
    output,
    ranges,
    diagnostics,
    document,
    inlineConditionSlots,
  };
}

/**
 * True for a JS engine call-stack overflow: a `RangeError` in V8 and
 * JavaScriptCore, an `InternalError` (no global constructor elsewhere) in
 * SpiderMonkey.
 */
function isStackOverflow(error: unknown): error is Error {
  if (error instanceof RangeError) {
    return error.message.includes('Maximum call stack size exceeded');
  }
  return (
    error instanceof Error &&
    error.name === 'InternalError' &&
    error.message.includes('too much recursion')
  );
}
