/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Memory prompt reference scheme validation.
 *
 * `context.memory.semantic.prompts.curate.target` and `.reconcile.target` are
 * reference strings in `type://name` form — the same style as an action's
 * `target`. The agent-dsl schema carries them as free-form strings (core parses
 * the reference); the set of *supported* schemes — and a non-empty name — are
 * enforced here, at authoring time, so authors get a helpful error.
 *
 * Only `prompt://` is supported today — the same scheme authors already use to
 * reference a prompt template from an action `target`, so there is one scheme
 * for the one concept. Adding a scheme is a single entry in VALID_SCHEMES below
 * — no schema change. The name after the scheme must be present: `prompt://`
 * with an empty name would compile to an empty invocation target name.
 *
 * Parsing deliberately mirrors the compiler's `parseUri`
 * (packages/compiler/src/context/compile-context.ts → splitPromptReference): the
 * value is trimmed, then split on the `://` separator, and the scheme match is
 * case-sensitive. Keeping the two in lock-step means a reference the lint accepts
 * is exactly one the compiler emits, and vice-versa — the compiler maps the
 * author scheme to the canonical invocation target type core consumes
 * (`prompt` → `generatePromptResponse`), the same mapping action targets use.
 *
 * Diagnostic: invalid-memory-prompt-target
 */

import type {
  AstNodeLike,
  AstRoot,
  LintPass,
  PassStore,
} from '@agentscript/language';
import {
  attachDiagnostic,
  isAstNodeLike,
  lintDiagnostic,
  storeKey,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import { extractStringValue, getFieldLineRange } from '../utils.js';

/** Supported reference schemes for memory prompt fields (grows over time). */
export const VALID_SCHEMES = ['prompt'] as const;
const VALID_SCHEME_SET = new Set<string>(VALID_SCHEMES);

/** The prompt fields validated by this pass. */
const PROMPT_FIELDS = ['curate', 'reconcile'] as const;

/** Safely read a nested block object by key; undefined if absent/not a block. */
function childBlock(parent: unknown, key: string): AstNodeLike | undefined {
  if (!parent || typeof parent !== 'object') return undefined;
  const child = (parent as Record<string, unknown>)[key];
  return child && typeof child === 'object'
    ? (child as AstNodeLike)
    : undefined;
}

class MemoryPromptTargetSchemePass implements LintPass {
  readonly id = storeKey('invalid-memory-prompt-target');
  readonly description =
    'Memory prompt references (context.memory.semantic.prompts.curate.target / ' +
    '.reconcile.target) ' +
    `must use a supported scheme: ${VALID_SCHEMES.map(s => `${s}://`).join(', ')}.`;

  run(_store: PassStore, root: AstRoot): void {
    // context.memory.semantic.prompts — bail at the first missing level.
    const context = childBlock(root, 'context');
    const memory = childBlock(context, 'memory');
    const semantic = childBlock(memory, 'semantic');
    const prompts = childBlock(semantic, 'prompts');
    if (!prompts) return;

    for (const field of PROMPT_FIELDS) {
      // Each prompt (curate / reconcile) wraps its reference in a `target`.
      const promptBlock = childBlock(prompts, field);
      if (!promptBlock) continue;
      const node = (promptBlock as Record<string, unknown>).target;
      const value = extractStringValue(node);
      if (value == null) continue;
      checkScheme(field, value, node, promptBlock);
    }
  }
}

function checkScheme(
  field: string,
  value: string,
  node: unknown,
  promptBlock: AstNodeLike
): void {
  const host = isAstNodeLike(node) ? node : promptBlock;
  const supported = VALID_SCHEMES.map(s => `${s}://`).join(', ');

  // Mirror the compiler's parseUri: trim, then split on `://` with the same
  // `^(\w+):\/\/(.*)$` shape. A value with no scheme separator is an invalid
  // reference.
  const match = value.trim().match(/^(\w+):\/\/(.*)$/);
  if (!match) {
    attachDiagnostic(
      host,
      lintDiagnostic(
        getFieldLineRange(node),
        `Memory prompt '${field}' has an invalid reference "${value}". ` +
          `Expected a URI with a supported scheme: ${supported}.`,
        DiagnosticSeverity.Error,
        'invalid-memory-prompt-target'
      )
    );
    return;
  }

  // Case-sensitive match: the compiler maps the author scheme to the canonical
  // invocation target type core consumes, and that mapping is case-sensitive
  // (`prompt`, not `Prompt`).
  const [, scheme, name] = match;
  if (!VALID_SCHEME_SET.has(scheme)) {
    attachDiagnostic(
      host,
      lintDiagnostic(
        getFieldLineRange(node),
        `Memory prompt '${field}' uses unsupported target scheme "${scheme}://". ` +
          `Supported schemes: ${supported}.`,
        DiagnosticSeverity.Error,
        'invalid-memory-prompt-target'
      )
    );
    return;
  }

  // The scheme is valid but the name may still be empty (e.g. "prompt://"),
  // which the compiler would drop with an error; catch it here with a clearer message.
  if (name.trim() === '') {
    attachDiagnostic(
      host,
      lintDiagnostic(
        getFieldLineRange(node),
        `Memory prompt '${field}' reference "${value}" is missing a name after ` +
          `the scheme. Expected '${scheme}://<name>'.`,
        DiagnosticSeverity.Error,
        'invalid-memory-prompt-target'
      )
    );
  }
}

export function memoryPromptTargetSchemeRule(): LintPass {
  return new MemoryPromptTargetSchemePass();
}
