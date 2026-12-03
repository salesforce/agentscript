/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  Identifier,
  ParameterDeclarationNode,
  isNamedMap,
  storeKey,
} from '@agentscript/language';
import type { AstRoot, LintPass, PassStore } from '@agentscript/language';
import { iterateCollection } from '../../utils.js';
import { attachWarning, extractStringValue } from './rules/shared.js';

class ActionHttpHeadersPass implements LintPass {
  readonly id = storeKey('action-http-headers');
  readonly description = 'Warns about explicit HTTP header input declarations';

  finalize(_store: PassStore, root: AstRoot): void {
    for (const [, action] of iterateCollection(root.actions)) {
      const kind = extractStringValue(action.kind);
      if (kind !== 'a2a:send_message' && kind !== 'mcp:tool') continue;
      if (!isNamedMap(action.inputs)) continue;
      const declaration = action.inputs.get('http_headers');
      if (!(declaration instanceof ParameterDeclarationNode)) continue;
      const declaredType =
        declaration.type instanceof Identifier
          ? declaration.type.name.toLowerCase()
          : null;

      attachWarning(
        declaration,
        "Remove the 'http_headers' input declaration; this input is already implicit and expects an object. Bind it with 'with http_headers' instead." +
          (declaredType !== null && declaredType !== 'object'
            ? ` Declared type '${declaredType}' is not the expected object type.`
            : ''),
        'action-implicit-http-headers-definition'
      );
    }
  }
}

export function actionHttpHeadersPass(): LintPass {
  return new ActionHttpHeadersPass();
}
