/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Test double for the `vscode` module, which only exists inside the VS Code
 * extension host. vitest.config.mts aliases `vscode` to this file.
 *
 * Covers only the API surface src/ uses, plus helpers to fire events.
 */
import { vi } from 'vitest';

interface Disposable {
  dispose(): void;
}

function createEmitter<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    event(listener: (event: T) => void): Disposable {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fire(event: T): void {
      for (const listener of listeners) listener(event);
    },
  };
}

export interface FakeDocument {
  uri: { scheme: string; fsPath: string; toString(): string };
  languageId: string;
  readonly lineCount: number;
  lineAt(line: number): { text: string };
  lines: string[];
}

export function createDocument(options: {
  path: string;
  scheme?: string;
  languageId?: string;
  text?: string;
}): FakeDocument {
  const {
    path,
    scheme = 'file',
    languageId = 'plaintext',
    text = '',
  } = options;
  return {
    uri: { scheme, fsPath: path, toString: () => `${scheme}:${path}` },
    languageId,
    lines: text.split('\n'),
    get lineCount() {
      return this.lines.length;
    },
    lineAt(line) {
      return { text: this.lines[line] };
    },
  };
}

interface ContentChangeEvent {
  document: FakeDocument;
  contentChanges: { range: { start: { line: number } } }[];
}

interface ConfigurationChangeEvent {
  affectsConfiguration(section: string): boolean;
}

const didOpen = createEmitter<FakeDocument>();
const didChange = createEmitter<ContentChangeEvent>();
const didChangeConfiguration = createEmitter<ConfigurationChangeEvent>();
const settings = new Map<string, unknown>();

export const workspace = {
  textDocuments: [] as FakeDocument[],
  onDidOpenTextDocument: didOpen.event,
  onDidChangeTextDocument: didChange.event,
  onDidChangeConfiguration: didChangeConfiguration.event,
  getConfiguration: (section: string) => ({
    get: <T>(key: string, defaultValue: T): T => {
      const id = `${section}.${key}`;
      return settings.has(id) ? (settings.get(id) as T) : defaultValue;
    },
  }),
};

export const languages = {
  setTextDocumentLanguage: vi.fn((doc: FakeDocument, _languageId: string) =>
    Promise.resolve(doc)
  ),
};

export const window = {
  showWarningMessage: vi.fn((_message: string) => Promise.resolve(undefined)),
};

export const extensions = {
  getExtension: vi.fn((_id: string): unknown => undefined),
};

/** Fire onDidOpenTextDocument, as VS Code does when a document is opened. */
export function openDocument(doc: FakeDocument): void {
  didOpen.fire(doc);
}

/** Replace one line of `doc` and fire onDidChangeTextDocument for it. */
export function editLine(doc: FakeDocument, line: number, text: string): void {
  doc.lines[line] = text;
  didChange.fire({
    document: doc,
    contentChanges: [{ range: { start: { line } } }],
  });
}

/** Set settings (e.g. `agentscript.dialect`) without firing an event. */
export function setConfiguration(values: Record<string, unknown>): void {
  for (const [id, value] of Object.entries(values)) settings.set(id, value);
}

/** Update settings and fire onDidChangeConfiguration for them. */
export function changeConfiguration(values: Record<string, unknown>): void {
  setConfiguration(values);
  const changed = Object.keys(values);
  didChangeConfiguration.fire({
    affectsConfiguration: section =>
      changed.some(id => id === section || id.startsWith(`${section}.`)),
  });
}
