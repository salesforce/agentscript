/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import * as path from 'path';
import { vi } from 'vitest';
import type { ExtensionContext } from 'vscode';
import type { TelemetryService } from '../src/telemetry';

/**
 * Load a fresh copy of the extension and its test doubles. src/ keeps
 * module-level state (the client, restart generation, reported files, the
 * cached core extension and the telemetry singleton), so every test needs
 * its own module instances.
 */
export async function loadExtension() {
  vi.resetModules();
  const vscode = await import('./doubles/vscode.js');
  const { clients } = await import('./doubles/vscode-languageclient.js');
  const extension = await import('../src/extension.js');
  return { vscode, clients, extension };
}

export const EXTENSION_PATH = path.join('/', 'extension');

export function createContext(): ExtensionContext {
  const context = {
    subscriptions: [],
    extension: { packageJSON: { name: 'agent-script-language-client' } },
    asAbsolutePath: (relativePath: string) =>
      path.join(EXTENSION_PATH, relativePath),
  };
  return context as unknown as ExtensionContext;
}

export function createTelemetryService() {
  return {
    initializeService: vi.fn<TelemetryService['initializeService']>(() =>
      Promise.resolve()
    ),
    sendExtensionActivationEvent:
      vi.fn<TelemetryService['sendExtensionActivationEvent']>(),
    sendExtensionDeactivationEvent:
      vi.fn<TelemetryService['sendExtensionDeactivationEvent']>(),
    sendException: vi.fn<TelemetryService['sendException']>(),
    sendCommandEvent: vi.fn<TelemetryService['sendCommandEvent']>(),
    sendEventData: vi.fn<TelemetryService['sendEventData']>(),
  } satisfies TelemetryService;
}

/** A stand-in for the salesforcedx-vscode-core extension. */
export function createCoreExtension(
  telemetryService: TelemetryService,
  isActive = true
) {
  const coreExtension = {
    isActive,
    activate: vi.fn(() => {
      coreExtension.isActive = true;
      return Promise.resolve();
    }),
    exports: {
      services: {
        TelemetryService: {
          getInstance: vi.fn((_name: string) => telemetryService),
        },
      },
    },
  };
  return coreExtension;
}

/** Let fire-and-forget promise chains (e.g. telemetry setup) settle. */
export function flushPromises(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => (resolve = r));
  return { promise, resolve };
}
