/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import {
  createContext,
  createCoreExtension,
  createTelemetryService,
  flushPromises,
  loadExtension,
} from './harness';

let env: Awaited<ReturnType<typeof loadExtension>>;
let telemetry: ReturnType<typeof createTelemetryService>;
let consoleError: MockInstance<Console['error']>;

beforeEach(async () => {
  env = await loadExtension();
  telemetry = createTelemetryService();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

function agentFile() {
  return env.vscode.createDocument({
    path: '/project/Agent.agent',
    languageId: 'agentscript',
  });
}

describe('core extension', () => {
  it('looks up salesforcedx-vscode-core', async () => {
    env.vscode.extensions.getExtension.mockReturnValue(
      createCoreExtension(telemetry)
    );

    env.extension.activate(createContext());
    await flushPromises();

    expect(env.vscode.extensions.getExtension).toHaveBeenCalledWith(
      'salesforce.salesforcedx-vscode-core'
    );
  });

  it('initializes telemetry from an already active core extension', async () => {
    const core = createCoreExtension(telemetry);
    env.vscode.extensions.getExtension.mockReturnValue(core);
    const context = createContext();

    env.extension.activate(context);
    await flushPromises();

    expect(core.activate).not.toHaveBeenCalled();
    expect(
      core.exports.services.TelemetryService.getInstance
    ).toHaveBeenCalledExactlyOnceWith('agent-script-language-client');
    expect(telemetry.initializeService).toHaveBeenCalledExactlyOnceWith(
      context
    );
    expect(telemetry.sendExtensionActivationEvent).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('activates a core extension that is present but inactive', async () => {
    const core = createCoreExtension(telemetry, false);
    env.vscode.extensions.getExtension.mockReturnValue(core);

    env.extension.activate(createContext());
    await flushPromises();

    expect(core.activate).toHaveBeenCalledOnce();
    expect(telemetry.sendExtensionActivationEvent).toHaveBeenCalledOnce();
  });

  describe.each([
    {
      failure: 'the core extension is not installed',
      message: 'Salesforce core extension not found',
      setUp: () => undefined,
    },
    {
      failure: 'core extension activation throws',
      message: 'core activation failed',
      setUp: () => {
        const core = createCoreExtension(telemetry, false);
        core.activate.mockImplementation(() => {
          throw new Error('core activation failed');
        });
        return core;
      },
    },
    {
      failure: 'core extension activation rejects',
      message: 'core activation rejected',
      setUp: () => {
        const core = createCoreExtension(telemetry, false);
        core.activate.mockRejectedValue(new Error('core activation rejected'));
        return core;
      },
    },
    {
      failure: 'the telemetry service fails to initialize',
      message: 'telemetry init failed',
      setUp: () => {
        telemetry.initializeService.mockRejectedValue(
          new Error('telemetry init failed')
        );
        return createCoreExtension(telemetry);
      },
    },
  ])('when $failure', ({ message, setUp }) => {
    it('still activates and starts the language client', async () => {
      env.vscode.extensions.getExtension.mockImplementation(setUp);

      expect(() => env.extension.activate(createContext())).not.toThrow();
      await flushPromises();

      expect(env.clients).toHaveLength(1);
      expect(env.clients[0].start).toHaveBeenCalledOnce();
      expect(consoleError).toHaveBeenCalledExactlyOnceWith(
        'Failed to initialize telemetry:',
        message
      );
    });

    it('sends no telemetry and tolerates later events', async () => {
      env.vscode.extensions.getExtension.mockImplementation(setUp);
      env.extension.activate(createContext());
      await flushPromises();

      env.vscode.openDocument(agentFile());
      env.clients[0].sendTelemetry({ eventName: 'server_event' });
      await env.extension.deactivate();

      expect(telemetry.sendExtensionActivationEvent).not.toHaveBeenCalled();
      expect(telemetry.sendCommandEvent).not.toHaveBeenCalled();
      expect(telemetry.sendEventData).not.toHaveBeenCalled();
      expect(telemetry.sendExtensionDeactivationEvent).not.toHaveBeenCalled();
    });
  });
});

describe('server telemetry forwarding', () => {
  beforeEach(() => {
    env.vscode.extensions.getExtension.mockReturnValue(
      createCoreExtension(telemetry)
    );
  });

  it('forwards onTelemetry events to the telemetry service', async () => {
    env.extension.activate(createContext());
    await flushPromises();

    env.clients[0].sendTelemetry({
      eventName: 'agentscript_compile',
      properties: { dialect: 'agentforce' },
      measures: { durationMs: 12 },
    });

    expect(telemetry.sendEventData).toHaveBeenCalledExactlyOnceWith(
      'agentscript_compile',
      { dialect: 'agentforce' },
      { durationMs: 12 }
    );
  });

  it('drops events without an eventName', async () => {
    env.extension.activate(createContext());
    await flushPromises();

    env.clients[0].sendTelemetry({ properties: { dialect: 'agentforce' } });

    expect(telemetry.sendEventData).not.toHaveBeenCalled();
  });

  it('drops events that arrive before telemetry is ready', async () => {
    env.extension.activate(createContext());

    env.clients[0].sendTelemetry({ eventName: 'early' });
    await flushPromises();

    expect(telemetry.sendEventData).not.toHaveBeenCalled();
  });

  it('forwards events from a client restarted by a dialect change', async () => {
    env.extension.activate(createContext());
    await flushPromises();

    env.vscode.changeConfiguration({ 'agentscript.dialect': 'agentscript' });
    await flushPromises();
    env.clients[1].sendTelemetry({ eventName: 'after_restart' });

    expect(telemetry.sendEventData).toHaveBeenCalledExactlyOnceWith(
      'after_restart',
      undefined,
      undefined
    );
  });
});
