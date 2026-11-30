/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { Block, StringValue } from '@agentscript/language';
import { JsonArrayValue } from './json-value.js';

export const A2UIBlock = Block('A2UIBlock', {
  catalog_id: StringValue.describe(
    'A2UI catalog id the layout is authored against (e.g., "https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json").'
  )
    .accepts(['StringLiteral'])
    .required()
    .pattern(/^https?:\/\/\S+$/),
  components: JsonArrayValue.describe(
    'A2UI component layout as an inline JSON array of components. Each component has an "id" and a "component" type; the component with id "root" is the layout root. { "path": ... } bindings refer to fields in inputs.'
  ).required(),
})
  .describe(
    'A2UI layout rendered with the LLM-filled inputs as its data model.'
  )
  .example(
    `            a2ui:
                catalog_id: "https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json"
                components: [
                    { "id": "root", "component": "Card", "child": "title" },
                    { "id": "title", "component": "Text", "text": { "path": "/title" } }
                ]`
  );
