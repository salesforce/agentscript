/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { LintEngine } from '@agentscript/language';
import {
  parseDocument,
  parseWithDiagnostics,
  emitDocument,
  testSchemaCtx,
} from './test-utils.js';
import { defaultRules } from '../lint/passes/index.js';
import type { Diagnostic } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';

function runLint(source: string): Diagnostic[] {
  const ast = parseDocument(source);
  const engine = new LintEngine({ passes: defaultRules() });
  return engine.run(ast, testSchemaCtx).diagnostics;
}

function codes(source: string): (string | number | undefined)[] {
  return runLint(source).map(d => d.code);
}

function getResponseFormat(
  source: string,
  connectionName: string,
  formatName: string
): Record<string, unknown> {
  const ast = parseDocument(source);
  const connection = ast.connection!.get(connectionName) as unknown as {
    response_formats: { get(name: string): unknown };
  };
  return connection.response_formats.get(formatName) as Record<string, unknown>;
}

function layoutValue(
  source: string,
  connectionName: string,
  formatName: string
): unknown {
  const format = getResponseFormat(source, connectionName, formatName);
  const layout = format.a2ui as { components: { value: unknown } };
  return layout.components.value;
}

/** Zero-based line/character of the first occurrence of `token` in `source`. */
function locate(
  source: string,
  token: string,
  from = 0
): { line: number; character: number } {
  const index = source.indexOf(token, from);
  expect(index).toBeGreaterThanOrEqual(0);
  const before = source.slice(0, index);
  const line = before.split('\n').length - 1;
  return { line, character: index - (before.lastIndexOf('\n') + 1) };
}

const source = `
connection web_app:
    capabilities:
        a2ui_enabled: True
    label: "Customer Web Client"
    description: "A2UI-capable web client"
    reasoning:
        instructions: |
            Use {!@response_actions.restaurant_picker} to present restaurant choices.
        response_actions:
            restaurant_picker: @response_formats.restaurant_picker
    response_formats:
        restaurant_picker:
            label: "Restaurant Picker"
            description: "Use this to let the user pick one restaurant from a list."
            inputs:
                restaurants:
                    is_required: True
                    type: list
                        value: object
                            fields:
                                restaurant_id: string
                                name: string
                                imageUrl: string
            a2ui:
                catalog_id: "https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json"
                components: [
                    { "id": "root", "component": "Card", "child": "main_column" },
                    { "id": "main_column", "component": "Column", "children": ["header", "restaurant_list"] },
                    { "id": "header", "component": "Text", "text": "Select a Restaurant", "variant": "h3" },
                    {
                      "id": "restaurant_list",
                      "component": "Column",
                      "children": { "path": "/restaurants", "componentId": "restaurant_button_template" }
                    },
                    {
                      "id": "restaurant_button_template",
                      "component": "Button",
                      "child": "restaurant_row",
                      "action": {
                        "event": {
                          "name": "selectRestaurant",
                          "context": {
                            "restaurantId": { "path": "restaurant_id" },
                            "name": { "path": "name" }
                          }
                        }
                      }
                    },
                    { "id": "restaurant_row", "component": "Row", "children": ["restaurant_image", "restaurant_name"], "align": "center" },
                    { "id": "restaurant_image", "component": "Image", "url": { "path": "imageUrl" }, "variant": "avatar" },
                    { "id": "restaurant_name", "component": "Text", "text": { "path": "name" }, "variant": "body", "weight": 1 }
                ]
`.trimStart();

