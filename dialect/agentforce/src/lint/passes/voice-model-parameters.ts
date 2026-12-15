/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Lint pass for voice model parameters that imply other parameters.
 *
 * Diagnostics:
 *   - voice-smart-format-enables-punctuate: `smart-format` is on for an inbound (ASR) model, which turns
 *     `punctuate` on. Reported unless `punctuate` is already on for the same model: Information when `punctuate`
 *     is not set (smart-format's default behavior), Warning when it is explicitly false (a contradiction).
 */

import type { AstNodeLike, AstRoot } from '@agentscript/language';
import type { LintPass, PassStore } from '@agentscript/language';
import {
  storeKey,
  attachDiagnostic,
  lintDiagnostic,
  isNamedMap,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import {
  extractBooleanValue,
  extractStringValue,
  getFieldLineRange,
} from '../utils.js';

/**
 * A bare `smart-format: True` is a syntax error, so authors write either the quoted `"smart-format"` or the
 * underscore spelling; both name the same parameter.
 */
const SMART_FORMAT_KEYS = ['smart-format', 'smart_format'] as const;
const PUNCTUATE = 'punctuate';

function findParameter(
  parameters: AstNodeLike,
  keys: readonly string[]
): unknown {
  for (const key of keys) {
    if (parameters[key] !== undefined) return parameters[key];
  }
  return undefined;
}

/** A parameter value counts as on when it is the boolean `True` or the string "true" (any case). */
function isOn(value: unknown): boolean {
  return (
    extractBooleanValue(value) === true ||
    extractStringValue(value)?.trim().toLowerCase() === 'true'
  );
}

/** The `inbound: model: parameters` block of a voice block or of one `language_settings` entry. */
function inboundParameters(owner: AstNodeLike): AstNodeLike | undefined {
  const inbound = owner.inbound as AstNodeLike | undefined;
  const model = inbound?.model as AstNodeLike | undefined;
  const parameters = model?.parameters;
  return parameters && typeof parameters === 'object'
    ? (parameters as AstNodeLike)
    : undefined;
}

class VoiceSmartFormatPass implements LintPass {
  readonly id = storeKey('voice-smart-format');
  readonly description =
    'Reports that enabling smart-format on the voice inbound model turns punctuate on';

  run(_store: PassStore, root: AstRoot): void {
    const modality = root.modality;
    if (!isNamedMap(modality) || !modality.has('voice')) return;

    const voice = modality.get('voice') as AstNodeLike;
    // locale is set for `language_settings` entries so the message can name the language it applies to
    const owners: Array<{ node: AstNodeLike; locale?: string }> = [
      { node: voice },
    ];
    const settings = voice.language_settings;
    if (isNamedMap(settings)) {
      for (const [locale, decl] of settings) {
        // Typeless map entries store their block body under `.properties`.
        const entry = decl as AstNodeLike;
        owners.push({
          node: (entry.properties ?? entry) as AstNodeLike,
          locale: String(locale),
        });
      }
    }

    for (const { node: owner, locale } of owners) {
      const parameters = inboundParameters(owner);
      const smartFormat =
        parameters && findParameter(parameters, SMART_FORMAT_KEYS);
      if (!parameters || smartFormat === undefined || !isOn(smartFormat)) {
        continue;
      }
      const punctuate = parameters[PUNCTUATE];
      // punctuate already on: nothing to tell the author
      if (punctuate !== undefined && isOn(punctuate)) continue;

      const where = locale ? ` for language '${locale}'` : '';
      // Unset punctuate is just smart-format's default behavior (Information); an explicit false contradicts it (Warning).
      const isExplicitFalse = punctuate !== undefined;
      const message = isExplicitFalse
        ? `'smart-format' is enabled${where}, so 'punctuate' will be turned on even though it is set to false. Turn off 'smart-format' if you don't want punctuation.`
        : `'smart-format' is enabled${where}, so 'punctuate' will be turned on. Set 'punctuate' to True to make that explicit, or turn off 'smart-format' if you don't want punctuation.`;
      attachDiagnostic(
        owner,
        lintDiagnostic(
          getFieldLineRange(smartFormat),
          message,
          isExplicitFalse
            ? DiagnosticSeverity.Warning
            : DiagnosticSeverity.Information,
          'voice-smart-format-enables-punctuate'
        )
      );
    }
  }
}

export function voiceSmartFormatRule(): LintPass {
  return new VoiceSmartFormatPass();
}
