/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { decomposeAtMemberExpression, isNamedMap } from '@agentscript/language';
import type { Expression } from '@agentscript/language';
import { Namespace } from '../../../constants.js';
import { isDefinitelyNonObject } from '../../../utils.js';
import { attachError, extractStringValue, type AstLike } from './shared.js';
import { validateExpression } from './execute-rules.js';

export function checkHandoffRules(root: Record<string, unknown>): void {
  if (!isNamedMap(root.handoff)) return;
  for (const [, entry] of root.handoff) {
    if (entry == null || typeof entry !== 'object') continue;
    const handoff = entry as Record<string, unknown>;
    if (handoff.target !== undefined) {
      const ref = decomposeAtMemberExpression(handoff.target);
      const action =
        ref?.namespace === Namespace.Actions && isNamedMap(root.actions)
          ? root.actions.get(ref.property)
          : undefined;
      if (
        !action ||
        extractStringValue((action as Record<string, unknown>).kind) !==
          'a2a:send_message'
      ) {
        attachError(
          handoff.target as AstLike,
          'handoff target must be an exact @actions.<name> reference to a declared a2a:send_message action.',
          'handoff-target'
        );
      }
    }
    for (const field of ['message', 'http_headers'] as const) {
      const expr = handoff[field];
      if (expr === undefined) continue;
      validateExpression(expr as Expression, 'execute', expr as AstLike);
      if (!isDefinitelyNonObject(expr)) continue;
      attachError(
        expr as AstLike,
        field === 'message'
          ? 'handoff message must be an object expression; string shorthand is not supported.'
          : 'handoff http_headers must be an object expression.',
        field === 'message' ? 'handoff-message' : 'handoff-http-headers'
      );
    }
  }
}