describe('response format a2ui', () => {
  it('parses catalog_id and components', () => {
    const format = getResponseFormat(source, 'web_app', 'restaurant_picker');
    const layout = format.a2ui as Record<string, unknown>;
    expect(layout.__kind).toBe('A2UIBlock');

    const catalogId = layout.catalog_id as { __kind: string; value: string };
    expect(catalogId.__kind).toBe('StringLiteral');
    expect(catalogId.value).toBe(
      'https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json'
    );
    const components = layout.components as { __kind: string };
    expect(components.__kind).toBe('JsonLiteral');
    const value = layoutValue(source, 'web_app', 'restaurant_picker');
    expect(value).toHaveLength(8);
    expect((value as unknown[])[0]).toEqual({
      id: 'root',
      component: 'Card',
      child: 'main_column',
    });
  });

  it('produces no parse or lint diagnostics', () => {
    expect(parseWithDiagnostics(source).diagnostics).toHaveLength(0);
    expect(runLint(source)).toHaveLength(0);
  });

  it('emits canonical JSON that re-parses to the same layout', () => {
    const emitted = emitDocument(parseDocument(source));
    expect(emitted).toContain(
      [
        '                components: [',
        '                    {',
        '                        "id": "root",',
        '                        "component": "Card",',
        '                        "child": "main_column"',
        '                    },',
      ].join('\n')
    );
    expect(emitDocument(parseDocument(emitted))).toBe(emitted);
    expect(layoutValue(emitted, 'web_app', 'restaurant_picker')).toEqual(
      layoutValue(source, 'web_app', 'restaurant_picker')
    );
  });

  it('round-trips canonical JSON byte-identical', () => {
    const canonical = `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            a2ui:
                catalog_id: "https://a2ui.org/x"
                components: [
                    {
                        "id": "root",
                        "component": "Text",
                        "text": {
                            "path": "/message"
                        },
                        "tags": [],
                        "style": {},
                        "wrap": true,
                        "tooltip": null,
                        "weight": -1.5
                    }
                ]
`.trim();
    expect(emitDocument(parseDocument(canonical))).toBe(canonical);
  });

  it.each([
    ['a quoted string', '"[]"', 'string'],
    ['a template', '|\n                    []', 'template'],
    ['a JSON object', '{ "root": {} }', 'dictionary'],
  ])('rejects %s for components', (_label, value, got) => {
    const { diagnostics } = parseWithDiagnostics(
      `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            a2ui:
                catalog_id: "https://a2ui.org/x"
                components: ${value}
`.trimStart()
    );
    expect(diagnostics.map(d => d.code)).toEqual(['type-mismatch']);
    expect(diagnostics[0].message).toContain(
      `Expected a JSON array, got ${got}`
    );
  });

  it('leaves a2ui undefined when absent', () => {
    const format = getResponseFormat(
      `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            inputs:
                message: string
`.trimStart(),
      'web_app',
      'plain'
    );
    expect(format.a2ui).toBeUndefined();
  });

  it('rejects a template for catalog_id', () => {
    const { diagnostics } = parseWithDiagnostics(
      `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            a2ui:
                catalog_id: |
                    https://example.com/{!@inputs.x}
`.trimStart()
    );
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});

const CATALOG =
  '                catalog_id: "https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json"';

/**
 * Wraps a JSON `components:` value in a minimal connection. The first JSON
 * line follows `components: `; the rest are indented under the key.
 */
function a2uiSource(
  json: string,
  inputs = '                message: string'
): string {
  const [first, ...rest] = json.trim().split('\n');
  const body = [first, ...rest.map(line => `                ${line}`)].join(
    '\n'
  );
  return `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            inputs:
${inputs}
            a2ui:
${CATALOG}
                components: ${body}
`.trimStart();
}

describe('a2ui lint', () => {
  it('requires catalog_id', () => {
    const diagnostics = runLint(
      `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            a2ui:
                components: [{ "id": "root", "component": "Text" }]
`.trimStart()
    );
    expect(diagnostics.map(d => d.message)).toContainEqual(
      expect.stringContaining('catalog_id')
    );
  });

  it('requires catalog_id to be an http(s) URL', () => {
    const diagnostics = runLint(
      a2uiSource('[{ "id": "root", "component": "Text" }]').replace(
        /catalog_id: ".*"/,
        'catalog_id: "basic"'
      )
    );
    expect(diagnostics.map(d => d.code)).toEqual(['constraint-pattern']);
  });

  it('requires components', () => {
    const diagnostics = runLint(
      `
connection web_app:
    capabilities:
        a2ui_enabled: True
    response_formats:
        plain:
            description: "Plain format"
            a2ui:
${CATALOG}
`.trimStart()
    );
    expect(diagnostics.map(d => d.message)).toContainEqual(
      expect.stringContaining('components')
    );
  });

  it('reads JSON true, false, null and negative numbers as values', () => {
    const text = a2uiSource(
      '[{ "id": "root", "component": "Text", "wrap": true, "bold": false, "tooltip": null, "weight": -1.5 }]'
    );
    expect(runLint(text)).toEqual([]);
    expect(layoutValue(text, 'web_app', 'plain')).toEqual([
      {
        id: 'root',
        component: 'Text',
        wrap: true,
        bold: false,
        tooltip: null,
        weight: -1.5,
      },
    ]);
  });

  it('treats {! in a JSON string as plain text', () => {
    const text = a2uiSource(
      '[{ "id": "root", "component": "Text", "text": "Hi {!@inputs.message}" }]'
    );
    expect(runLint(text)).toEqual([]);
    expect(layoutValue(text, 'web_app', 'plain')).toEqual([
      { id: 'root', component: 'Text', text: 'Hi {!@inputs.message}' },
    ]);
  });

  // Component grammar belongs to the A2UI composer, not AgentScript.
  it('does not validate A2UI component grammar or tree structure', () => {
    for (const json of [
      '[]',
      '[{ "id": "main", "component": "Text" }]',
      '[{ "id": "root", "component": "Column", "children": "a" }, "oops", { "id": 3 }]',
      `[
  { "id": "root", "component": "Column", "children": ["a", "b", "missing", "root"] },
  { "id": "a", "component": "Card", "child": "shared" },
  { "id": "b", "component": "Card", "child": "shared" },
  { "id": "shared", "component": "Card", "child": "a" },
  { "id": "a", "component": "Text" },
  { "id": "orphan", "component": "Text" }
]`,
    ]) {
      expect(codes(a2uiSource(json))).toEqual([]);
    }
  });

  describe('data bindings', () => {
    const inputs = `                title: string
                restaurants:
                    type: list
                        value: object
                            fields:
                                name: string`;

    it('warns on an unknown absolute path', () => {
      const diagnostics = runLint(
        a2uiSource(
          '[{ "id": "root", "component": "Text", "text": { "path": "/subtitle" } }]',
          inputs
        )
      );
      expect(diagnostics.map(d => [d.code, d.severity])).toEqual([
        ['a2ui-unknown-binding', 2],
      ]);
    });

    it('resolves item-relative paths inside a template', () => {
      const template = (path: string) =>
        a2uiSource(
          `[
  { "id": "root", "component": "List", "children": { "path": "/restaurants", "componentId": "row" } },
  { "id": "row", "component": "Text", "text": { "path": "${path}" } }
]`,
          inputs
        );
      expect(codes(template('name'))).toEqual([]);
      expect(codes(template('rating'))).toEqual(['a2ui-unknown-binding']);
    });

    it('checks a shared template once, not once per path to it', () => {
      // Each level is a column of two lists sharing the next level's
      // template, doubling the paths to the leaf at every level.
      const levels = 30;
      const components = [];
      for (let i = 0; i < levels; i++) {
        const id = i === 0 ? 'root' : `c${i}`;
        const template = (list: string) =>
          `{ "id": "${list}${i}", "component": "List", "children": { "path": "/restaurants", "componentId": "c${i + 1}" } }`;
        components.push(
          `{ "id": "${id}", "component": "Column", "children": ["a${i}", "b${i}"] }`,
          template('a'),
          template('b')
        );
      }
      components.push(
        `{ "id": "c${levels}", "component": "Text", "text": { "path": "/subtitle" } }`
      );
      expect(
        codes(a2uiSource(`[\n${components.join(',\n')}\n]`, inputs))
      ).toEqual(['a2ui-unknown-binding']);
    });

    it('warns when a template path does not name a list', () => {
      const diagnostics = runLint(
        a2uiSource(
          `[
  { "id": "root", "component": "List", "children": { "path": "/title", "componentId": "row" } },
  { "id": "row", "component": "Text" }
]`,
          inputs
        )
      );
      expect(diagnostics.map(d => [d.code, d.severity])).toEqual([
        ['a2ui-template-path-not-list', DiagnosticSeverity.Warning],
      ]);
    });
  });

  describe('diagnostic ranges', () => {
    it('points at each non-JSON value', () => {
      const text = a2uiSource(
        '[{ "id": "root", "component": "Text", "wrap": True, "text": @inputs.message, label: "x", "n": 1 + 2 }]'
      );
      const from = text.indexOf('components:');
      expect(
        runLint(text).map(d => [d.code, d.range.start, d.message])
      ).toEqual([
        [
          'type-mismatch',
          locate(text, 'True', from),
          'Expected a JSON value, got True',
        ],
        [
          'type-mismatch',
          locate(text, '@inputs.message', from),
          'Expected a JSON value, got expression @inputs.message',
        ],
        [
          'type-mismatch',
          locate(text, 'label:', from),
          'Expected a quoted JSON key, got identifier "label"',
        ],
        [
          'type-mismatch',
          locate(text, '1 + 2', from),
          'Expected a JSON value, got expression 1 + 2',
        ],
      ]);
    });

    // The layout is plain JSON without source positions, so binding
    // diagnostics span the whole `components:` value (see a2ui-validation.ts).
    it('spans the components value for binding diagnostics', () => {
      const text = a2uiSource(`[
  { "id": "root", "component": "Text", "text": { "path": "/missing" } }
]`);
      const [diagnostic] = runLint(text);
      expect(diagnostic.code).toBe('a2ui-unknown-binding');
      const end = locate(text, ']', text.indexOf('"/missing"'));
      expect(diagnostic.range).toEqual({
        start: locate(text, '[', text.indexOf('components:')),
        end: { line: end.line, character: end.character + 1 },
      });
    });
  });
});
