/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Lint pass that rejects `params` on `processors.model_config`.
 *
 * Params don't inherit: the runtime ignores them on the shared default, so a
 * step's settings change only when set on that step. An error (not a warning)
 * keeps authors and coding agents from relying on a setting that does nothing.
 *
 * Diagnostic: processors-default-params (error).
 */

import type { AstRoot, LintPass, PassStore } from '@agentscript/language';
import {
  storeKey,
  attachDiagnostic,
  lintDiagnostic,
  isAstNodeLike,
  computeRanges,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';

export const PROCESSORS_DEFAULT_PARAMS_ERROR =
  '`params` are not allowed on processors.model_config: processors do not inherit them. ' +
  'Set only `model` here, and set `params` on each step under processors.input or processors.output.';

class ProcessorsDefaultParamsPass implements LintPass {
  readonly id = storeKey('processors-default-params');
  readonly description =
    'Rejects params on processors.model_config, which processors do not inherit';

  run(_store: PassStore, root: AstRoot): void {
    const processors = root.processors;
    if (!isAstNodeLike(processors)) return;
    const modelConfig = processors.model_config;
    if (!isAstNodeLike(modelConfig)) return;
    const params = modelConfig.params;
    if (!isAstNodeLike(params) || !params.__cst) return;

    attachDiagnostic(
      params,
      lintDiagnostic(
        computeRanges(params.__cst).selectionRange,
        PROCESSORS_DEFAULT_PARAMS_ERROR,
        DiagnosticSeverity.Error,
        'processors-default-params'
      )
    );
  }
}

export function processorsDefaultParamsRule(): LintPass {
  return new ProcessorsDefaultParamsPass();
}
