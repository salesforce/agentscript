#!/usr/bin/env node

/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * VSIX smoke test for the bundled Agent Script language server.
 *
 * Copies the staged dist/ (from `node esbuild.mjs --stage`) into a fresh temp
 * directory, so no node_modules is on Node's resolution path, the same as an
 * installed VSIX. Then it forks server.mjs the way vscode-languageclient does
 * for TransportKind.ipc, sends `initialize` and a `didOpen` of a sample file
 * with a deliberate error, and waits for `textDocument/publishDiagnostics` to
 * report that error.
 *
 * Exits non-zero if the server fails to start, exits early, or doesn't publish
 * the expected diagnostic within the timeout. Runs as part of `prepackage`.
 *
 * Usage: node scripts/smoke-test.mjs [dist-dir]   (default: staging/dist)
 */

import { fork } from 'child_process';
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const TIMEOUT_MS = 30_000;
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(packageDir, process.argv[2] ?? 'staging/dist');

// `not_a_field` isn't in the schema, so a working parse + lint pass must report
// an `unknown-field` diagnostic. (Without it the file is clean and the server
// publishes [], which can't tell "parsed fine" apart from "the parser never
// ran".)
const SAMPLE = `system:
  instructions: "Smoke test agent"
  not_a_field: "x"
`;

if (!existsSync(join(distDir, 'server.mjs'))) {
  console.error(
    `VSIX smoke test FAILED: ${join(distDir, 'server.mjs')} not found. ` +
      'Run `node esbuild.mjs --stage` first.'
  );
  process.exit(1);
}

const workDir = realpathSync(
  mkdtempSync(join(tmpdir(), 'agentscript-vsix-smoke-'))
);
const serverPath = join(workDir, 'dist', 'server.mjs');
const docUri = pathToFileURL(join(workDir, 'smoke.agent')).href;
cpSync(distDir, join(workDir, 'dist'), { recursive: true });

let output = '';
let settled = false;
let child;
const timer = setTimeout(
  () => finish(1, `no diagnostics within ${TIMEOUT_MS / 1000}s`),
  TIMEOUT_MS
);

function finish(code, message) {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  child?.kill('SIGKILL');
  rmSync(workDir, { recursive: true, force: true });
  if (code === 0) {
    console.log(`VSIX smoke test passed: ${message}`);
  } else {
    console.error(`VSIX smoke test FAILED: ${message}`);
    if (output) console.error(`--- server output ---\n${output.trimEnd()}`);
  }
  process.exitCode = code;
}

// Kill the server and remove the temp dir even if this script throws.
process.on('exit', () => finish(1, 'smoke test script crashed'));

// The test only proves anything if the bundle can't fall back on node_modules.
for (let dir = workDir; ; dir = dirname(dir)) {
  if (existsSync(join(dir, 'node_modules'))) {
    finish(1, `${join(dir, 'node_modules')} is on the resolution path`);
  }
  if (dirname(dir) === dir) break;
}

function send(message) {
  child.send({ jsonrpc: '2.0', ...message });
}

function onMessage(msg) {
  // Response to our initialize request (server-to-client requests carry a method).
  if (msg.id === 1 && msg.method === undefined) {
    if (msg.error) {
      finish(1, `initialize failed: ${JSON.stringify(msg.error)}`);
      return;
    }
    send({ method: 'initialized', params: {} });
    send({
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: docUri,
          languageId: 'agentscript',
          version: 1,
          text: SAMPLE,
        },
      },
    });
  } else if (msg.method === 'window/logMessage') {
    output += `[log] ${msg.params.message}\n`;
  } else if (
    msg.method === 'textDocument/publishDiagnostics' &&
    msg.params.uri === docUri
  ) {
    const diagnostics = Array.isArray(msg.params.diagnostics)
      ? msg.params.diagnostics
      : [];
    const summary =
      diagnostics
        .map(
          d =>
            `  ${d.range.start.line + 1}:${d.range.start.character + 1} [${d.code ?? d.source}] ${d.message}`
        )
        .join('\n') || '  (none)';
    // Any diagnostic isn't enough: the server reports a parser exception as a
    // "Parse error: ..." diagnostic, so require the one the sample should get.
    if (!diagnostics.some(d => d.code === 'unknown-field')) {
      finish(
        1,
        `expected an unknown-field diagnostic for the sample, got:\n${summary}`
      );
      return;
    }
    finish(0, `${diagnostics.length} diagnostic(s) received\n${summary}`);
  }
}

if (!settled) {
  const env = { ...process.env };
  delete env.NODE_PATH;

  child = fork(serverPath, ['--node-ipc', `--clientProcessId=${process.pid}`], {
    cwd: workDir,
    env,
    execArgv: [],
    silent: true,
  });
  child.stdout.on('data', chunk => (output += chunk));
  child.stderr.on('data', chunk => (output += chunk));
  child.on('message', onMessage);
  child.on('error', err => finish(1, `failed to start server: ${err.message}`));
  child.on('exit', (code, signal) =>
    finish(1, `server exited early (code ${code}, signal ${signal})`)
  );

  send({
    id: 1,
    method: 'initialize',
    params: {
      processId: process.pid,
      clientInfo: { name: 'agentscript-vsix-smoke' },
      rootUri: pathToFileURL(workDir).href,
      workspaceFolders: [
        { uri: pathToFileURL(workDir).href, name: 'agentscript-vsix-smoke' },
      ],
      capabilities: {
        workspace: { workspaceFolders: true, configuration: true },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: true },
          publishDiagnostics: {
            relatedInformation: true,
            versionSupport: false,
            tagSupport: { valueSet: [1, 2] },
            codeDescriptionSupport: true,
            dataSupport: true,
          },
        },
      },
      // Same options packages/vscode/src/extension.ts sends (default dialect).
      initializationOptions: { dialect: 'agentforce' },
    },
  });
}
