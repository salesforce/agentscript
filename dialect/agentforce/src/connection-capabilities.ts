/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { Block, BooleanValue } from '@agentscript/language';

export const ConnectionCapabilitiesBlock = Block(
  'ConnectionCapabilitiesBlock',
  {
    a2ui_enabled: BooleanValue.describe(
      'Whether this connection renders A2UI layouts. At most one connection per agent can enable A2UI.'
    ),
  }
)
  .describe('Client capabilities supported by this connection.')
  .example(
    `    capabilities:
        a2ui_enabled: True`
  );
