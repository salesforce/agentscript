/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Validates connection `capabilities:` against how the agent uses them.
 *
 *   - at most one connection per agent can set `a2ui_enabled: True`
 *   - response formats in a connection that sets `a2ui_enabled: True` cannot
 *     declare a `target`
 *   - a response format with an `a2ui:` layout belongs to a connection that
 *     sets `a2ui_enabled: True`; otherwise the layout is never rendered
 *
 * Diagnostics: a2ui-multiple-enabled-connections, a2ui-enabled-format-target,
 *              a2ui-not-enabled.
 */

import type {
  AstNodeLike,
  AstRoot,
  LintPass,
  PassStore,
} from '@agentscript/language';
import {
  storeKey,
  attachDiagnostic,
  blockHeaderRange,
  lintDiagnostic,
  isAstNodeLike,
  isNamedMap,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import { extractBooleanValue, getFieldLineRange } from '../utils.js';

/** Yields `[formatName, a2ui]` for each response format with an `a2ui:` layout. */
function* a2uiLayouts(
  connection: AstNodeLike
): Generator<[string, AstNodeLike]> {
  const formats = connection.response_formats;
  if (!isNamedMap(formats)) return;
  for (const [formatName, format] of formats) {
    if (isAstNodeLike(format) && isAstNodeLike(format.a2ui)) {
      yield [formatName, format.a2ui];
    }
  }
}

class ConnectionCapabilitiesPass implements LintPass {
  readonly id = storeKey('connection-capabilities');
  readonly description =
    'Validates that at most one connection enables it, and that a2ui layouts belong to an A2UI-enabled connection';

  run(_store: PassStore, root: AstRoot): void {
    const connections = root.connection;
    if (!isNamedMap(connections)) return;

    /** `a2ui_enabled: True` value nodes, keyed by connection name. */
    const enabled = new Map<string, AstNodeLike>();
    for (const [name, connection] of connections) {
      if (!isAstNodeLike(connection)) continue;
      const capabilities = connection.capabilities;
      const flag = isAstNodeLike(capabilities)
        ? capabilities.a2ui_enabled
        : undefined;
      if (extractBooleanValue(flag) === true) {
        enabled.set(name, flag as AstNodeLike);
        this.checkFormatsWithoutTarget(name, connection);
      } else {
        this.checkFormatsNotUsingA2UI(name, connection);
      }
    }

    if (enabled.size > 1) {
      for (const [name, flag] of enabled) {
        const others = [...enabled.keys()]
          .filter(other => other !== name)
          .map(other => `'${other}'`)
          .join(', ');
        attachDiagnostic(
          flag,
          lintDiagnostic(
            getFieldLineRange(flag),
            `Only one connection can set 'a2ui_enabled: True'; it is also enabled on ${others}.`,
            DiagnosticSeverity.Error,
            'a2ui-multiple-enabled-connections'
          )
        );
      }
    }
  }

  /** Errors on each response format `target` in an A2UI-enabled connection. */
  private checkFormatsWithoutTarget(
    connectionName: string,
    connection: AstNodeLike
  ): void {
    const formats = connection.response_formats;
    if (!isNamedMap(formats)) return;
    for (const [formatName, format] of formats) {
      if (!isAstNodeLike(format) || !isAstNodeLike(format.target)) continue;
      attachDiagnostic(
        format.target,
        lintDiagnostic(
          getFieldLineRange(format.target),
          `Response format '${formatName}' cannot declare a 'target' because connection '${connectionName}' sets 'a2ui_enabled: True'.`,
          DiagnosticSeverity.Error,
          'a2ui-enabled-format-target'
        )
      );
    }
  }

  /** Warns on each `a2ui:` layout in a connection that doesn't enable A2UI. */
  private checkFormatsNotUsingA2UI(
    connectionName: string,
    connection: AstNodeLike
  ): void {
    for (const [formatName, a2ui] of a2uiLayouts(connection)) {
      attachDiagnostic(
        a2ui,
        lintDiagnostic(
          blockHeaderRange(a2ui),
          `Response format '${formatName}' has an 'a2ui' layout, but connection '${connectionName}' does not set 'a2ui_enabled: True' under 'capabilities', so the layout will not be rendered.`,
          DiagnosticSeverity.Warning,
          'a2ui-not-enabled'
        )
      );
    }
  }
}

export function connectionCapabilitiesRule(): LintPass {
  return new ConnectionCapabilitiesPass();
}
