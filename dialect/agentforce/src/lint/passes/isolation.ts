/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Isolation rules.
 *
 * When `config.isolation` sets `mode: "microvm"`, the agent's only node is its
 * orchestrator, whatever the agent type. This pass reports what an isolated agent can't use:
 *
 * - `start_agent`, `subagent`, `connected_subagent`, `workflow` and `topic`
 *   blocks                                → isolation-forbidden-<block>
 * - top-level `actions` and orchestrator `actions`
 *                                         → isolation-forbidden-actions
 * - top-level `bundles`                   → isolation-forbidden-bundles
 * - `config.file_upload` with `mode: "managed"`, because the orchestrator
 *   gets no file references             → isolation-forbidden-file_upload
 * - `system.strip_salesforce_instructions`
 *                                         → isolation-forbidden-strip_salesforce_instructions
 * - no `orchestrator` block              → isolation-missing-orchestrator
 * - `if` in `system.instructions`, which the compiler adds before the
 *   orchestrator's instructions as static text, except for a GoalBasedAgent
 *                                         → isolation-conditional-system-instructions
 * - `if` in a connection's `additional_system_instructions`, because only a
 *   subagent adds conditional connection text back and an isolated agent has
 *   none, so the compiler would drop it
 *                                         → isolation-conditional-connection-system-instructions
 *
 * It also reports the pilot/beta terms notice on `config.isolation`
 *                                         → isolation-beta-notice (information)
 *
 * `context.search`, `context.salesforce` and `context.data_cloud` stay
 * GoalBasedAgent-only; the `gba-only-blocks` pass reports them.
 */

import type {
  AstNodeLike,
  AstRoot,
  LintPass,
  PassStore,
  Statement,
} from '@agentscript/language';
import {
  IfStatement,
  attachDiagnostic,
  isAstNodeLike,
  isNamedMap,
  lintDiagnostic,
  storeKey,
} from '@agentscript/language';
import type { Range } from '@agentscript/types';
import { DiagnosticSeverity } from '@agentscript/types';
import {
  extractStringValue,
  getBlockRange,
  getFieldKeyRange,
} from '../utils.js';

/** Node blocks an isolated agent can't use; its orchestrator is its only node. */
const FORBIDDEN_NODE_BLOCKS = [
  'start_agent',
  'subagent',
  'connected_subagent',
  'workflow',
  'topic',
] as const;

export const ISOLATION_BETA_NOTICE =
  "Isolation is a pilot or beta service that is subject to the Beta Services Terms at Agreements - Salesforce.com (salesforce.com/company/legal/customer-agreements) or a written Unified Pilot Agreement if executed by Customer, and applicable terms in the Product Terms Directory (ptd.salesforce.com). Use of this pilot or beta service is at the Customer's sole discretion.";

type Fields = AstNodeLike & Record<string, unknown>;

function fieldsOf(value: unknown): Fields | undefined {
  return isAstNodeLike(value) ? (value as Fields) : undefined;
}

/**
 * Whether the script sets `config.isolation` with `mode: "microvm"`, the only
 * mode that starts a micro virtual machine. A missing or unknown mode is
 * reported by the schema (`missing-required-field`, `constraint-enum`), and
 * the compiler omits the block, so the isolation rules don't apply.
 */
export function isIsolated(root: AstRoot): boolean {
  return extractStringValue(isolationOf(root)?.mode) === 'microvm';
}

/**
 * Whether the script has a `config.isolation` block, whatever its mode. The
 * `gba-only-blocks` pass uses it to allow an orchestrator, so a missing or
 * unknown mode reports only the mode error, not an agent_type error.
 */
export function hasIsolationConfig(root: AstRoot): boolean {
  return isolationOf(root) !== undefined;
}

function isolationOf(root: AstRoot): Fields | undefined {
  const config = fieldsOf((root as Record<string, unknown>).config);
  return fieldsOf(config?.isolation);
}

function isGoalBasedAgent(config: Fields | undefined): boolean {
  const agentType = extractStringValue(config?.agent_type);
  return agentType?.trim().toLowerCase() === 'goalbasedagent';
}

function report(
  node: AstNodeLike,
  range: Range,
  message: string,
  code: string,
  severity: DiagnosticSeverity = DiagnosticSeverity.Error
): void {
  attachDiagnostic(node, lintDiagnostic(range, message, severity, code));
}

function reportField(node: unknown, field: string, code: string): void {
  if (!isAstNodeLike(node)) return;
  report(
    node,
    getFieldKeyRange(node),
    `'${field}' isn't supported when config.isolation is set.`,
    code
  );
}

class IsolationPass implements LintPass {
  readonly id = storeKey('isolation');
  readonly description =
    'An agent that sets config.isolation has only an orchestrator node: no ' +
    'other nodes, actions, bundles, managed file_upload, ' +
    'strip_salesforce_instructions or conditional system instructions.';

