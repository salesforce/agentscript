/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Test double for `vscode-languageclient/node`. The real LanguageClient forks
 * the language server. vitest.config.mts aliases the module to this file.
 */
import { vi } from 'vitest';

export const TransportKind = { stdio: 0, ipc: 1, pipe: 2, socket: 3 } as const;

/** Every client the extension has constructed, oldest first. */
export const clients: LanguageClient[] = [];

export class LanguageClient {
  readonly start = vi.fn(() => Promise.resolve());
  readonly stop = vi.fn(() => Promise.resolve());
  private readonly telemetryListeners: ((data: unknown) => void)[] = [];

  constructor(
    readonly id: string,
    readonly name: string,
    readonly serverOptions: unknown,
    readonly clientOptions: { initializationOptions?: { dialect?: string } }
  ) {
    clients.push(this);
  }

  onTelemetry(listener: (data: unknown) => void) {
    this.telemetryListeners.push(listener);
    return { dispose: () => {} };
  }

  /** Emit a telemetry event as the language server would. */
  sendTelemetry(data: unknown): void {
    for (const listener of this.telemetryListeners) listener(data);
  }
}
