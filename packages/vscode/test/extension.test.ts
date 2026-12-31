/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import * as path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  EXTENSION_PATH,
  createContext,
  createCoreExtension,
  createTelemetryService,
  deferred,
  flushPromises,
  loadExtension,
} from './harness';

let env: Awaited<ReturnType<typeof loadExtension>>;
let telemetry: ReturnType<typeof createTelemetryService>;

beforeEach(async () => {
  env = await loadExtension();
  telemetry = createTelemetryService();
  env.vscode.extensions.getExtension.mockReturnValue(
    createCoreExtension(telemetry)
  );
});

function activate() {
  const context = createContext();
  env.extension.activate(context);
  return context;
}

function untitled(text: string) {
  return env.vscode.createDocument({
    scheme: 'untitled',
    path: 'Untitled-1',
    text,
  });
}

describe('@dialect autodetect', () => {
  it('switches plaintext documents that are open at activation', () => {
    const doc = untitled('# @dialect: agentforce=2.2\nconfig:');
    env.vscode.workspace.textDocuments.push(doc);

    activate();

    expect(
      env.vscode.languages.setTextDocumentLanguage
    ).toHaveBeenCalledExactlyOnceWith(doc, 'agentscript');
  });

  it('switches plaintext documents opened after activation', () => {
    activate();
    const doc = untitled('#@dialect:agentscript');

    env.vscode.openDocument(doc);

    expect(
      env.vscode.languages.setTextDocumentLanguage
    ).toHaveBeenCalledExactlyOnceWith(doc, 'agentscript');
  });

  it.each([
    '# @DIALECT: agentforce',
    '# @Dialect: AgentScript=1.0',
    '#   @dialect:agentforce',
  ])('detects %j (any case, any spacing after #)', firstLine => {
    activate();
    env.vscode.openDocument(untitled(firstLine));

    expect(env.vscode.languages.setTextDocumentLanguage).toHaveBeenCalledWith(
      expect.anything(),
      'agentscript'
    );
  });

  // Regression test: agentfabric files belong to the Agent Fabric extension,
  // so autodetect must not claim them.
  it.each([
    '# @dialect: agentfabric',
    '#@dialect:agentfabric=1.0',
    '# @dialect:   AgentFabric',
    '# @DIALECT: AGENTFABRIC',
  ])('leaves %j as plaintext', firstLine => {
    const atActivation = untitled(firstLine);
    env.vscode.workspace.textDocuments.push(atActivation);
    activate();

    env.vscode.openDocument(untitled(firstLine));
    env.vscode.editLine(atActivation, 0, firstLine);

    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();
  });

  it.each([
    ['no annotation', 'config:'],
    ['annotation below line 0', 'config:\n# @dialect: agentforce'],
    ['indented annotation', '  # @dialect: agentforce'],
  ])('ignores a document with %s', (_, text) => {
    activate();
    env.vscode.openDocument(untitled(text));

    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();
  });

  it('ignores documents that already have a language other than plaintext', () => {
    activate();
    env.vscode.openDocument(
      env.vscode.createDocument({
        path: '/notes.md',
        languageId: 'markdown',
        text: '# @dialect: agentforce',
      })
    );

    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();
  });

  it('re-checks when line 0 changes', () => {
    activate();
    const doc = untitled('');
    env.vscode.openDocument(doc);
    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();

    env.vscode.editLine(doc, 0, '# @dialect: agentforce');

    expect(
      env.vscode.languages.setTextDocumentLanguage
    ).toHaveBeenCalledExactlyOnceWith(doc, 'agentscript');
  });

  it('does not re-check when only lines below line 0 change', () => {
    activate();
    // e.g. the user switched this document back to plaintext by hand
    const doc = untitled('# @dialect: agentforce\nconfig:');

    env.vscode.editLine(doc, 1, 'system:');

    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();
  });
});