  run(_store: PassStore, root: AstRoot): void {
    if (!isIsolated(root)) return;
    const rootFields = root as Record<string, unknown>;
    const config = fieldsOf(rootFields.config);

    checkIsolationBlock(config?.isolation, rootFields.orchestrator);
    checkForbiddenNodes(rootFields);
    reportField(rootFields.actions, 'actions', 'isolation-forbidden-actions');
    reportField(rootFields.bundles, 'bundles', 'isolation-forbidden-bundles');
    checkOrchestratorActions(rootFields.orchestrator);
    checkFileUpload(config?.file_upload);
    checkSystem(fieldsOf(rootFields.system), isGoalBasedAgent(config));
    checkConnections(rootFields.connection);
  }
}

/**
 * Report the beta notice on `config.isolation`, and a missing `orchestrator`
 * block there.
 */
function checkIsolationBlock(isolation: unknown, orchestrators: unknown): void {
  if (!isAstNodeLike(isolation)) return;
  report(
    isolation,
    getFieldKeyRange(isolation),
    ISOLATION_BETA_NOTICE,
    'isolation-beta-notice',
    DiagnosticSeverity.Information
  );
  if (isNamedMap(orchestrators) && orchestrators.size > 0) return;
  report(
    isolation,
    getFieldKeyRange(isolation),
    "An agent that sets config.isolation needs an 'orchestrator' block. " +
      "It's the agent's only node.",
    'isolation-missing-orchestrator'
  );
}

/** Report every node block other than the orchestrator. */
function checkForbiddenNodes(rootFields: Record<string, unknown>): void {
  for (const block of FORBIDDEN_NODE_BLOCKS) {
    const nodes = rootFields[block];
    if (!isNamedMap(nodes)) continue;
    for (const [name, node] of nodes) {
      if (!isAstNodeLike(node)) continue;
      report(
        node,
        getFieldKeyRange(node),
        `'${block} ${name}' isn't supported when config.isolation is set. ` +
          `An isolated agent's only node is its orchestrator.`,
        `isolation-forbidden-${block}`
      );
    }
  }
}

/** Report `actions` on an orchestrator. */
function checkOrchestratorActions(orchestrators: unknown): void {
  if (!isNamedMap(orchestrators)) return;
  for (const [name, block] of orchestrators) {
    const actions = fieldsOf(block)?.actions;
    if (!isAstNodeLike(actions)) continue;
    report(
      actions,
      getFieldKeyRange(actions),
      `Orchestrator '${name}' can't define 'actions' when config.isolation is set.`,
      'isolation-forbidden-actions'
    );
  }
}

/**
 * Report `system.strip_salesforce_instructions`, and `if` in
 * `system.instructions` unless the agent is a GoalBasedAgent, whose
 * orchestrator doesn't take the system instructions.
 */
function checkSystem(system: Fields | undefined, goalBased: boolean): void {
  reportField(
    system?.strip_salesforce_instructions,
    'system.strip_salesforce_instructions',
    'isolation-forbidden-strip_salesforce_instructions'
  );
  if (goalBased) return;
  checkConditionalInstructions(
    system?.instructions,
    "System instructions can't use 'if' when config.isolation is set. " +
      "They're added before the orchestrator's instructions as static text.",
    'isolation-conditional-system-instructions'
  );
}

/** Report `if` in a connection's `additional_system_instructions`. */
function checkConnections(connections: unknown): void {
  if (!isNamedMap(connections)) return;
  for (const [name, connection] of connections) {
    checkConditionalInstructions(
      fieldsOf(connection)?.additional_system_instructions,
      `Connection '${name}' additional_system_instructions can't use 'if' ` +
        'when config.isolation is set. Only subagents add conditional ' +
        "connection instructions, and an isolated agent's only node is " +
        'its orchestrator.',
      'isolation-conditional-connection-system-instructions'
    );
  }
}

/**
 * Report `config.file_upload.mode: "managed"`. Managed mode delivers a file
 * only to a node whose prompt names it, and the orchestrator gets no file
 * references. The other modes work.
 */
function checkFileUpload(fileUpload: unknown): void {
  const mode = fieldsOf(fileUpload)?.mode;
  if (!isAstNodeLike(mode)) return;
  if (extractStringValue(mode)?.trim().toLowerCase() !== 'managed') return;
  report(
    mode,
    getFieldKeyRange(mode),
    "config.file_upload mode 'managed' isn't supported when config.isolation " +
      "is set, because the orchestrator gets no file references. Use 'auto', " +
      "'disabled' or 'error'.",
    'isolation-forbidden-file_upload'
  );
}

/**
 * Report each top-level `if` in an instructions procedure. The compiler adds
 * `system.instructions` before the orchestrator's instructions as static text,
 * and puts conditional connection `additional_system_instructions` only on
 * subagents, so under isolation neither can depend on a condition.
 */
function checkConditionalInstructions(
  instructions: unknown,
  message: string,
  code: string
): void {
  const procedure = fieldsOf(instructions);
  if (
    procedure?.__kind !== 'ProcedureValue' ||
    !Array.isArray(procedure.statements)
  ) {
    return;
  }
  for (const statement of procedure.statements as Statement[]) {
    if (!(statement instanceof IfStatement) || !isAstNodeLike(statement)) {
      continue;
    }
    report(statement, getBlockRange(statement), message, code);
  }
}

export function isolationRule(): LintPass {
  return new IsolationPass();
}
