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

function capabilityDiagnostics(source: string): Diagnostic[] {
  return runLint(source).filter(
    d =>
      d.code === 'a2ui-multiple-enabled-connections' ||
      d.code === 'a2ui-enabled-format-target' ||
      d.code === 'a2ui-not-enabled'
  );
}

const a2uiFormat = `
    response_formats:
        picker:
            description: "Pick one"
            a2ui:
                catalog_id: "https://a2ui.org/catalog.json"
                components: [{ "id": "root", "component": "Text", "text": "hi" }]`;

function connection(name: string, capabilities: string, body = ''): string {
  return `connection ${name}:
    label: "${name}"
    description: "A connection"
${capabilities}${body}
`;
}

const enabled = `    capabilities:
        a2ui_enabled: True`;

describe('connection capabilities', () => {
  it('parses and round-trips a2ui_enabled', () => {
    const source = connection('web', enabled).trim();
    const { diagnostics } = parseWithDiagnostics(source);
    expect(diagnostics).toHaveLength(0);

    const ast = parseDocument(source);
    const web = ast.connection!.get('web') as unknown as {
      capabilities: { __kind: string; a2ui_enabled: { value: boolean } };
    };
    expect(web.capabilities.__kind).toBe('ConnectionCapabilitiesBlock');
    expect(web.capabilities.a2ui_enabled.value).toBe(true);
    expect(emitDocument(ast)).toBe(source);
  });

  it('flags an unknown capability', () => {
    const source = connection(
      'web',
      `    capabilities:
        voice_enabled: True`
    );
    const { diagnostics } = parseWithDiagnostics(source);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  it('allows a single A2UI-enabled connection with a2ui layouts', () => {
    const source =
      connection('web', enabled, a2uiFormat) +
      connection('messaging', '    adaptive_response_allowed: True');
    expect(capabilityDiagnostics(source)).toEqual([]);
  });

  it('errors on every connection when more than one enables A2UI', () => {
    const source =
      connection('web', enabled) +
      connection('mobile', enabled) +
      connection(
        'kiosk',
        `    capabilities:
        a2ui_enabled: False`
      );
    const diagnostics = capabilityDiagnostics(source);
    expect(diagnostics.map(d => [d.code, d.severity])).toEqual([
      ['a2ui-multiple-enabled-connections', DiagnosticSeverity.Error],
      ['a2ui-multiple-enabled-connections', DiagnosticSeverity.Error],
    ]);
    expect(diagnostics[0].message).toContain("also enabled on 'mobile'");
    expect(diagnostics[1].message).toContain("also enabled on 'web'");

    // The diagnostic spans the `a2ui_enabled: True` line.
    const lines = source.split('\n');
    const { start, end } = diagnostics[0].range;
    expect(lines[start.line].slice(start.character, end.character)).toBe(
      'a2ui_enabled: True'
    );
  });

  it('warns on an a2ui layout in a connection without a2ui_enabled', () => {
    for (const capabilities of [
      '',
      `    capabilities:
        a2ui_enabled: False`,
    ]) {
      const source = connection('web', capabilities, a2uiFormat);
      const diagnostics = capabilityDiagnostics(source);
      expect(diagnostics.map(d => [d.code, d.severity])).toEqual([
        ['a2ui-not-enabled', DiagnosticSeverity.Warning],
      ]);
      expect(diagnostics[0].message).toContain("'picker'");
      expect(diagnostics[0].message).toContain("'web'");

      // The diagnostic spans the `a2ui` key, not the whole layout.
      const { start, end } = diagnostics[0].range;
      expect(start.line).toBe(end.line);
      expect(
        source.split('\n')[start.line].slice(start.character, end.character)
      ).toBe('a2ui');
    }
  });

  it('errors on a response format target in an A2UI-enabled connection', () => {
    const targetFormat = `
    response_formats:
        picker:
            description: "Pick one"
            target: "apex://PickerFormat"
        plain:
            description: "Plain"`;
    const source = connection('web', enabled, targetFormat);
    const diagnostics = capabilityDiagnostics(source);
    expect(diagnostics.map(d => [d.code, d.severity])).toEqual([
      ['a2ui-enabled-format-target', DiagnosticSeverity.Error],
    ]);
    expect(diagnostics[0].message).toContain("'picker'");
    expect(diagnostics[0].message).toContain("'web'");

    const { start, end } = diagnostics[0].range;
    expect(
      source.split('\n')[start.line].slice(start.character, end.character)
    ).toBe('target: "apex://PickerFormat"');
  });

  it('allows a response format target when A2UI is not enabled', () => {
    for (const capabilities of [
      '',
      `    capabilities:
        a2ui_enabled: False`,
    ]) {
      const source = connection(
        'web',
        capabilities,
        `
    response_formats:
        picker:
            description: "Pick one"
            target: "apex://PickerFormat"`
      );
      expect(capabilityDiagnostics(source)).toEqual([]);
    }
  });

  it('does not warn on response formats without a2ui', () => {
    const source = connection(
      'web',
      '',
      `
    response_formats:
        plain:
            description: "Plain"
            source: "response_format://SurfaceAction__MessagingChoices"`
    );
    expect(capabilityDiagnostics(source)).toEqual([]);
  });
});