describe('genAiPlannerBundles exclusion', () => {
  const WARNING =
    'This file should not be edited. It is a read-only version of the AgentScript used to generate the GenAiPlannerBundle.';

  it.each([
    '/project/force-app/main/default/genAiPlannerBundles/Agent/Agent.agent',
    'C:\\project\\force-app\\main\\default\\genAiPlannerBundles\\Agent\\Agent.agent',
  ])('flips %s to plaintext and warns', fsPath => {
    activate();
    const doc = env.vscode.createDocument({
      path: fsPath,
      languageId: 'agentscript',
    });

    env.vscode.openDocument(doc);

    expect(
      env.vscode.languages.setTextDocumentLanguage
    ).toHaveBeenCalledExactlyOnceWith(doc, 'plaintext');
    expect(
      env.vscode.window.showWarningMessage
    ).toHaveBeenCalledExactlyOnceWith(WARNING);
  });

  it('does not switch the plaintext re-open back to agentscript', () => {
    activate();
    env.vscode.openDocument(
      env.vscode.createDocument({
        path: '/project/genAiPlannerBundles/Agent/Agent.agent',
        text: '# @dialect: agentforce',
      })
    );

    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();
    expect(env.vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('only applies to file: documents', () => {
    activate();
    env.vscode.openDocument(
      env.vscode.createDocument({
        scheme: 'git',
        path: '/project/genAiPlannerBundles/Agent/Agent.agent',
        languageId: 'agentscript',
      })
    );

    expect(env.vscode.languages.setTextDocumentLanguage).not.toHaveBeenCalled();
    expect(env.vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('does not report excluded files in telemetry', async () => {
    const doc = env.vscode.createDocument({
      path: '/project/genAiPlannerBundles/Agent/Agent.agent',
      languageId: 'agentscript',
    });
    env.vscode.workspace.textDocuments.push(doc);
    activate();
    await flushPromises();

    env.vscode.openDocument(doc);

    expect(telemetry.sendCommandEvent).not.toHaveBeenCalled();
  });
});

describe('agentscript.dialect restart', () => {
  it('starts a client with the configured dialect', () => {
    env.vscode.setConfiguration({ 'agentscript.dialect': 'agentscript' });

    activate();

    expect(env.clients).toHaveLength(1);
    const [client] = env.clients;
    expect(client.start).toHaveBeenCalledOnce();
    expect(client.clientOptions.initializationOptions?.dialect).toBe(
      'agentscript'
    );
    expect(client.serverOptions).toMatchObject({
      run: { module: path.join(EXTENSION_PATH, 'dist', 'server.mjs') },
    });
  });

  it('defaults the dialect to agentforce', () => {
    activate();

    expect(env.clients[0].clientOptions.initializationOptions?.dialect).toBe(
      'agentforce'
    );
  });

  it('restarts the client with the new dialect', async () => {
    activate();
    const [first] = env.clients;

    env.vscode.changeConfiguration({ 'agentscript.dialect': 'agentscript' });
    await flushPromises();

    expect(first.stop).toHaveBeenCalledOnce();
    expect(env.clients).toHaveLength(2);
    const second = env.clients[1];
    expect(second.start).toHaveBeenCalledOnce();
    expect(second.clientOptions.initializationOptions?.dialect).toBe(
      'agentscript'
    );
  });

  it('restarts again on each later change', async () => {
    activate();

    env.vscode.changeConfiguration({ 'agentscript.dialect': 'agentscript' });
    await flushPromises();
    env.vscode.changeConfiguration({ 'agentscript.dialect': 'agentforce' });
    await flushPromises();

    expect(env.clients).toHaveLength(3);
    expect(env.clients[1].stop).toHaveBeenCalledOnce();
    expect(env.clients[2].start).toHaveBeenCalledOnce();
    expect(env.clients[2].clientOptions.initializationOptions?.dialect).toBe(
      'agentforce'
    );
  });

  it('starts exactly one client, from the latest change, when changes overlap a pending stop', async () => {
    activate();
    const [first] = env.clients;
    const stopping = deferred();
    first.stop.mockReturnValue(stopping.promise);

    env.vscode.changeConfiguration({ 'agentscript.dialect': 'agentscript' });
    env.vscode.changeConfiguration({ 'agentscript.dialect': 'agentforce' });
    await flushPromises();
    expect(env.clients).toHaveLength(1);

    stopping.resolve();
    await flushPromises();

    expect(first.stop).toHaveBeenCalledOnce();
    expect(env.clients).toHaveLength(2);
    expect(env.clients[1].start).toHaveBeenCalledOnce();
    expect(env.clients[1].clientOptions.initializationOptions?.dialect).toBe(
      'agentforce'
    );
  });

  it('ignores other settings', async () => {
    activate();

    env.vscode.changeConfiguration({ 'agentscript.trace.server': 'verbose' });
    await flushPromises();

    expect(env.clients).toHaveLength(1);
    expect(env.clients[0].stop).not.toHaveBeenCalled();
  });

  it('stops the client on deactivate', async () => {
    activate();
    await flushPromises();

    await env.extension.deactivate();

    expect(env.clients[0].stop).toHaveBeenCalledOnce();
    expect(telemetry.sendExtensionDeactivationEvent).toHaveBeenCalledOnce();
  });
});

describe('agentScriptFile_opened telemetry', () => {
  function agentFile(fsPath = '/project/main/default/Agent.agent') {
    return env.vscode.createDocument({
      path: fsPath,
      languageId: 'agentscript',
    });
  }

  it('reports each file once, however often it is opened', async () => {
    activate();
    await flushPromises();
    const doc = agentFile();

    env.vscode.openDocument(doc);
    env.vscode.openDocument(doc);
    env.vscode.openDocument(agentFile());

    expect(telemetry.sendCommandEvent).toHaveBeenCalledExactlyOnceWith(
      'agentScriptFile_opened',
      undefined,
      { scheme: 'file', fileName: 'Agent.agent' }
    );
  });

  it('reports different files separately', async () => {
    activate();
    await flushPromises();

    env.vscode.openDocument(agentFile('/project/One.agent'));
    env.vscode.openDocument(agentFile('/project/Two.agent'));

    expect(telemetry.sendCommandEvent).toHaveBeenCalledTimes(2);
  });

  it('reports files open at activation once telemetry is ready', async () => {
    const doc = agentFile();
    env.vscode.workspace.textDocuments.push(doc);

    activate();
    expect(telemetry.sendCommandEvent).not.toHaveBeenCalled();
    await flushPromises();
    env.vscode.openDocument(doc);

    expect(telemetry.sendCommandEvent).toHaveBeenCalledOnce();
  });

  it('reports files opened while telemetry is still starting', async () => {
    activate();
    const doc = agentFile();
    env.vscode.workspace.textDocuments.push(doc);
    env.vscode.openDocument(doc);

    await flushPromises();

    expect(telemetry.sendCommandEvent).toHaveBeenCalledOnce();
  });

  it('does not report files in other languages', async () => {
    activate();
    await flushPromises();

    env.vscode.openDocument(untitled('config:'));

    expect(telemetry.sendCommandEvent).not.toHaveBeenCalled();
  });
});
