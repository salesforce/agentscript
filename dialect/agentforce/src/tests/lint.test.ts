/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { LintEngine, collectDiagnostics } from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import type { Diagnostic } from '@agentscript/types';
import { parseDocument, testSchemaCtx } from './test-utils.js';
import { defaultRules } from '../lint/passes/index.js';
import {
  ALLOWED_AGENT_TYPES,
  NON_PUBLIC_AGENT_TYPES,
} from '../lint/agent-types.js';
import { UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE } from '../lint/passes/system-message-variables.js';

function createLintEngine() {
  return new LintEngine({ passes: defaultRules() });
}

function runSecurityLint(source: string): Diagnostic[] {
  const ast = parseDocument(source);
  const engine = createLintEngine();
  const { diagnostics } = engine.run(ast, testSchemaCtx);
  return diagnostics;
}

function runLint(source: string): Diagnostic[] {
  const ast = parseDocument(source);
  const engine = createLintEngine();
  const { diagnostics: lintDiags } = engine.run(ast, testSchemaCtx);
  const astDiags = collectDiagnostics(ast);
  return [...astDiags, ...lintDiags];
}

// ============================================================================
// Empty block rule tests (emptyBlockPass)
// ============================================================================

describe('empty block rule', () => {
  it('reports error for empty inputs block', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  actions:
    get_weather:
      description: "Get weather data"
      inputs:
      target: "flow://get_weather"
  reasoning:
    instructions: ->
      |Do it
`);
    const emptyDiags = diagnostics.filter(d => d.code === 'empty-block');
    expect(emptyDiags).toHaveLength(1);
    expect(emptyDiags[0].message).toContain("'inputs'");
    expect(emptyDiags[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports error for empty outputs block', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  actions:
    get_weather:
      description: "Get weather data"
      outputs:
      target: "flow://get_weather"
  reasoning:
    instructions: ->
      |Do it
`);
    const emptyDiags = diagnostics.filter(d => d.code === 'empty-block');
    expect(emptyDiags).toHaveLength(1);
    expect(emptyDiags[0].message).toContain("'outputs'");
  });

  it('does not flag non-empty inputs block', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  actions:
    get_weather:
      description: "Get weather data"
      inputs:
        city: string
      target: "flow://get_weather"
  reasoning:
    instructions: ->
      |Do it
`);
    const emptyDiags = diagnostics.filter(d => d.code === 'empty-block');
    expect(emptyDiags).toHaveLength(0);
  });
});

// ============================================================================
// Action target scheme validation tests
// ============================================================================

describe('action target scheme validation', () => {
  it('allows flow:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Get_Account"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows apex:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "apex://MyApexClass"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows externalService:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "externalService://api"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows generatePromptResponse:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    summarize:
      description: "Summarize household financial details"
      target: "generatePromptResponse://wealthagent__SummarizeHouseholdFinancialDetails"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('reports error for unsupported scheme', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "mcp://server/tool"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('mcp://');
    expect(errors[0].message).toContain('Supported schemes');
  });

  it('reports error for target without URI scheme', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "just_a_name"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('just_a_name');
  });

  it('reports errors for multiple invalid targets', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    action_a:
      description: "A"
      target: "http://example.com"
    action_b:
      description: "B"
      target: "cli://my-command"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(2);
  });

  it('does not report when target is absent', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('checks targets in start_agent blocks', () => {
    const diagnostics = runSecurityLint(`
start_agent selector:
  label: "Selector"
  actions:
    lookup:
      description: "Lookup"
      target: "badscheme://foo"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('badscheme://');
  });

  it('allows quickAction:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    quick_action:
      description: "Execute Quick Action"
      target: "quickAction://SendEmail"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows api:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    call_api:
      description: "Call API"
      target: "api://external/endpoint"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows mcpTool:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    use_mcp_tool:
      description: "Use MCP Tool"
      target: "mcpTool://server/tool"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows platformMcpTool:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    use_platform_mcp_tool:
      description: "Use Platform MCP Tool"
      target: "platformMcpTool://server/tool"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows retriever:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    search_knowledge:
      description: "Search Knowledge"
      target: "retriever://knowledge_base"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows placeholder:// target but emits warning', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    stub_action:
      description: "Stub Action"
      target: "placeholder://future_implementation"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);

    const warnings = diagnostics.filter(
      d => d.code === 'placeholder-action-target'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toContain('placeholder target');
    expect(warnings[0].message).toContain('stub_action');
    expect(warnings[0].message).toContain(
      'Replace this with a real implementation before committing'
    );
  });

  it('warns for multiple placeholder actions', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    stub_one:
      description: "Stub One"
      target: "placeholder://implementation_one"
    stub_two:
      description: "Stub Two"
      target: "placeholder://implementation_two"
  reasoning:
    instructions: ->
      |Do it
`);

    const warnings = diagnostics.filter(
      d => d.code === 'placeholder-action-target'
    );
    expect(warnings).toHaveLength(2);
    expect(warnings.every(w => w.severity === DiagnosticSeverity.Warning)).toBe(
      true
    );
  });

  it('warns for placeholder in start_agent blocks', () => {
    const diagnostics = runSecurityLint(`
start_agent selector:
  label: "Selector"
  actions:
    stub_action:
      description: "Stub"
      target: "placeholder://tbd"
  reasoning:
    instructions: ->
      |Do it
`);

    const warnings = diagnostics.filter(
      d => d.code === 'placeholder-action-target'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('stub_action');
  });

  it('allows slack:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    send_slack_message:
      description: "Send Slack Message"
      target: "slack://channel/message"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows apexRest:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    call_apex_rest:
      description: "Call Apex REST"
      target: "apexRest://MyRestResource"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows auraEnabled:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    call_aura_method:
      description: "Call Aura Enabled Method"
      target: "auraEnabled://MyController.myMethod"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows cdpMlPrediction:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    run_prediction:
      description: "Run ML Prediction"
      target: "cdpMlPrediction://CustomerChurnModel"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows decisionTableAction:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    evaluate_table:
      description: "Evaluate Decision Table"
      target: "decisionTableAction://TestObject_DT_v1"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows createCatalogItemRequest:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    create_catalog_request:
      description: "Create Catalog Request"
      target: "createCatalogItemRequest://StandardItem"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows serviceCatalog:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    access_catalog:
      description: "Access Service Catalog"
      target: "serviceCatalog://CatalogItem123"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows executeIntegrationProcedure:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    execute_procedure:
      description: "Execute Integration Procedure"
      target: "executeIntegrationProcedure://OrderProcessing"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows integrationProcedureAction:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    integration_action:
      description: "Integration Procedure Action"
      target: "integrationProcedureAction://DataTransform"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows expressionSet:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    run_expression:
      description: "Run Expression Set"
      target: "expressionSet://CalculateTax"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows runExpressionSet:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    execute_expression:
      description: "Execute Expression Set"
      target: "runExpressionSet://ValidationRules"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows externalConnector:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    call_connector:
      description: "Call External Connector"
      target: "externalConnector://PaymentGateway"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });

  it('allows namedQuery:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    execute_query:
      description: "Execute Named Query"
      target: "namedQuery://CustomerRecentOrders"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(d => d.code === 'invalid-action-target');
    expect(errors).toHaveLength(0);
  });
});

// ============================================================================
// async_mode action flag validation tests (@W-23852778)
// ============================================================================

describe('async_mode action flag validation', () => {
  it('allows async_mode: True on a standardInvocableAction:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      async_mode: True
      target: "standardInvocableAction://Lookup_Order"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(errors).toHaveLength(0);
  });

  it('allows async_mode: False on any target scheme', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      async_mode: False
      target: "flow://Get_Account"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(errors).toHaveLength(0);
  });

  it('allows an action with no async_mode set on a non-standard-invocable target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Get_Account"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports error for async_mode: True on a flow:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    check_hours:
      description: "Check business hours"
      async_mode: True
      target: "flow://Check_Business_Hours"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('check_hours');
    expect(errors[0].message).toContain('async_mode: True');
    expect(errors[0].message).toContain('flow://');
    expect(errors[0].message).toContain('standardInvocableAction');
  });

  it('reports error for async_mode: True on an apex:// target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    call_apex:
      description: "Call Apex"
      async_mode: True
      target: "apex://MyApexClass"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(errors).toHaveLength(1);
  });

  it('reports errors for multiple actions with invalid async_mode usage', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    action_a:
      description: "Action A"
      async_mode: True
      target: "flow://Flow_A"
    action_b:
      description: "Action B"
      async_mode: True
      target: "externalService://api"
  reasoning:
    instructions: ->
      |Do it
`);

    const errors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(errors).toHaveLength(2);
  });

  it('reports error for async_mode: True on an unrecognized but syntactically valid scheme', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    custom_action:
      description: "Call a custom action"
      async_mode: True
      target: "custom://Action"
  reasoning:
    instructions: ->
      |Do it
`);

    const asyncErrors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(asyncErrors).toHaveLength(1);
    expect(asyncErrors[0].message).toContain('custom_action');
    expect(asyncErrors[0].message).toContain('async_mode: True');
    expect(asyncErrors[0].message).toContain('custom://');

    const targetErrors = diagnostics.filter(
      d => d.code === 'invalid-action-target'
    );
    expect(targetErrors).toHaveLength(1);
  });

  it('reports error for async_mode: True with a malformed target URI', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    broken_action:
      description: "Broken action"
      async_mode: True
      target: "not a url at all!!"
  reasoning:
    instructions: ->
      |Do it
`);

    const asyncErrors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(asyncErrors).toHaveLength(1);
    expect(asyncErrors[0].message).toContain('broken_action');
    expect(asyncErrors[0].message).toContain('async_mode: True');

    const targetErrors = diagnostics.filter(
      d => d.code === 'invalid-action-target'
    );
    expect(targetErrors).toHaveLength(1);
  });

  it('reports error for async_mode: True with a schemeless target', () => {
    const diagnostics = runSecurityLint(`
topic main:
  label: "Main"
  actions:
    nameless_action:
      description: "Nameless action"
      async_mode: True
      target: "just_a_name"
  reasoning:
    instructions: ->
      |Do it
`);

    const asyncErrors = diagnostics.filter(
      d => d.code === 'invalid-async-action-target'
    );
    expect(asyncErrors).toHaveLength(1);
    expect(asyncErrors[0].message).toContain('nameless_action');
    expect(asyncErrors[0].message).toContain('async_mode: True');

    const targetErrors = diagnostics.filter(
      d => d.code === 'invalid-action-target'
    );
    expect(targetErrors).toHaveLength(1);
  });
});

describe('action cache and execution mode validation', () => {
  const source = (expiration: string, mode: string) => `
config:
  developer_name: "Options"
start_agent main:
  description: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Lookup"
      cache:
        expiration: ${expiration}
  reasoning:
    instructions: ->
      |Lookup
    actions:
      lookup: @actions.lookup
        execution_mode: "${mode}"
`;

  it.each(['blocking', 'fire_and_forget'])(
    'accepts fractional seconds and execution_mode %s',
    mode => {
      const errors = runLint(source('1.5', mode)).filter(
        d => d.severity === DiagnosticSeverity.Error
      );
      expect(errors).toEqual([]);
    }
  );

  it.each(['0', '0.0001'])(
    'rejects expiration %s below one millisecond',
    expiration => {
      expect(
        runLint(source(expiration, 'fire_and_forget')).some(
          d => d.code === 'constraint-minimum'
        )
      ).toBe(true);
    }
  );

  it('rejects a negative expiration as a type-mismatch only', () => {
    // `-1` is a unary expression, not a number literal. The type-mismatch is
    // the only error; no constraint is checked against the parse placeholder.
    const codes = new Set(
      runLint(source('-1', 'fire_and_forget'))
        .filter(d => d.severity === DiagnosticSeverity.Error)
        .map(d => d.code)
    );
    expect([...codes]).toEqual(['type-mismatch']);
  });

  it('rejects expiration outside safe millisecond range', () => {
    expect(
      runLint(source('10000000000000', 'fire_and_forget')).some(
        d => d.code === 'constraint-maximum'
      )
    ).toBe(true);
  });

  it('rejects an unrecognized execution behavior', () => {
    expect(
      runLint(source('60', 'later')).some(d => d.code === 'constraint-enum')
    ).toBe(true);
  });

  it.each([
    'topic main:',
    'orchestrator main:',
    'subagent main:\n  schema: "node://commerce/shopper_agent/v1"',
    'subagent main:\n  schema: "node://tableau/analyze_data/v1"',
    'subagent main:\n  schema: "node://byon/team/worker/v1"',
  ])('accepts the execution behavior on %s', node => {
    const diagnostics = runLint(`
${node}
${node.startsWith('orchestrator') ? '' : '  description: "Main"'}
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Lookup"
  reasoning:
    actions:
      lookup: @actions.lookup
        execution_mode: "fire_and_forget"
`);
    expect(diagnostics.filter(d => d.code === 'unknown-field')).toEqual([]);
  });

  it('accepts fractional cache expiration on an orchestrator action', () => {
    const diagnostics = runLint(`
config:
  developer_name: "CacheOptions"
  agent_type: "GoalBasedAgent"
orchestrator main:
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Lookup"
      cache:
        expiration: 1.5
`);
    expect(
      diagnostics.filter(d => d.severity === DiagnosticSeverity.Error)
    ).toEqual([]);
  });
});

// ============================================================================
// Skill target scheme validation tests
// ============================================================================

describe('skill target scheme validation', () => {
  it('allows skill:// target on a top-level skill definition', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    target: "skill://Helper_v1"

subagent skilled:
  description: "References a skill"
  reasoning:
    instructions: ->
      |Do it
    skills:
      helper_skill: @skill_definitions.helper
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-target');
    expect(errors).toHaveLength(0);
  });

  it('reports error for unsupported skill target scheme', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    target: "skills://Helper_v1"

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-target');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('skills://');
    expect(errors[0].message).toContain('skill://');
  });

  it('reports error for skill target without URI scheme', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    target: "just_a_name"

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-target');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('just_a_name');
  });

  it('reports invalid-skill-shape when neither instructions nor target is present', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper: {}

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-shape');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'instructions'");
    expect(errors[0].message).toContain("'target'");
  });

  it('reports invalid-skill-shape when both instructions and target are present', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    instructions: "# Helper\\nInline body."
    description: "Helper skill"
    target: "skill://Helper_v1"

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-shape');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('both');
  });

  it('allows an inline skill with instructions and description', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    instructions: "# Helper\\nInline body."
    description: "Helper skill"

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-shape');
    expect(errors).toHaveLength(0);
  });

  it('reports invalid-skill-shape when an inline skill omits description', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    instructions: "# Helper\\nInline body."

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-shape');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'description'");
  });

  it('does not require description on a stored (target) skill', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    target: "skill://Helper_v1"

start_agent main:
  description: "Entry"
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(d => d.code === 'invalid-skill-shape');
    expect(errors).toHaveLength(0);
  });

  it('reports skills-not-supported-on-orchestrator for orchestrator reasoning.skills', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    target: "skill://Helper_v1"

orchestrator agent:
  reasoning:
    instructions: ->
      |Do it
    skills:
      helper_skill: @skill_definitions.helper
`);
    const errors = diagnostics.filter(
      d => d.code === 'skills-not-supported-on-orchestrator'
    );
    expect(errors).toHaveLength(1);
    // Not isolated: the compiler drops the skills, so it's only a warning.
    expect(errors[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(errors[0].message).toContain("Orchestrator 'agent'");
    expect(errors[0].message).toContain('which is ignored');
    expect(errors[0].range.start).toEqual({ line: 9, character: 4 });
  });

  it('reports skills-not-supported-on-orchestrator as an error under isolation', () => {
    const diagnostics = runSecurityLint(`
config:
  developer_name: "test_agent"
  agent_type: "AgentforceEmployeeAgent"
  isolation:
    mode: "microvm"

skill_definitions:
  helper:
    target: "skill://Helper_v1"

orchestrator agent:
  reasoning:
    instructions: ->
      |Do it
    skills:
      helper_skill: @skill_definitions.helper
`);
    const errors = diagnostics.filter(
      d => d.code === 'skills-not-supported-on-orchestrator'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain(
      'every skill definition is attached to the orchestrator'
    );
  });

  it('allows an orchestrator without reasoning.skills', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  helper:
    target: "skill://Helper_v1"

orchestrator agent:
  reasoning:
    instructions: ->
      |Do it
`);
    const errors = diagnostics.filter(
      d => d.code === 'skills-not-supported-on-orchestrator'
    );
    expect(errors).toHaveLength(0);
  });
});

// ============================================================================
// Node-level skill reference resolution (reasoning.skills map)
// ============================================================================

describe('node-level skill reference resolution', () => {
  it('accepts reasoning.skills handles bound to declared skill_definitions', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  myStoredSkill:
    target: "skill://Helper_v1"

subagent skilled:
  description: "References a declared skill by handle"
  reasoning:
    instructions: ->
      |Do it
    skills:
      my_stored_skill: @skill_definitions.myStoredSkill
`);
    const errors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(errors).toHaveLength(0);
  });

  it('flags a reasoning.skills handle bound to an undeclared skill definition', () => {
    const diagnostics = runSecurityLint(`
skill_definitions:
  myStoredSkill:
    target: "skill://Helper_v1"

subagent skilled:
  description: "References a missing skill definition"
  reasoning:
    instructions: ->
      |Do it
    skills:
      my_stored_skill: @skill_definitions.myStoredSkill
      broken: @skill_definitions.doesNotExist
`);
    const errors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('doesNotExist');
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });
});

// ============================================================================
// Duplicate key and required field tests (existing passes)
// ============================================================================

describe('duplicate key and required field rules', () => {
  it('reports duplicate description and target in action definition', () => {
    const diagnostics = runLint(`
topic main:
  description: "Main"
  actions:
    get_weather:
      description: "First description"
      description: "Duplicate description"
      target: "flow://test"
      target: "flow://duplicate"
  reasoning:
    instructions: ->
      |Do it
`);
    const dupDiags = diagnostics.filter(d => d.code === 'duplicate-key');
    expect(dupDiags.length).toBeGreaterThanOrEqual(2);
    const messages = dupDiags.map(d => d.message);
    expect(messages.some(m => m.includes("'description'"))).toBe(true);
    expect(messages.some(m => m.includes("'target'"))).toBe(true);
  });

  it('reports duplicate welcome and missing required error in messages', () => {
    const diagnostics = runLint(`
system:
  messages:
    welcome: "First welcome"
    welcome: "Second welcome"
`);
    const dupDiags = diagnostics.filter(d => d.code === 'duplicate-key');
    expect(dupDiags.length).toBeGreaterThanOrEqual(1);
    expect(dupDiags[0].message).toContain("'welcome'");

    const reqDiags = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqDiags.length).toBeGreaterThanOrEqual(1);
    expect(reqDiags.some(d => d.message.includes("'error'"))).toBe(true);
  });

  it('reports missing required description on topic', () => {
    const diagnostics = runLint(`
topic test:
  reasoning:
    instructions: ->
      |Do something
`);
    const reqDiags = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(reqDiags.length).toBeGreaterThanOrEqual(1);
    expect(reqDiags.some(d => d.message.includes("'description'"))).toBe(true);
  });
});

// ============================================================================
// Scalar-value-for-block rules (W-23357477)
// ============================================================================

describe('block field with scalar value', () => {
  it('reports an error for a bare scalar in model_config (block position)', () => {
    // W-23357477: `model_config` with just a bare string (no `model:` key)
    // used to parse silently with zero diagnostics.
    const diagnostics = runLint(`
config:
  developer_name: "TestAgent"
model_config:
  "model://sfdc_ai__DefaultGPT54"
`);
    const invalid = diagnostics.filter(d => d.code === 'invalid-block-value');
    expect(invalid.length).toBeGreaterThanOrEqual(1);
    expect(invalid[0].message).toContain('model_config');
    expect(invalid[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports an error for an inline scalar in model_config', () => {
    const diagnostics = runLint(`
config:
  developer_name: "TestAgent"
model_config: "model://sfdc_ai__DefaultGPT54"
`);
    const invalid = diagnostics.filter(d => d.code === 'invalid-block-value');
    expect(invalid.length).toBeGreaterThanOrEqual(1);
    expect(invalid[0].message).toContain('model_config');
  });

  it('accepts a valid nested model_config block', () => {
    const diagnostics = runLint(`
config:
  developer_name: "TestAgent"
model_config:
  model: "model://sfdc_ai__DefaultGPT54"
`);
    expect(diagnostics.filter(d => d.code === 'invalid-block-value')).toEqual(
      []
    );
  });

  it('accepts arbitrary model_config params (e.g. max_tokens)', () => {
    const diagnostics = runLint(`
config:
  developer_name: "TestAgent"
model_config:
  model: "model://sfdc_ai__DefaultGPT54"
  params:
    max_tokens: 2048
    temperature: 0.7
`);
    expect(diagnostics.filter(d => d.code === 'unknown-field')).toEqual([]);
  });

  it('does not flag inline type keywords on response format inputs', () => {
    // TypeDescriptor reports __fieldKind: 'Block' but legitimately accepts an
    // inline type keyword (e.g. `type: string`, `value: string`).
    const diagnostics = runLint(`
connection messaging:
  response_formats:
    constrained_format:
      target: "apex://Handler"
      inputs:
        greeting:
          type: string
            min_length: 1
        tags:
          type: list
            value: string
`);
    expect(diagnostics.filter(d => d.code === 'invalid-block-value')).toEqual(
      []
    );
  });
});

// ============================================================================
// Agentforce schema integration tests
// ============================================================================

describe('agentforce schema integration', () => {
  it('parses knowledge block fields', () => {
    const diagnostics = runLint(`
knowledge:
  citations_url: "https://example.com"
  rag_feature_config_id: "config_123"
  citations_enabled: True
`);

    const unknownField = diagnostics.filter(d => d.code === 'unknown-field');
    expect(unknownField).toHaveLength(0);
  });

  it('parses connection block', () => {
    const diagnostics = runLint(`
connection api:
  adaptive_response_allowed: True
`);

    const unknownBlock = diagnostics.filter(d => d.code === 'unknown-block');
    expect(unknownBlock).toHaveLength(0);
  });

  it('parses developer_name in config', () => {
    const diagnostics = runLint(`
config:
  developer_name: "MyAgent"
  agent_label: "My Agent"
`);

    const unknownField = diagnostics.filter(d => d.code === 'unknown-field');
    expect(unknownField).toHaveLength(0);
  });

  it('parses require_user_confirmation in actions', () => {
    const diagnostics = runLint(`
topic main:
  label: "Main"
  actions:
    do_thing:
      description: "Does thing"
      require_user_confirmation: True
      target: "flow://api"
  reasoning:
    instructions: ->
      |Do it
`);

    const unknownField = diagnostics.filter(d => d.code === 'unknown-field');
    expect(unknownField).toHaveLength(0);
  });

  it('parses is_displayable on variable properties', () => {
    const diagnostics = runLint(`
variables:
  name: mutable string
    is_displayable: True
`);

    const unknownField = diagnostics.filter(d => d.code === 'unknown-field');
    expect(unknownField).toHaveLength(0);
  });

  it('allows valid source namespaces on variables', () => {
    const diagnostics = runSecurityLint(`
variables:
  session_id: string
    source: @MessagingSession.Id
  contact_id: string
    source: @MessagingEndUser.ContactId
  voice_call_id: string
    source: @VoiceCall.Id
`);

    const nsErrors = diagnostics.filter(
      d => d.code === 'constraint-allowed-namespaces'
    );
    expect(nsErrors).toHaveLength(0);
  });

  it('reports error for invalid source namespace on variables', () => {
    const diagnostics = runSecurityLint(`
variables:
  session_id: string
    source: @session.sessionID
`);

    const nsErrors = diagnostics.filter(
      d => d.code === 'constraint-allowed-namespaces'
    );
    expect(nsErrors).toHaveLength(1);
    expect(nsErrors[0].message).toContain('@session');
    expect(nsErrors[0].message).toContain('@MessagingSession');
    expect(nsErrors[0].message).toContain('@MessagingEndUser');
    expect(nsErrors[0].message).toContain('@VoiceCall');
  });

  // agent_type accepts every valid backend agent type: the three-value
  // allowlist is gone, but unknown values are still rejected with a dedicated
  // `agent-type-not-allowed` error (not a schema constraint).
  //
  // ALLOWED_AGENT_TYPES lists every backend-supported agent type (deprecated
  // ones omitted), plus the `AgentforceServiceAgent` UI alias. Each must lint
  // without an `agent-type-not-allowed` error.
  it.each(ALLOWED_AGENT_TYPES)(
    'accepts agent_type %s without an agent-type-not-allowed error',
    agentType => {
      const diagnostics = runSecurityLint(`
config:
  developer_name: "MyAgent"
  agent_type: "${agentType}"
`);

      const errors = diagnostics.filter(
        d => d.code === 'agent-type-not-allowed'
      );
      expect(errors).toHaveLength(0);
    }
  );

  it('rejects an unknown agent_type with agent-type-not-allowed', () => {
    const diagnostics = runSecurityLint(`
config:
  developer_name: "MyAgent"
  agent_type: "SomeBrandNewAgentType"
`);

    const errors = diagnostics.filter(d => d.code === 'agent-type-not-allowed');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('SomeBrandNewAgentType');
  });

  // Non-public agent types (stripped from agent-dsl's public JSON schema) must
  // never leak into ALLOWED_AGENT_TYPES: the editor would accept them while the
  // compiler's public Zod enum rejects them, causing a schema-validation
  // failure at compile time. Guards against a split-brain allowlist.
  it('excludes NON_PUBLIC_AGENT_TYPES from ALLOWED_AGENT_TYPES', () => {
    const leaked = NON_PUBLIC_AGENT_TYPES.filter(t =>
      (ALLOWED_AGENT_TYPES as readonly string[]).includes(t)
    );
    expect(leaked).toEqual([]);
  });

  it.each(NON_PUBLIC_AGENT_TYPES)(
    'rejects non-public agent_type %s with agent-type-not-allowed',
    agentType => {
      const diagnostics = runSecurityLint(`
config:
  developer_name: "MyAgent"
  agent_type: "${agentType}"
`);

      const errors = diagnostics.filter(
        d => d.code === 'agent-type-not-allowed'
      );
      expect(errors).toHaveLength(1);
    }
  );
});

// ============================================================================
// Hyperclassifier constraint validation
// ============================================================================

describe('hyperclassifier constraints', () => {
  const hyperclassifierSource = (reasoningActions: string, extras = '') => `
start_agent router:
  description: "Routes requests"

  model_config:
    model: "model://sfdc_ai__DefaultEinsteinHyperClassifier"

  actions:
    search_kb:
      description: "Search knowledge base"
      inputs:
        query: string
      outputs:
        result: string
      target: "flow://Search_KB"

  ${extras}

  reasoning:
    instructions: ->
      | Route the user to the best topic.
    actions:
${reasoningActions}

topic support:
  description: "Detailed support"
  reasoning:
    instructions: ->
      | Provide support.

topic self_service:
  description: "Self-service options"
  reasoning:
    instructions: ->
      | Guide through self-service.
`;

  it('reports error for non-transition reasoning actions', () => {
    const diagnostics = runSecurityLint(
      hyperclassifierSource(`
      do_search: @actions.search_kb
        with query=...
      go_support: @utils.transition to @topic.support
        description: "Route to support"`)
    );

    const errors = diagnostics.filter(
      d => d.code === 'hyperclassifier-non-transition'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain(
      'Only @utils.transition reasoning actions are allowed when using model:'
    );
  });

  it('reports error for each non-transition action', () => {
    const diagnostics = runSecurityLint(
      hyperclassifierSource(`
      do_search: @actions.search_kb
        with query=...
      escalate_human: @utils.escalate
        description: "Escalate"
      go_support: @utils.transition to @topic.support
        description: "Route to support"`)
    );

    const errors = diagnostics.filter(
      d => d.code === 'hyperclassifier-non-transition'
    );
    expect(errors).toHaveLength(2);
  });

  it('does not report when only transitions are used', () => {
    const diagnostics = runSecurityLint(
      hyperclassifierSource(`
      go_support: @utils.transition to @topic.support
        description: "Route to support"
      go_self_service: @utils.transition to @topic.self_service
        description: "Route to self-service"`)
    );

    const errors = diagnostics.filter(
      d => d.code === 'hyperclassifier-non-transition'
    );
    expect(errors).toHaveLength(0);
  });

  it('reports error for before_reasoning directives', () => {
    const diagnostics = runSecurityLint(
      hyperclassifierSource(
        `
      go_support: @utils.transition to @topic.support
        description: "Route to support"`,
        `before_reasoning:
    transition to @topic.support`
      )
    );

    const errors = diagnostics.filter(
      d => d.code === 'hyperclassifier-before-reasoning'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain(
      "before_reasoning is not allowed when using model: model://sfdc_ai__DefaultEinsteinHyperClassifier. Use 'reasoning.instructions' to specify inline actions."
    );
  });

  it('reports error for after_reasoning directives', () => {
    const diagnostics = runSecurityLint(
      hyperclassifierSource(
        `
      go_support: @utils.transition to @topic.support
        description: "Route to support"`,
        `after_reasoning:
    set @variables.counter = 1`
      )
    );

    const errors = diagnostics.filter(
      d => d.code === 'hyperclassifier-after-reasoning'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain(
      'after_reasoning is not allowed when using model: model://sfdc_ai__DefaultEinsteinHyperClassifier. Use post-action logic attached to reasoning.actions instead.'
    );
  });

  it('does not flag non-hyperclassifier topics', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Regular topic"

  before_reasoning:
    set @variables.counter = 1

  reasoning:
    instructions: ->
      | Help the user.
    actions:
      do_search: @actions.search_kb
        with query=...

  after_reasoning:
    set @variables.counter = @variables.counter + 1

  actions:
    search_kb:
      description: "Search"
      inputs:
        query: string
      outputs:
        result: string
      target: "flow://Search_KB"
`);

    const hcErrors = diagnostics.filter(
      d =>
        d.code === 'hyperclassifier-non-transition' ||
        d.code === 'hyperclassifier-before-reasoning' ||
        d.code === 'hyperclassifier-after-reasoning'
    );
    expect(hcErrors).toHaveLength(0);
  });

  it('works on topic-level hyperclassifier too', () => {
    const diagnostics = runSecurityLint(`
topic router:
  description: "Router topic"

  model_config:
    model: "model://sfdc_ai__DefaultEinsteinHyperClassifier"

  reasoning:
    instructions: ->
      | Route.
    actions:
      do_search: @actions.search_kb
        with query=...
      go_main: @utils.transition to @topic.main
        description: "Go to main"

  actions:
    search_kb:
      description: "Search"
      inputs:
        query: string
      outputs:
        result: string
      target: "flow://Search_KB"

topic main:
  description: "Main topic"
  reasoning:
    instructions: ->
      | Help.
`);

    const errors = diagnostics.filter(
      d => d.code === 'hyperclassifier-non-transition'
    );
    expect(errors).toHaveLength(1);
  });
});

// ============================================================================
// System message variable validation
// ============================================================================

describe('system message variable validation', () => {
  it('flags mutable variable in welcome message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: |
      Hello {!@variables.user_name}!
    error: "Error"

variables:
  user_name: mutable string
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'user_name'");
    expect(errors[0].message).toContain('mutable');
    expect(errors[0].message).toContain('linked');
    expect(errors[0].data?.target).toEqual({
      type: 'variable',
      name: 'user_name',
    });
  });

  it('allows linked variable in welcome message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: |
      Hello {!@variables.user_name}!
    error: "Error"

variables:
  user_name: linked string
    source: @MessagingEndUser.ContactId
    description: "User name"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it('flags mutable but not linked in mixed message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: |
      Hello {!@variables.first_name}, visits: {!@variables.visit_count}
    error: "Error"

variables:
  first_name: linked string
    source: @MessagingEndUser.ContactId
    description: "First name"
  visit_count: mutable number
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'visit_count'");
  });

  it('flags mutable variables in a welcome block condition and text', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @variables.is_member:
        | Welcome back {!@variables.first_name}!
      else:
        | Visits: {!@variables.visit_count}
    error: "Error"

variables:
  is_member: mutable boolean
  first_name: linked string
    source: @MessagingEndUser.ContactId
    description: "First name"
  visit_count: mutable number
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors.map(e => e.message)).toEqual([
      expect.stringContaining("'is_member'"),
      expect.stringContaining("'visit_count'"),
    ]);
  });

  it('allows linked variables in a welcome block', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @variables.first_name != "":
        | Hello {!@variables.first_name}!
    error: "Error"

variables:
  first_name: linked string
    source: @MessagingEndUser.ContactId
    description: "First name"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it.each([
    ['@outputs.answer', '@outputs.answer'],
    ['@system_variables.user_input == "hi"', '@system_variables.user_input'],
    ['@outputs["answer"]', '@outputs["answer"]'],
    [
      '@system_variables["user_input"] == "hi"',
      '@system_variables["user_input"]',
    ],
  ])(
    'flags %s in a welcome block condition, which is not known when the welcome renders',
    (condition, reference) => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if ${condition}:
        | Hello
    error: "Error"
`);

      const errors = diagnostics.filter(
        d => d.code === 'unsupported-welcome-condition'
      );
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain(`'${reference}'`);
      expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    }
  );

  it('allows welcome block conditions on variables and session-start system variables', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @variables.first_name != "":
        | Hello {!@variables.first_name}!
      else if @system_variables.current_modality == "voice":
        | Thanks for calling.
      else if @system_variables["current_connection"] == "ecv2":
        | Hi!
      else:
        | Hello!
    error: "Error"

variables:
  first_name: linked string
    source: @MessagingEndUser.ContactId
    description: "First name"
`);

    expect(
      diagnostics.filter(d => d.code === 'unsupported-welcome-condition')
    ).toHaveLength(0);
  });

  it.each([
    ['transition to @subagent.main'],
    ['set @variables.first_name = "x"'],
  ])('flags %s in a welcome block', statement => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      | Hello
      if @variables.first_name != "":
        ${statement}
    error: "Error"

variables:
  first_name: linked string
    source: @MessagingEndUser.ContactId
    description: "First name"
`);

    const errors = diagnostics.filter(
      d => d.code === 'unsupported-welcome-statement'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('does not flag text and if/else in a welcome block', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      | Hello
      if @system_variables.current_modality == "voice":
        | Thanks for calling.
      else:
        | Hi!
    error: "Error"
`);

    expect(
      diagnostics.filter(d => d.code === 'unsupported-welcome-statement')
    ).toHaveLength(0);
  });

  describe('jinja tags in a welcome block', () => {
    const VARIABLES = `
variables:
  tier: mutable string = "gold"
  linked_v: linked string
    source: @MessagingEndUser.ContactId
    description: "Linked"
`;

    const jinjaTagErrors = (diagnostics: Diagnostic[]) =>
      diagnostics.filter(d => d.code === 'unsupported-welcome-jinja-tag');

    it.each([
      ['{% if %}', '{% if system.current_connection == "ecv2" %}A{% endif %}'],
      ['{%- if %}', '{%- if true -%}A{%- endif -%}'],
      ['{% for %}', '{% for item in items %}{{item}}{% endfor %}'],
    ])('flags a %s tag in an if branch', (_label, text) => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @system_variables.current_modality == "voice":
        | Hi ${text}
    error: "Error"
`);

      const errors = jinjaTagErrors(diagnostics);
      expect(errors).toHaveLength(1);
      expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
      expect(errors[0].message).toBe(UNSUPPORTED_WELCOME_JINJA_TAG_MESSAGE);
    });

    it('flags a jinja tag in an else branch', () => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @system_variables.current_modality == "voice":
        | Thanks for calling.
      else:
        | {% if true %}Hi{% endif %}
    error: "Error"
`);

      expect(jinjaTagErrors(diagnostics)).toHaveLength(1);
    });

    it('flags a jinja tag outside the if', () => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      | {% if true %}Hi{% endif %}
      if @system_variables.current_modality == "voice":
        | Thanks for calling.
    error: "Error"
`);

      expect(jinjaTagErrors(diagnostics)).toHaveLength(1);
    });

    it('flags a line once when {!...} splits its text', () => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @variables.linked_v != "":
        | {% if x == {!@variables.linked_v} %}A{% endif %}
    error: "Error"
${VARIABLES}`);

      expect(jinjaTagErrors(diagnostics)).toHaveLength(1);
    });

    it.each([
      [
        'a string welcome',
        `welcome: "Hi {% if system.current_connection == 'ecv2' %}A{% endif %}"`,
      ],
      [
        'a | welcome',
        `welcome: |
      Hi {% if system.current_connection == "ecv2" %}A{% endif %}`,
      ],
      [
        'a -> welcome with only text',
        `welcome: ->
      | Hi {% if system.current_connection == "ecv2" %}A{% endif %}`,
      ],
    ])('allows jinja tags in %s', (_label, welcome) => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    ${welcome}
    error: "Error"
`);

      expect(jinjaTagErrors(diagnostics)).toHaveLength(0);
    });

    it('allows {{ }} output in an if branch', () => {
      const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: ->
      if @variables.linked_v != "":
        | Hi {{state.tier}}
    error: "Error"
${VARIABLES}`);

      expect(jinjaTagErrors(diagnostics)).toHaveLength(0);
    });
  });

  it('flags mutable variable in error message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: "Welcome"
    error: |
      Error for {!@variables.session_ref}

variables:
  session_ref: mutable string
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'session_ref'");
    expect(errors[0].message).toContain('error');
  });

  it('does not flag plain string messages', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: "Hello!"
    error: "Oops!"

variables:
  counter: mutable number
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it('does not flag when no system block', () => {
    const diagnostics = runSecurityLint(`
variables:
  counter: mutable number
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it('allows External-visibility mutable variable in welcome message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: |
      Hello {!@variables.user_name}!
    error: "Error"

variables:
  user_name: mutable string
    visibility: "External"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it('allows lower-case external visibility in welcome message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: |
      Hello {!@variables.user_name}!
    error: "Error"

variables:
  user_name: mutable string
    visibility: "external"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it('flags Internal-visibility mutable variable in welcome message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: |
      Hello {!@variables.user_name}!
    error: "Error"

variables:
  user_name: mutable string
    visibility: "Internal"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'user_name'");
  });

  it('allows External-visibility mutable variable in error message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: "Welcome"
    error: |
      Failed for {!@variables.user_name}
variables:
  user_name: mutable string
    visibility: "External"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(0);
  });

  it('flags Internal-visibility mutable variable in error message', () => {
    const diagnostics = runSecurityLint(`
system:
  messages:
    welcome: "Welcome"
    error: |
      Failed for {!@variables.user_name}
variables:
  user_name: mutable string
    visibility: "Internal"
`);

    const errors = diagnostics.filter(
      d => d.code === 'system-message-mutable-variable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("'user_name'");
    expect(errors[0].message).toContain('error');
  });
});

// ============================================================================
// Config agent name rules
// ============================================================================

describe('config agent name rules', () => {
  it('reports error when neither developer_name nor agent_name is set', () => {
    const diagnostics = runSecurityLint(`
config:
  description: "No name"
`);

    const errors = diagnostics.filter(
      d => d.code === 'config-missing-agent-name'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports error when developer_name is blank', () => {
    const diagnostics = runSecurityLint(`
config:
  developer_name: "  "
`);

    const errors = diagnostics.filter(
      d => d.code === 'config-missing-agent-name'
    );
    expect(errors).toHaveLength(1);
  });

  it('reports error when both developer_name and agent_name are set', () => {
    const diagnostics = runSecurityLint(`
config:
  developer_name: "MyAgent"
  agent_name: "MyAgent"
`);

    const errors = diagnostics.filter(
      d => d.code === 'config-duplicate-agent-name'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it.each(['developer_name', 'agent_name'])(
    'allows config with only %s',
    field => {
      const diagnostics = runSecurityLint(`
config:
  ${field}: "MyAgent"
`);

      const errors = diagnostics.filter(
        d =>
          d.code === 'config-missing-agent-name' ||
          d.code === 'config-duplicate-agent-name'
      );
      expect(errors).toHaveLength(0);
    }
  );
});

// ============================================================================
// Variable source validation rules
// ============================================================================

describe('variable source validation rules', () => {
  it('reports error when mutable variable has source property', () => {
    const diagnostics = runSecurityLint(`
variables:
  session_id: mutable string
    source: @MessagingSession.Id
    description: "Session ID"
`);

    const errors = diagnostics.filter(
      d => d.code === 'mutable-variable-cannot-have-source'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'session_id'");
    expect(errors[0].message).toContain('cannot have a source');
    expect(errors[0].data?.target).toEqual({
      type: 'variable',
      name: 'session_id',
    });
  });

  it('reports error when linked variable missing source property', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    description: "User identifier"
`);

    const errors = diagnostics.filter(
      d => d.code === 'linked-variable-missing-source'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'user_id'");
    expect(errors[0].message).toContain('must have a source');
    expect(errors[0].data?.target).toEqual({
      type: 'variable',
      name: 'user_id',
    });
  });

  it('allows linked variable with valid source', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User contact ID"
`);

    const sourceErrors = diagnostics.filter(
      d =>
        d.code === 'mutable-variable-cannot-have-source' ||
        d.code === 'linked-variable-missing-source'
    );
    expect(sourceErrors).toHaveLength(0);
  });

  it('allows mutable variable without source', () => {
    const diagnostics = runSecurityLint(`
variables:
  counter: mutable number
    description: "Request counter"
`);

    const sourceErrors = diagnostics.filter(
      d =>
        d.code === 'mutable-variable-cannot-have-source' ||
        d.code === 'linked-variable-missing-source'
    );
    expect(sourceErrors).toHaveLength(0);
  });

  it('reports multiple errors for multiple invalid variables', () => {
    const diagnostics = runSecurityLint(`
variables:
  session_id: mutable string
    source: @MessagingSession.Id
    description: "Session"
  user_id: linked string
    description: "User"
  order_count: mutable number
    source: @MessagingEndUser.ContactId
    description: "Count"
`);

    const mutableErrors = diagnostics.filter(
      d => d.code === 'mutable-variable-cannot-have-source'
    );
    const linkedErrors = diagnostics.filter(
      d => d.code === 'linked-variable-missing-source'
    );

    expect(mutableErrors).toHaveLength(2); // session_id and order_count
    expect(linkedErrors).toHaveLength(1); // user_id
  });

  it('combines with existing linked variable validations', () => {
    const diagnostics = runSecurityLint(`
variables:
  items: linked list[string]
    description: "Should fail: linked cannot be list and missing source"
`);

    const cannotBeList = diagnostics.filter(
      d => d.code === 'linked-variable-cannot-be-list'
    );
    const missingSource = diagnostics.filter(
      d => d.code === 'linked-variable-missing-source'
    );

    expect(cannotBeList).toHaveLength(1);
    expect(missingSource).toHaveLength(1);
  });

  it('allows variable without modifier (defaults allowed)', () => {
    const diagnostics = runSecurityLint(`
variables:
  temp_value: string
    description: "Temporary value"
`);

    const sourceErrors = diagnostics.filter(
      d =>
        d.code === 'mutable-variable-cannot-have-source' ||
        d.code === 'linked-variable-missing-source'
    );
    expect(sourceErrors).toHaveLength(0);
  });
});

// ============================================================================
// Variable name and linked variable type rules
// ============================================================================

describe('variable name validation rules', () => {
  function nameErrors(name: string): Diagnostic[] {
    const diagnostics = runSecurityLint(`
variables:
  ${name}: mutable string
    description: "Test variable"
`);
    return diagnostics.filter(d => d.code === 'invalid-variable-name');
  }

  it('reports error when name starts with an underscore', () => {
    const errors = nameErrors('_session');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('cannot start with an underscore');
    expect(errors[0].data?.target).toEqual({
      type: 'variable',
      name: '_session',
    });
  });

  it('reports error when name ends with an underscore', () => {
    const errors = nameErrors('session_');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('cannot end with an underscore');
  });

  it('reports error when name contains consecutive underscores', () => {
    const errors = nameErrors('order__count');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('consecutive underscores');
  });

  it('allows a __c suffix', () => {
    expect(nameErrors('Account__c')).toHaveLength(0);
  });

  it('reports consecutive underscores before a __c suffix', () => {
    const errors = nameErrors('Account__Number__c');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('consecutive underscores');
  });

  it('allows a name with single underscores', () => {
    expect(nameErrors('order_count')).toHaveLength(0);
  });
});

describe('linked variable type rules', () => {
  it('reports error when linked variable is an object', () => {
    const diagnostics = runSecurityLint(`
variables:
  payload: linked object
    source: @MessagingSession.Id
    description: "Session payload"
`);

    const errors = diagnostics.filter(
      d => d.code === 'linked-variable-cannot-be-object'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'payload'");
    expect(errors[0].data?.target).toEqual({
      type: 'variable',
      name: 'payload',
    });
  });

  it('reports error when linked variable has a default value', () => {
    const diagnostics = runSecurityLint(`
variables:
  session_id: linked string = "abc"
    source: @MessagingSession.Id
    description: "Session ID"
`);

    const errors = diagnostics.filter(
      d => d.code === 'linked-variable-cannot-have-default'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'session_id'");
  });

  it('allows a default value on a mutable variable', () => {
    const diagnostics = runSecurityLint(`
variables:
  greeting: mutable string = "Hello"
    description: "Greeting"
`);

    const errors = diagnostics.filter(
      d => d.code === 'linked-variable-cannot-have-default'
    );
    expect(errors).toHaveLength(0);
  });
});

// ============================================================================
// Connection validation rules (connectionValidationRule)
// ============================================================================

describe('connection validation rules', () => {
  it('flags slack with outbound_route_name', () => {
    const diagnostics = runSecurityLint(`
connection slack:
    outbound_route_name: "Slack_Queue"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('outbound_route_name');
  });

  it('flags slack with outbound_route_type', () => {
    const diagnostics = runSecurityLint(`
connection slack:
    outbound_route_type: "OmniChannelFlow"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('outbound_route_type');
  });

  it('flags slack with escalation_message', () => {
    const diagnostics = runSecurityLint(`
connection slack:
    escalation_message: "Escalating to slack"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('escalation_message');
  });

  it('allows slack with only adaptive_response_allowed', () => {
    const diagnostics = runSecurityLint(`
connection slack:
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(0);
  });

  it('allows slack with additional_system_instructions', () => {
    const diagnostics = runSecurityLint(`
connection slack:
    adaptive_response_allowed: True
    additional_system_instructions: |
        Prefer concise replies.
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(0);
  });

  it('flags slack with a disallowed field even when additional_system_instructions is present', () => {
    const diagnostics = runSecurityLint(`
connection slack:
    additional_system_instructions: |
        Prefer concise replies.
    escalation_message: "Escalating to slack"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('escalation_message');
  });

  it('flags service_email with escalation_message', () => {
    const diagnostics = runSecurityLint(`
connection service_email:
    escalation_message: "Escalating"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-disallowed-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('escalation_message');
  });

  it('flags service_email with mismatched routing fields', () => {
    const diagnostics = runSecurityLint(`
connection service_email:
    outbound_route_name: "Route_Email"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-missing-paired-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('outbound_route_type');
  });

  it('allows service_email with paired routing fields', () => {
    const diagnostics = runSecurityLint(`
connection service_email:
    outbound_route_name: "Route_Email"
    outbound_route_type: "OmniChannelFlow"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'connection-disallowed-field' ||
        d.code === 'connection-missing-paired-field'
    );
    expect(errors).toHaveLength(0);
  });

  it('flags messaging with mismatched routing fields', () => {
    const diagnostics = runSecurityLint(`
connection messaging:
    outbound_route_type: "OmniChannelFlow"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d => d.code === 'connection-missing-paired-field'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('outbound_route_name');
  });

  it('allows messaging with paired routing fields', () => {
    const diagnostics = runSecurityLint(`
connection messaging:
    outbound_route_name: "Route_Msg"
    outbound_route_type: "OmniChannelFlow"
    adaptive_response_allowed: True
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'connection-disallowed-field' ||
        d.code === 'connection-missing-paired-field'
    );
    expect(errors).toHaveLength(0);
  });

  it('allows unknown connection type without validation errors', () => {
    const diagnostics = runSecurityLint(`
connection telephony:
    adaptive_response_allowed: True
    escalation_message: "Escalating"
`);

    const errors = diagnostics.filter(
      d =>
        d.code === 'connection-disallowed-field' ||
        d.code === 'connection-missing-paired-field'
    );
    expect(errors).toHaveLength(0);
  });

  it('warns when messaging connection has inputs field', () => {
    const diagnostics = runSecurityLint(`
connection messaging:
    outbound_route_type: OmniChannelFlow
    outbound_route_name: "flow://Route"
    inputs:
        test: string
`);

    const warnings = diagnostics.filter(
      d => d.code === 'connection-field-not-used'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("Connection 'messaging'");
    expect(warnings[0].message).toContain('inputs');
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  it('warns when whatsapp_business connection has inputs field', () => {
    const diagnostics = runSecurityLint(`
connection whatsapp_business:
    inputs:
        test: string
`);

    const warnings = diagnostics.filter(
      d => d.code === 'connection-field-not-used'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("Connection 'whatsapp_business'");
    expect(warnings[0].message).toContain('inputs');
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  it('warns when customer_web_client connection has inputs field', () => {
    const diagnostics = runSecurityLint(`
connection customer_web_client:
    inputs:
        test: string
`);

    const warnings = diagnostics.filter(
      d => d.code === 'connection-field-not-used'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("Connection 'customer_web_client'");
    expect(warnings[0].message).toContain('inputs');
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  // -------------------------------------------------------------------------
  // empty keyword for connections
  // Python: TestEmptyKeyword
  // -------------------------------------------------------------------------

  // Python: test_surfaces.test_messaging_with_empty_produces_error
  it('produces diagnostics when messaging uses empty keyword', () => {
    const diagnostics = runSecurityLint(`
connection messaging:
    empty
`);
    const errors = diagnostics.filter(
      d => d.code === 'connection-missing-required-fields'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('messaging');
  });

  // Python: test_surfaces.test_service_email_with_empty_produces_error
  it('produces diagnostics when service_email uses empty keyword', () => {
    const diagnostics = runSecurityLint(`
connection service_email:
    empty
`);
    const errors = diagnostics.filter(
      d => d.code === 'connection-missing-required-fields'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('service_email');
  });

  // Python: test_surfaces.test_custom_connection_with_empty_produces_error
  it('produces diagnostics when custom connection uses empty keyword', () => {
    const diagnostics = runSecurityLint(`
connection custom_channel:
    empty
`);
    const errors = diagnostics.filter(
      d => d.code === 'connection-missing-required-fields'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('custom_channel');
  });

  // Python: test_surfaces.test_slack_empty_with_routing_fields_produces_error
  it('produces diagnostics when empty is followed by all routing fields', () => {
    const diagnostics = runLint(`
connection slack:
    empty
    escalation_message: "This should error"
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "Should_Error"
    adaptive_response_allowed: True
`);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  // Python: test_surfaces.test_slack_empty_with_only_escalation_message_produces_error
  it('produces diagnostics when empty is followed by escalation_message', () => {
    const diagnostics = runLint(`
connection slack:
    empty
    escalation_message: "Should error"
`);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  // Python: test_surfaces.test_slack_empty_with_only_outbound_route_type_produces_error
  it('produces diagnostics when empty is followed by outbound_route_type', () => {
    const diagnostics = runLint(`
connection slack:
    empty
    outbound_route_type: "OmniChannelFlow"
`);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  // Python: test_surfaces.test_slack_empty_with_only_outbound_route_name_produces_error
  it('produces diagnostics when empty is followed by outbound_route_name', () => {
    const diagnostics = runLint(`
connection slack:
    empty
    outbound_route_name: "Queue"
`);
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});

// ============================================================================
// Connected agent bound input validation
// ============================================================================

describe('connected agent bound inputs', () => {
  it('allows input with simple @variables.X reference to linked var', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User ID"

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    customer_id: string = @variables.user_id
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-not-linked' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('reports error for computed expression as default value', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User ID"

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    customer_id: string = @variables.user_id + 1
`);

    const errors = diagnostics.filter(
      d => d.code === 'bound-input-not-variable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('simple variable reference');
  });

  it('allows input with simple @variables.X reference to mutable var', () => {
    const diagnostics = runSecurityLint(`
variables:
  counter: mutable number

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    count: number = @variables.counter
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-not-linked' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('allows literal defaults (string, number, boolean) as bound inputs', () => {
    const diagnostics = runSecurityLint(`
connected_subagent Northern_Trail_Outfitters_Service_Agent:
  label: "Northern Trail Outfitters Service Agent"
  target: "agent://X00Daj00000qrhQg_Northern_Trail_Outfitters_Service_Agent"
  description: "Customer support agent"
  inputs:
    EndUserId: string = "test"
    RoutableId: string = "test"
    Retries: number = 3
    Enabled: boolean = True
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-required' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('allows a mix of literal and variable defaults as bound inputs', () => {
    const diagnostics = runSecurityLint(`
variables:
  ContactId: linked string
    source: @MessagingEndUser.ContactId
    description: "Contact ID"

connected_subagent Northern_Trail_Outfitters_Service_Agent:
  label: "Northern Trail Outfitters Service Agent"
  target: "agent://X00Daj00000qrhQg_Northern_Trail_Outfitters_Service_Agent"
  description: "Customer support agent"
  inputs:
    EndUserId: string = "test"
    RoutableId: string = "test"
    ContactId: string = @variables.ContactId
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-required' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('allows connected_subagent with both linked and mutable variable inputs', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User contact ID"
  session_count: mutable number
    description: "Number of sessions"
  user_name: mutable string = "Guest"
    description: "User display name"

connected_subagent support_agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles customer support requests"
  inputs:
    contact_id: string = @variables.user_id
    session_num: number = @variables.session_count
    display_name: string = @variables.user_name
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-not-linked' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('reports error when default references an unmodified variable', () => {
    const diagnostics = runSecurityLint(`
variables:
  plain_var: string

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    value: string = @variables.plain_var
`);

    const errors = diagnostics.filter(
      d => d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'plain_var'");
    expect(errors[0].message).toContain('unmodified');
  });

  it('reports error for input without a default value', () => {
    const diagnostics = runSecurityLint(`
connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    customer_id: string
`);

    const errors = diagnostics.filter(d => d.code === 'bound-input-required');
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain("'customer_id'");
    expect(errors[0].message).toContain('must be bound to a variable');
  });

  it('reports errors for multiple unbound inputs', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User ID"

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    customer_id: string = @variables.user_id
    unbound_param: string
    another_unbound: number
`);

    const errors = diagnostics.filter(d => d.code === 'bound-input-required');
    expect(errors).toHaveLength(2);
    expect(errors[0].message).toContain("'unbound_param'");
    expect(errors[1].message).toContain("'another_unbound'");
  });

  it('reports different error types for mixed input issues', () => {
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User ID"
  plain_var: string

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    good_input: string = @variables.user_id
    unbound_input: string
    computed_input: string = @variables.user_id + "_suffix"
    unmodified_var_input: string = @variables.plain_var
`);

    const unboundErrors = diagnostics.filter(
      d => d.code === 'bound-input-required'
    );
    expect(unboundErrors).toHaveLength(1);
    expect(unboundErrors[0].message).toContain("'unbound_input'");

    const notVarErrors = diagnostics.filter(
      d => d.code === 'bound-input-not-variable'
    );
    expect(notVarErrors).toHaveLength(1);
    expect(notVarErrors[0].message).toContain('simple variable reference');

    const notLinkedOrMutableErrors = diagnostics.filter(
      d => d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(notLinkedOrMutableErrors).toHaveLength(1);
    expect(notLinkedOrMutableErrors[0].message).toContain("'plain_var'");
  });

  it('reports error for computed expression but allows mutable variable', () => {
    const diagnostics = runSecurityLint(`
variables:
  counter: mutable number
  session_id: linked string
    source: @MessagingSession.Id
    description: "Session"

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    count: number = @variables.counter
    ref: string = @variables.session_id + "_suffix"
`);

    // counter is mutable, so it should be allowed (no error)
    const notLinkedOrMutable = diagnostics.filter(
      d => d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(notLinkedOrMutable).toHaveLength(0);

    // The computed expression should still error
    const notVar = diagnostics.filter(
      d => d.code === 'bound-input-not-variable'
    );
    expect(notVar).toHaveLength(1);
  });

  it('does not flag connected agents without inputs block', () => {
    const diagnostics = runSecurityLint(`
connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-not-linked' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('allows a list-typed input bound to a single list-typed variable', () => {
    const diagnostics = runSecurityLint(`
variables:
  account_ids: linked list[string]
    source: @MessagingEndUser.ContactId
    description: "Account IDs"

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    account_ids: list[string] = @variables.account_ids
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-required' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('allows a list literal of literal values as a bound input', () => {
    const diagnostics = runSecurityLint(`
connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    account_ids: list[string] = ["123", "456"]
`);

    const boundErrors = diagnostics.filter(
      d =>
        d.code === 'bound-input-not-variable' ||
        d.code === 'bound-input-required' ||
        d.code === 'bound-input-not-linked-or-mutable'
    );
    expect(boundErrors).toHaveLength(0);
  });

  it('reports error for a list literal of variable references (unsupported)', () => {
    const diagnostics = runSecurityLint(`
variables:
  primary_id: linked string
    source: @MessagingEndUser.ContactId
    description: "Primary ID"
  secondary_id: mutable string

connected_subagent order_lookup:
  label: "Order Lookup"
  description: "Looks up orders"
  inputs:
    account_ids: list[string] = [@variables.primary_id, @variables.secondary_id]
`);

    // A list literal may only contain literal values. Binding variables inside
    // a list is not supported — a single list-typed variable reference should
    // be used instead. One diagnostic is reported per non-literal element.
    const errors = diagnostics.filter(
      d => d.code === 'bound-input-not-variable'
    );
    expect(errors).toHaveLength(2);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain('list bound input may only contain');
  });
});

// ============================================================================
// Reasoning action references vs topic actions
// ============================================================================

describe('reasoning action references against topic.actions', () => {
  it('reports undefined reference when reasoning.actions references non-existent action', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Lookup"
  reasoning:
    instructions: ->
      | Do it
    actions:
      do_search: @actions.nonexistent_action
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(1);
  });

  it('reports undefined reference when reasoning action key matches @actions.X but no topic action exists', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  reasoning:
    instructions: ->
      | Do it
    actions:
      CloseCase: @actions.CloseCase
          with caseRecord=...
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(1);
  });

  it('reports undefined reference for all self-referencing reasoning actions across topics', () => {
    const diagnostics = runSecurityLint(`
config:
    developer_name: "test_reasoning_malform"
    description: "Test"

topic ServiceCustomerVerification:
    description: "Test"
    reasoning:
        instructions: ->
            | test
        actions:
            CloseCase: @actions.CloseCase
                with caseRecord=...
            CdpGetConnectorMetadata: @actions.CdpGetConnectorMetadata
                with connectorType=...

topic test:
    description: "Test"
    reasoning:
        instructions: ->
            | test
        actions:
            CloseCase2: @actions.CloseCase2
                with caseRecord=...
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(3);
  });

  it('allows reasoning.actions references to defined topic actions', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Lookup"
  reasoning:
    instructions: ->
      | Do it
    actions:
      do_lookup: @actions.lookup
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('allows self-named reasoning action when topic action with same name exists', () => {
    const diagnostics = runSecurityLint(`
topic main:
  description: "Main"
  actions:
    CloseCase:
      description: "Close a case"
      target: "flow://CloseCase"
  reasoning:
    instructions: ->
      | Do it
    actions:
      CloseCase: @actions.CloseCase
          with caseRecord=...
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('allows self-named reasoning action when subagent action with same name exists', () => {
    // Regression for v99.agent: @actions.X inside subagent.reasoning.actions
    // must resolve against subagent.actions. The bug was that scopedNamespaces
    // held a single scope per namespace, so `actions` was overwritten to
    // `topic` (last block type processed), making the scope filter in
    // resolveInAncestors skip the enclosing subagent.
    const diagnostics = runSecurityLint(`
subagent GeneralFAQ:
  description: "General FAQ"
  actions:
    AnswerQuestionsWithKnowledge:
      description: "Answer questions via knowledge search"
      target: "standardInvocableAction://streamKnowledgeSearch"
  reasoning:
    instructions: ->
      | Use {!@actions.AnswerQuestionsWithKnowledge} to respond.
    actions:
      AnswerQuestionsWithKnowledge: @actions.AnswerQuestionsWithKnowledge
        with query=...
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('allows subagent and topic blocks to each define their own actions independently', () => {
    // Peer root scopes (`subagent` and `topic`) can both host `actions`,
    // so references from inside either block must resolve against that
    // block's own definitions — not get overwritten by whichever schema
    // key was processed last.
    const diagnostics = runSecurityLint(`
subagent sub_main:
  description: "Sub"
  actions:
    sub_action:
      description: "Sub action"
      target: "flow://sub"
  reasoning:
    instructions: ->
      | Do it
    actions:
      do_sub: @actions.sub_action

topic topic_main:
  description: "Topic"
  actions:
    topic_action:
      description: "Topic action"
      target: "flow://topic"
  reasoning:
    instructions: ->
      | Do it
    actions:
      do_topic: @actions.topic_action
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('reports undefined reference for subagent reasoning.actions too', () => {
    const diagnostics = runSecurityLint(`
subagent main:
  description: "Main"
  actions:
    lookup:
      description: "Lookup"
      target: "flow://Lookup"
  reasoning:
    instructions: ->
      | Do it
    actions:
      do_search: @actions.nonexistent_action
`);

    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('not defined in actions')
    );
    expect(refErrors).toHaveLength(1);
  });

  it('resolves @outputs inside nested `run @actions.X` to the run target (regression: v17.agent)', () => {
    // Regression for the v17.agent Preboarding Knowledge Agent script:
    // inside a reasoning.actions binding body, a nested
    // `run @actions.Prehire_Agent_Confidence_Check` sets
    // `@variables.confidence_check_result = @outputs.evaluationResult`.
    // `evaluationResult` is an output of Prehire_Agent_Confidence_Check,
    // not of the enclosing Prehire_Knowledge_Retrieval_action (which has
    // only `promptResponse`). Before the fix, the colinear resolver walked
    // past the RunStatement to the outer binding and reported
    // `evaluationResult` as undefined in @outputs.
    const diagnostics = runSecurityLint(`
variables:
  knowledge_response: mutable string = ""
  confidence_check_result: mutable string = ""
  current_user_query: mutable string = ""
  endUserContactId: mutable string
  emailCaseId: mutable string

topic Prehire_Information_Assistance:
  description: "Answer prehire questions from knowledge."
  reasoning:
    instructions: ->
      | Do the knowledge retrieval and then confidence check.
    actions:
      Prehire_Knowledge_Retrieval_action: @actions.Prehire_Knowledge_Retrieval_action
        with "Input:contactId" = @variables.endUserContactId
        with "Input:searchQuery" = @variables.current_user_query
        set @variables.knowledge_response = @outputs.promptResponse
        run @actions.Prehire_Agent_Confidence_Check
          with agentResponse = @variables.knowledge_response
          with userQuery = @variables.current_user_query
          with contactId = @variables.endUserContactId
          with emailCaseId = @variables.emailCaseId
          set @variables.confidence_check_result = @outputs.evaluationResult
  actions:
    Prehire_Knowledge_Retrieval_action:
      description: "Retrieve knowledge."
      inputs:
        "Input:contactId": string
          is_required: True
        "Input:searchQuery": string
          is_required: True
      outputs:
        promptResponse: string
      target: "generatePromptResponse://Prehire_Knowledge_Retrieval_action"
    Prehire_Agent_Confidence_Check:
      description: "Evaluate confidence."
      inputs:
        agentResponse: string
          is_required: True
        userQuery: string
          is_required: True
        contactId: string
        emailCaseId: string
      outputs:
        evaluationResult: string
      target: "apex://E2C_PrehireConfidenceEvaluator"
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.evaluationResult'
    );
    expect(outputsErrors).toHaveLength(0);

    // And the sibling `set @outputs.promptResponse` at the outer binding
    // level must still resolve correctly (against the outer action).
    const promptErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.promptResponse'
    );
    expect(promptErrors).toHaveLength(0);
  });

  it('resolves @outputs in `with` RHS of nested run against the OUTER binding (not run target)', () => {
    // Semantic quirk: `with` clauses in a nested `run @actions.Inner` pass
    // inputs TO the inner action, so their RHS can reference outputs
    // already produced by the outer binding's action. Only `set` clauses
    // (which capture the inner action's results) resolve against the
    // run target.
    //
    // This is the v17.agent Preboarding case with a deliberate crossover:
    //     set @variables.knowledge_response = @outputs.promptResponse   # outer
    //     run @actions.Prehire_Agent_Confidence_Check
    //         with emailCaseId = @outputs.promptResponse                # outer — allowed
    //         set @variables.confidence_check_result = @outputs.evaluationResult  # inner
    const diagnostics = runSecurityLint(`
variables:
  knowledge_response: mutable string = ""
  confidence_check_result: mutable string = ""
  current_user_query: mutable string = ""
  endUserContactId: mutable string
  emailCaseId: mutable string

topic Prehire_Information_Assistance:
  description: "Answer prehire questions from knowledge."
  reasoning:
    instructions: ->
      | Do the knowledge retrieval and then confidence check.
    actions:
      Prehire_Knowledge_Retrieval_action: @actions.Prehire_Knowledge_Retrieval_action
        with "Input:contactId" = @variables.endUserContactId
        with "Input:searchQuery" = @variables.current_user_query
        set @variables.knowledge_response = @outputs.promptResponse
        run @actions.Prehire_Agent_Confidence_Check
          with agentResponse = @variables.knowledge_response
          with userQuery = @variables.current_user_query
          with contactId = @variables.endUserContactId
          with emailCaseId = @outputs.promptResponse
          set @variables.confidence_check_result = @outputs.evaluationResult
  actions:
    Prehire_Knowledge_Retrieval_action:
      description: "Retrieve knowledge."
      inputs:
        "Input:contactId": string
          is_required: True
        "Input:searchQuery": string
          is_required: True
      outputs:
        promptResponse: string
      target: "generatePromptResponse://Prehire_Knowledge_Retrieval_action"
    Prehire_Agent_Confidence_Check:
      description: "Evaluate confidence."
      inputs:
        agentResponse: string
          is_required: True
        userQuery: string
          is_required: True
        contactId: string
        emailCaseId: string
      outputs:
        evaluationResult: string
      target: "apex://E2C_PrehireConfidenceEvaluator"
`);

    // `with emailCaseId = @outputs.promptResponse` must resolve against
    // the OUTER action — no error.
    const promptRefErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.promptResponse'
    );
    expect(promptRefErrors).toHaveLength(0);

    // And the `set ... = @outputs.evaluationResult` must still resolve
    // against the INNER run target — no error.
    const evalRefErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.evaluationResult'
    );
    expect(evalRefErrors).toHaveLength(0);
  });

  it('reports undefined @outputs in `with` RHS of nested run when member belongs only to run target', () => {
    // Negative twin: a `with` RHS referencing a member that only exists
    // on the RUN TARGET (inner) must be flagged, because `with` RHS
    // resolves against the OUTER action.
    const diagnostics = runSecurityLint(`
variables:
  x: mutable string = ""
topic t:
  description: "Test"
  reasoning:
    instructions: ->
      | go
    actions:
      outer_binding: @actions.outer
        run @actions.inner
          with caseId = @outputs.innerResult
          set @variables.x = @outputs.innerResult
  actions:
    outer:
      description: "Outer"
      outputs:
        outerResult: string
      target: "externalService://outer"
    inner:
      description: "Inner"
      inputs:
        caseId: string
      outputs:
        innerResult: string
      target: "externalService://inner"
`);

    // The `with caseId = @outputs.innerResult` is invalid: `innerResult`
    // doesn't exist on the outer action. The `set @variables.x = @outputs.innerResult`
    // is valid — resolves against the inner run target. So exactly one error.
    const refErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.innerResult'
    );
    expect(refErrors).toHaveLength(1);
    expect(refErrors[0].data?.expected).toEqual(['outerResult']);
  });

  it('reports undefined @outputs inside nested run when member belongs only to outer (agentforce)', () => {
    // Negative twin: `promptResponse` exists on the outer action but not
    // on the run target. Inside the nested run body, it must resolve
    // against the run target, so the reference should be flagged.
    const diagnostics = runSecurityLint(`
variables:
  x: mutable string = ""
topic t:
  description: "Test"
  reasoning:
    instructions: ->
      | go
    actions:
      outer_binding: @actions.outer
        run @actions.inner
          set @variables.x = @outputs.promptResponse
  actions:
    outer:
      description: "Outer"
      outputs:
        promptResponse: string
      target: "externalService://outer"
    inner:
      description: "Inner"
      outputs:
        innerResult: string
      target: "externalService://inner"
`);

    const outputsErrors = diagnostics.filter(
      d =>
        d.code === 'undefined-reference' &&
        d.data?.referenceName === '@outputs.promptResponse'
    );
    expect(outputsErrors).toHaveLength(1);
    expect(outputsErrors[0].data?.expected).toEqual(['innerResult']);
  });
});

// Test that lint rules work with actions syntax
it('warns with actions:', () => {
  const diagnostics = runSecurityLint(`
subagent Order_Management:
  description: "Help with order inquiries"
  actions:
    Get_Order:
      description: "Retrieve order details"
      inputs:
        order_data: object
          description: "The order query parameters"
      outputs:
        result: object
          description: "The order details"
  reasoning:
    instructions: ->
      |Do it
`);
  const warnings = diagnostics.filter(
    d => d.code === 'object-type-missing-schema'
  );
  expect(warnings.length).toBeGreaterThan(0);
});

// Regression: W-23774086. `additional_locales` items are locale strings, not
// free-form expressions. A bare locale (`- en_GB`) is normalized to a string
// literal, so it must never surface the confusing `'en_GB' is not a defined
// value` identifier error that blocked agent creation — regardless of whether
// it is written quoted or bare.
describe('additional_locales identifier validation', () => {
  it('does not flag quoted locales as unknown-identifier', () => {
    const diagnostics = runLint(`
config:
    agent_name: "LocaleBot"

language:
    default_locale: "en_US"
    additional_locales:
        - "en_GB"
        - "fr_FR"

start_agent main:
    description: "test"
`);
    expect(
      diagnostics.filter(d => d.code === 'unknown-identifier')
    ).toHaveLength(0);
    expect(diagnostics.filter(d => d.code === 'type-mismatch')).toHaveLength(0);
  });

  it('accepts bare locales without the identifier error', () => {
    const diagnostics = runLint(`
config:
    agent_name: "LocaleBot"

language:
    default_locale: "en_US"
    additional_locales:
        - en_GB
        - fr_FR

start_agent main:
    description: "test"
`);
    // The whole point of the fix: a bare locale is accepted as a string, never
    // mistaken for an undefined reference and never a hard type-mismatch.
    expect(
      diagnostics.filter(d => d.code === 'unknown-identifier')
    ).toHaveLength(0);
    expect(diagnostics.filter(d => d.code === 'type-mismatch')).toHaveLength(0);
  });

  it('does not flag the deprecated comma-string form as unknown-identifier', () => {
    const diagnostics = runLint(`
config:
    agent_name: "LocaleBot"

language:
    default_locale: "en_US"
    additional_locales: "en_GB, fr_FR"

start_agent main:
    description: "test"
`);
    // The deprecated form is still parsed (and warned about at parse time); the
    // key regression is that it must not produce the hard identifier error.
    // The deprecation warning itself is covered by the dialect round-trip test.
    expect(
      diagnostics.filter(d => d.code === 'unknown-identifier')
    ).toHaveLength(0);
  });
});

describe('voice-adaptive conflict rule', () => {
  it('reports warning when language.adaptive is True and modality voice is present', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "ConflictBot"

language:
    adaptive: True

modality voice:
    voice_id: "v_abc"

start_agent main:
    description: "test"
`);
    const conflicts = diagnostics.filter(
      d => d.code === 'voice-adaptive-conflict'
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(conflicts[0].message).toContain('adaptive');
    expect(conflicts[0].message).toContain('voice');
  });

  it('does not report when adaptive is True but no voice modality is present', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "AdaptiveBot"

language:
    adaptive: True

start_agent main:
    description: "test"
`);
    const conflicts = diagnostics.filter(
      d => d.code === 'voice-adaptive-conflict'
    );
    expect(conflicts).toHaveLength(0);
  });

  it('does not report when voice modality is present but adaptive is False', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "VoiceBot"

language:
    default_locale: "en_US"
    adaptive: False

modality voice:
    voice_id: "v_abc"

start_agent main:
    description: "test"
`);
    const conflicts = diagnostics.filter(
      d => d.code === 'voice-adaptive-conflict'
    );
    expect(conflicts).toHaveLength(0);
  });

  it('does not report when voice modality is present but no language block exists', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "VoiceOnlyBot"

modality voice:
    voice_id: "v_abc"

start_agent main:
    description: "test"
`);
    const conflicts = diagnostics.filter(
      d => d.code === 'voice-adaptive-conflict'
    );
    expect(conflicts).toHaveLength(0);
  });
});

describe('modality block requirements', () => {
  it('reports empty-block for a bare modality collection with no entries', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "BareModalityBot"

modality:

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(
      d => d.code === 'empty-block' && d.message.includes("'modality'")
    );
    expect(empties).toHaveLength(1);
    expect(empties[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports empty-block for a voice modality entry with no properties', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "EmptyVoiceBot"

modality voice:

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(
      d => d.code === 'empty-block' && d.message.includes("'modality voice'")
    );
    expect(empties).toHaveLength(1);
    expect(empties[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts a voice modality with any single property (not just voice_id)', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "VoiceBot"

modality voice:
    outbound_speed: 1.0

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(d => d.code === 'empty-block');
    expect(empties).toHaveLength(0);
  });

  it('does not report when the voice block has a voice_id', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "VoiceBot"

modality voice:
    voice_id: "v_abc"

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(d => d.code === 'empty-block');
    expect(empties).toHaveLength(0);
  });

  it('does not report when there is no modality block at all', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "PlainBot"

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(d => d.code === 'empty-block');
    expect(empties).toHaveLength(0);
  });
});

describe('empty top-level block (empty-block rule)', () => {
  const EMPTY_BLOCKS = [
    'system',
    'variables',
    'model_config',
    'knowledge',
    'connection',
    'access',
    'context',
    'processors',
  ];

  for (const block of EMPTY_BLOCKS) {
    it(`reports an error for an empty ${block} block`, () => {
      const diagnostics = runSecurityLint(`
config:
    agent_name: "EmptyBlockBot"

${block}:

start_agent main:
    description: "test"
`);
      const empties = diagnostics.filter(
        d => d.code === 'empty-block' && d.message.includes(`'${block}'`)
      );
      expect(empties).toHaveLength(1);
      expect(empties[0].severity).toBe(DiagnosticSeverity.Error);
    });
  }

  it('does not report when a block has content', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "PopulatedBot"

context:
    memory:
        enabled: True

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(
      d => d.code === 'empty-block' && d.message.includes("'context'")
    );
    expect(empties).toHaveLength(0);
  });

  it('does not report top-level blocks that are simply absent', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "MinimalBot"

start_agent main:
    description: "test"
`);
    const empties = diagnostics.filter(d => d.code === 'empty-block');
    expect(empties).toHaveLength(0);
  });
});

describe('empty processors sections (empty-block rule)', () => {
  const emptyBlockLabels = (...lines: string[]) =>
    runSecurityLint(['processors:', ...lines.map(l => `    ${l}`)].join('\n'))
      .filter(d => d.code === 'empty-block')
      .map(d => d.message.match(/'([^']+)'/)?.[1]);

  it.each(['input', 'output'])('reports an empty %s section', section => {
    expect(emptyBlockLabels(`${section}:`)).toEqual([`processors.${section}`]);
  });

  it('reports an empty processor', () => {
    expect(emptyBlockLabels('output:', '    groundedness:')).toEqual([
      'processors.output.groundedness',
    ]);
  });

  it('does not report populated sections', () => {
    expect(
      emptyBlockLabels(
        'input:',
        '    short_circuit:',
        '        model_config:',
        '            model: "model://short"',
        'output:',
        '    groundedness:',
        '        model_config:',
        '            model: "model://ground"'
      )
    ).toEqual([]);
  });
});

describe('processors-default-params rule', () => {
  const source = (...lines: string[]) =>
    ['processors:', ...lines.map(l => `    ${l}`)].join('\n');
  const paramsErrors = (src: string) =>
    runSecurityLint(src).filter(d => d.code === 'processors-default-params');

  it('rejects params on processors.model_config', () => {
    const src = source(
      'model_config:',
      '    model: "model://default"',
      '    params:',
      '        temperature: 0.2'
    );
    const errors = paramsErrors(src);
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toContain(
      'not allowed on processors.model_config'
    );
    expect(errors[0].message).toContain('on each step');
    expect(src.split('\n')[errors[0].range.start.line]).toContain('params:');
  });

  it.each([
    {
      name: 'params-only model_config',
      lines: ['model_config:', '    params:', '        temperature: 0.2'],
    },
    {
      name: 'inline params',
      lines: [
        'model_config:',
        '    model: "model://default"',
        '    params: { temperature: 0.2 }',
      ],
    },
  ])('rejects $name', ({ lines }) => {
    expect(paramsErrors(source(...lines))).toHaveLength(1);
  });

  it('allows params on a step', () => {
    expect(
      paramsErrors(
        source(
          'model_config:',
          '    model: "model://default"',
          'output:',
          '    groundedness:',
          '        model_config:',
          '            params:',
          '                temperature: 0.05'
        )
      )
    ).toEqual([]);
  });

  it('allows a model-only processors.model_config', () => {
    expect(
      paramsErrors(source('model_config:', '    model: "model://default"'))
    ).toEqual([]);
  });
});

describe('adaptive-language-overrides rule', () => {
  it('emits one warning per ignored field when adaptive: True is set with other fields', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "OverrideBot"

language:
    adaptive: True
    default_locale: "en_US"
    additional_locales:
      - "fr"
      - "de"
    all_additional_locales: True

start_agent main:
    description: "test"
`);
    const overrides = diagnostics.filter(
      d => d.code === 'adaptive-language-overrides'
    );
    expect(overrides).toHaveLength(3);
    expect(
      overrides.every(d => d.severity === DiagnosticSeverity.Warning)
    ).toBe(true);
    const messages = overrides.map(d => d.message).join('\n');
    expect(messages).toContain("'default_locale'");
    expect(messages).toContain("'additional_locales'");
    expect(messages).toContain("'all_additional_locales'");
    expect(messages).toContain('language.adaptive is True');
  });

  it('does not warn when adaptive: True is set alone', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "AdaptiveOnlyBot"

language:
    adaptive: True

start_agent main:
    description: "test"
`);
    const overrides = diagnostics.filter(
      d => d.code === 'adaptive-language-overrides'
    );
    expect(overrides).toHaveLength(0);
  });

  it('does not warn when adaptive is False even with default_locale', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "NonAdaptiveBot"

language:
    adaptive: False
    default_locale: "en_US"

start_agent main:
    description: "test"
`);
    const overrides = diagnostics.filter(
      d => d.code === 'adaptive-language-overrides'
    );
    expect(overrides).toHaveLength(0);
  });

  it('does not warn when adaptive is absent', () => {
    const diagnostics = runSecurityLint(`
config:
    agent_name: "PlainBot"

language:
    default_locale: "en_US"
    additional_locales:
      - "fr"
      - "de"

start_agent main:
    description: "test"
`);
    const overrides = diagnostics.filter(
      d => d.code === 'adaptive-language-overrides'
    );
    expect(overrides).toHaveLength(0);
  });

  it('anchors each warning to the ignored field range', () => {
    const source = `
config:
    agent_name: "AnchorBot"

language:
    adaptive: True
    default_locale: "en_US"

start_agent main:
    description: "test"
`;
    const diagnostics = runSecurityLint(source);
    const overrides = diagnostics.filter(
      d => d.code === 'adaptive-language-overrides'
    );
    expect(overrides).toHaveLength(1);

    const lines = source.split('\n');
    const defaultLocaleLine = lines.findIndex(l =>
      l.includes('default_locale:')
    );
    expect(overrides[0].range.start.line).toBe(defaultLocaleLine);
  });
});

describe('complex data type rule', () => {
  const wrap = (inputs: string, outputs: string): string => `
subagent S:
  description: "S"
  actions:
    A:
      description: "A"
      inputs:
${inputs}
      outputs:
${outputs}
  reasoning:
    instructions: ->
      |Do it
`;

  it('warns when a primitive input has complex_data_type_name', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        amount: number\n          complex_data_type_name: "lightning__objectType"\n`,
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    const warnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toContain("'amount'");
    expect(warnings[0].message).toContain("'A'");
    expect(warnings[0].message).toContain("'number'");
  });

  it('does not flag primitive inputs without complex_data_type_name', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        amount: number\n          description: "an amount"\n`,
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    expect(
      diagnostics.filter(d => d.code === 'complex-data-type-on-primitive')
    ).toHaveLength(0);
  });

  it('warns when a primitive output has complex_data_type_name', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        in_ok: object\n          complex_data_type_name: "lightning__objectType"\n`,
        `        message: string\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    const warnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toContain("'message'");
    expect(warnings[0].message).toContain("'string'");
  });

  it.each([
    ['boolean'],
    ['integer'],
    ['id'],
    ['date'],
    ['datetime'],
    ['time'],
    ['timestamp'],
    ['currency'],
    ['long'],
  ])('warns when primitive type %s has complex_data_type_name', primitive => {
    const diagnostics = runSecurityLint(
      wrap(
        `        v: ${primitive}\n          complex_data_type_name: "lightning__objectType"\n`,
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    const warnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toContain(`'${primitive}'`);
  });

  it('does not flag object input with complex_data_type_name', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        order: object\n          complex_data_type_name: "OrderRecord"\n`,
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    expect(
      diagnostics.filter(
        d =>
          d.code === 'complex-data-type-on-primitive' ||
          d.code === 'object-type-missing-schema'
      )
    ).toHaveLength(0);
  });

  it('does not flag object input that uses schema:', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        order: object\n          schema: "schema://order_schema"\n`,
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    expect(
      diagnostics.filter(
        d =>
          d.code === 'complex-data-type-on-primitive' ||
          d.code === 'object-type-missing-schema'
      )
    ).toHaveLength(0);
  });

  it('does not flag list[object] output with complex_data_type_name', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`,
        `        items: list[object]\n          complex_data_type_name: "OrderRecord"\n`
      )
    );
    expect(
      diagnostics.filter(
        d =>
          d.code === 'complex-data-type-on-primitive' ||
          d.code === 'object-type-missing-schema'
      )
    ).toHaveLength(0);
  });

  it('warns on list[string] input with complex_data_type_name', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        tags: list[string]\n          complex_data_type_name: "lightning__objectType"\n`,
        `        ok: object\n          complex_data_type_name: "lightning__objectType"\n`
      )
    );
    const warnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toContain("'list[string]'");
  });

  it('reports both warnings for mixed declarations', () => {
    const diagnostics = runSecurityLint(
      wrap(
        `        amount: number\n          complex_data_type_name: "lightning__objectType"\n`,
        `        result: object\n          description: "bare object output"\n`
      )
    );
    const primitiveWarnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    const missingSchemaWarnings = diagnostics.filter(
      d => d.code === 'object-type-missing-schema'
    );
    expect(primitiveWarnings).toHaveLength(1);
    expect(primitiveWarnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(primitiveWarnings[0].message).toContain("'amount'");
    expect(missingSchemaWarnings).toHaveLength(1);
    expect(missingSchemaWarnings[0].message).toContain("'result'");
  });

  it('flags a primitive input with complex_data_type_name on an orchestrator action', () => {
    const source = `
orchestrator agent:
  actions:
    A:
      description: "A"
      inputs:
        amount: number
          complex_data_type_name: "lightning__objectType"
`;
    const diagnostics = runSecurityLint(source);
    const warnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("'amount'");
  });

  it('flags primitive inputs/outputs with complex_data_type_name on a workflow action', () => {
    const source = `
workflow W:
  description: "W"
  actions:
    A:
      description: "A"
      inputs:
        amount: number
          complex_data_type_name: "lightning__objectType"
      outputs:
        total: number
          complex_data_type_name: "lightning__objectType"
      target: "flow://A"
`;
    const diagnostics = runSecurityLint(source);
    const warnings = diagnostics.filter(
      d => d.code === 'complex-data-type-on-primitive'
    );
    expect(warnings.map(w => w.message)).toEqual([
      expect.stringContaining("'amount'"),
      expect.stringContaining("'total'"),
    ]);
  });
});

// ============================================================================
// Required platform variable exemption (unused-variable message override)
// ============================================================================

describe('required platform variable unused-variable message', () => {
  const wrap = (vars: string): string => `
variables:
${vars}
subagent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Do something
`;

  const PLATFORM_REQUIRED_MESSAGE = (name: string) =>
    `Variable '${name}' is not used but is required by Agentforce. Removing this variable can cause issues when running the agent.`;

  it.each([
    ['EndUserId', '@MessagingSession.MessagingEndUserId'],
    ['ChannelType', '@MessagingSession.ChannelType'],
    ['RoutableId', '@MessagingSession.Id'],
    ['EndUserLanguage', '@MessagingSession.EndUserLanguage'],
    ['ContactId', '@MessagingEndUser.ContactId'],
  ])(
    'uses the platform-required message for unused %s with the expected source',
    (name, source) => {
      const diagnostics = runSecurityLint(
        wrap(`  ${name}: linked string\n    source: ${source}\n`)
      );

      const unused = diagnostics.filter(d => d.code === 'unused-variable');
      expect(unused).toHaveLength(1);
      expect(unused[0].severity).toBe(DiagnosticSeverity.Information);
      expect(unused[0].message).toBe(PLATFORM_REQUIRED_MESSAGE(name));
      // Structured target lets downstream tooling read the variable name
      // directly instead of regex-parsing the message.
      expect(unused[0].data?.target).toEqual({ type: 'variable', name });
    }
  );

  it('uses the generic message for unused non-required variables', () => {
    const diagnostics = runSecurityLint(
      wrap(`  my_custom_var: mutable string\n`)
    );

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].message).toBe(
      "Variable 'my_custom_var' is declared but never used"
    );
    expect(unused[0].data?.target).toEqual({
      type: 'variable',
      name: 'my_custom_var',
    });
  });

  it('uses the generic message when name matches but source differs', () => {
    // Same name as a required platform var, but bound to a different source —
    // not the runtime-required variable, just a name collision.
    const diagnostics = runSecurityLint(
      wrap(`  ContactId: linked string\n    source: @MessagingSession.Id\n`)
    );

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].message).toBe(
      "Variable 'ContactId' is declared but never used"
    );
  });

  it('uses the generic message when name matches but variable is mutable (no source)', () => {
    const diagnostics = runSecurityLint(
      wrap(`  EndUserLanguage: mutable string\n`)
    );

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].message).toBe(
      "Variable 'EndUserLanguage' is declared but never used"
    );
  });

  it('does not flag a referenced platform-required variable', () => {
    const diagnostics = runSecurityLint(`
variables:
  EndUserLanguage: linked string
    source: @MessagingSession.EndUserLanguage
subagent main:
  description: "Main"
  actions:
    Greet:
      description: "Greet"
      inputs:
        lang: string
      outputs:
        msg: string
  reasoning:
    instructions: ->
      |Do something
    actions:
      greet: @actions.Greet
        with lang=@variables.EndUserLanguage
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });
});

// ============================================================================
// Variable references inside input default/const values count as usage.
// Regression: defaults like `count: number = @variables.n` were walked as
// declarations whose `defaultValue` expression was never visited, so the
// reference was invisible and the variable was wrongly flagged as unused.
// ============================================================================

describe('unused-variable: references in input default values', () => {
  it('does not flag a variable referenced in an action input default', () => {
    const diagnostics = runSecurityLint(`
variables:
  def_count: mutable number = 5
start_agent main:
  description: "Main"
  actions:
    Do_Thing:
      description: "Does a thing"
      inputs:
        count: number = @variables.def_count
      target: "flow://Do_Thing"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });

  it('does not flag a variable referenced in a response format input default', () => {
    const diagnostics = runSecurityLint(`
variables:
  default_date: mutable date
connection messaging:
  response_formats:
    picker:
      description: "Pick a date"
      inputs:
        selected: date = @variables.default_date
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });

  it('does not flag variables referenced in a list-literal input default', () => {
    const diagnostics = runSecurityLint(`
variables:
  a: mutable string = "a"
  b: mutable string = "b"
connection messaging:
  response_formats:
    f:
      description: "d"
      inputs:
        refs: list[string] = [@variables.a, @variables.b]
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });

  it('still flags a variable that is only declared, never referenced anywhere', () => {
    const diagnostics = runSecurityLint(`
variables:
  used_default: mutable number = 1
  truly_unused: mutable number = 2
start_agent main:
  description: "Main"
  actions:
    Do_Thing:
      description: "Does a thing"
      inputs:
        count: number = @variables.used_default
      target: "flow://Do_Thing"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(1);
    expect(unused[0].message).toContain("'truly_unused'");
  });

  it('does not flag variables mapped into connected_subagent bound inputs', () => {
    // Multi-agent scenario: a connected_subagent maps variables into its
    // inputs via `= @variables.X`. Those bindings are the only usage of the
    // variables, so the walker must see them or they'd be flagged unused.
    const diagnostics = runSecurityLint(`
variables:
  user_id: linked string
    source: @MessagingEndUser.ContactId
    description: "User contact ID"
  display_name: mutable string = "Guest"
    description: "User display name"
connected_subagent support_agent:
  target: "agent://Support_Agent"
  label: "Support Agent"
  description: "Handles customer support requests"
  inputs:
    contact_id: string = @variables.user_id
    name: string = @variables.display_name
start_agent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Do something
`);

    const unused = diagnostics.filter(d => d.code === 'unused-variable');
    expect(unused).toHaveLength(0);
  });
});

// ============================================================================
// Bare-identifier validation (identifierValidationPass), exercised end-to-end
// through the real dialect rules on if / when / available when conditions.
// ============================================================================

describe('bare identifier validation in conditions', () => {
  const IDENTIFIER_CODES = [
    'identifier-confusable-none',
    'identifier-confusable-boolean',
    'null-not-allowed',
    'unknown-identifier',
  ];

  const identifierDiags = (source: string): Diagnostic[] =>
    runSecurityLint(source).filter(d =>
      IDENTIFIER_CODES.includes(d.code ?? '')
    );

  const inIf = (condition: string): string => `
variables:
  x: mutable string
subagent main:
  description: "Main"
  before_reasoning:
    if ${condition}:
      set @variables.x = "1"
  reasoning:
    instructions: ->
      |Do something
`;

  it('flags lowercase none in an if condition', () => {
    const diags = identifierDiags(inIf('@variables.x is none'));
    expect(diags).toHaveLength(1);
    expect(diags[0].code).toBe('identifier-confusable-none');
    expect(diags[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('flags an arbitrary bareword in an if condition', () => {
    const diags = identifierDiags(inIf('@variables.x == abcd'));
    expect(diags).toHaveLength(1);
    expect(diags[0].code).toBe('unknown-identifier');
  });

  it('flags lowercase true in an if condition', () => {
    const diags = identifierDiags(inIf('@variables.x == true'));
    expect(diags).toHaveLength(1);
    expect(diags[0].code).toBe('identifier-confusable-boolean');
  });

  it('does not flag None / valid comparisons', () => {
    expect(identifierDiags(inIf('@variables.x is None'))).toHaveLength(0);
    expect(identifierDiags(inIf('@variables.x == "abcd"'))).toHaveLength(0);
  });

  it('does not double-report with function-callee validation', () => {
    const source = `
variables:
  items: mutable list[string] = []
subagent main:
  description: "Main"
  before_reasoning:
    if len(@variables.items) == 0:
      set @variables.items = ["x"]
  reasoning:
    instructions: ->
      |Do something
`;
    expect(identifierDiags(source)).toHaveLength(0);
  });
});

describe('AgentScript function catalog integration', () => {
  it('accepts structurally valid json_path calls', () => {
    const diagnostics = runSecurityLint(`
variables:
  data: mutable object = {}
subagent main:
  description: "Main"
  before_reasoning:
    if json_path(@variables.data, "$[\\"display.name\\"]", "missing") == "visible":
      set @variables.data = {}
  reasoning:
    instructions: ->
      |Do something
`);
    const relevant = diagnostics.filter(d =>
      [
        'unknown-function',
        'function-argument-count',
        'invalid-jsonpath',
      ].includes(d.code ?? '')
    );
    expect(relevant).toHaveLength(0);
  });

  it('reports json_path arity errors', () => {
    const diagnostics = runSecurityLint(`
variables:
  data: mutable object = {}
subagent main:
  description: "Main"
  before_reasoning:
    if json_path(@variables.data) == "visible":
      set @variables.data = {}
  reasoning:
    instructions: ->
      |Do something
`);
    const arityErrors = diagnostics.filter(
      d => d.code === 'function-argument-count'
    );
    expect(arityErrors).toHaveLength(1);
    expect(arityErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('inherits argument-type checking: no warning for json_path on an object', () => {
    const diagnostics = runSecurityLint(`
variables:
  data: mutable object = {}
subagent main:
  description: "Main"
  before_reasoning:
    if json_path(@variables.data, "$.ready") == "visible":
      set @variables.data = {}
  reasoning:
    instructions: ->
      |Do something
`);
    expect(
      diagnostics.filter(d => d.code === 'function-argument-type')
    ).toHaveLength(0);
  });

  it('inherits argument-type checking: warns for json_path on a scalar', () => {
    const diagnostics = runSecurityLint(`
variables:
  count: mutable number = 0
subagent main:
  description: "Main"
  before_reasoning:
    if json_path(@variables.count, "$.ready") == "visible":
      set @variables.count = 1
  reasoning:
    instructions: ->
      |Do something
`);
    const typeWarnings = diagnostics.filter(
      d => d.code === 'function-argument-type'
    );
    expect(typeWarnings).toHaveLength(1);
    expect(typeWarnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(typeWarnings[0].message).toContain("'json_path'");
    expect(typeWarnings[0].message).toContain('an object or list');
  });

  it('inherits argument-type checking: warns for len() on a scalar', () => {
    const diagnostics = runSecurityLint(`
variables:
  count: mutable number = 0
subagent main:
  description: "Main"
  before_reasoning:
    if len(@variables.count) == 0:
      set @variables.count = 1
  reasoning:
    instructions: ->
      |Do something
`);
    const typeWarnings = diagnostics.filter(
      d => d.code === 'function-argument-type'
    );
    expect(typeWarnings).toHaveLength(1);
    expect(typeWarnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(typeWarnings[0].message).toContain('a list, dict, or string');
  });
});

// ============================================================================
// Voice language validation tests
// ============================================================================

describe('voice language validation', () => {
  describe('smart-format enables punctuate', () => {
    const CODE = 'voice-smart-format-enables-punctuate';
    const lintParams = (params: string, extra = '') =>
      runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  inbound:
    model:
      id: "nova-3"
      parameters:
${params}
${extra}
start_agent main:
  description: "Main"
`).filter(d => d.code === CODE);

    it.each(['True', '"true"', '"TRUE"'])(
      'reports information when smart-format is %s and punctuate is not set',
      value => {
        const found = lintParams(`        "smart-format": ${value}`);
        expect(found).toHaveLength(1);
        expect(found[0].severity).toBe(DiagnosticSeverity.Information);
        expect(found[0].message).toContain('punctuate');
      }
    );

    it.each(['False', '"false"'])(
      'does not warn when smart-format is %s',
      value => {
        expect(lintParams(`        "smart-format": ${value}`)).toHaveLength(0);
      }
    );

    // smart-format x punctuate matrix
    it.each([
      { smart: 'False', punctuate: 'False', warns: false },
      { smart: 'False', punctuate: 'True', warns: false },
      { smart: 'False', punctuate: undefined, warns: false },
      { smart: 'True', punctuate: 'False', warns: true },
      { smart: 'True', punctuate: 'True', warns: false },
      { smart: 'True', punctuate: undefined, warns: true },
    ])(
      'smart-format $smart with punctuate $punctuate: warns=$warns',
      ({ smart, punctuate, warns }) => {
        const lines = [`        "smart-format": ${smart}`];
        if (punctuate) lines.push(`        punctuate: ${punctuate}`);
        expect(lintParams(lines.join('\n'))).toHaveLength(warns ? 1 : 0);
      }
    );

    it('says punctuate will be turned on, and how to make it explicit, when it is not set', () => {
      const [d] = lintParams('        "smart-format": True');
      expect(d.message).toContain("'punctuate' will be turned on.");
      expect(d.message).toContain("Set 'punctuate' to True");
      expect(d.message).not.toContain('override');
    });

    it('warns (not just informs) when punctuate is explicitly false', () => {
      const [d] = lintParams(
        '        "smart-format": True\n        punctuate: False'
      );
      expect(d.severity).toBe(DiagnosticSeverity.Warning);
      expect(d.message).toContain("Turn off 'smart-format'");
    });

    it('says punctuate is turned on despite false when it is set to false', () => {
      const [d] = lintParams(
        '        "smart-format": True\n        punctuate: False'
      );
      expect(d.message).toContain('even though it is set to false');
    });

    it('treats a string "true" punctuate as on', () => {
      expect(
        lintParams('        "smart-format": True\n        punctuate: "true"')
      ).toHaveLength(0);
    });

    it('also recognizes the underscore spelling', () => {
      expect(lintParams('        smart_format: True')).toHaveLength(1);
    });

    it.each(['False', 'True'])(
      'does not warn without smart-format, whatever punctuate is (%s)',
      punctuate => {
        expect(lintParams(`        punctuate: ${punctuate}`)).toHaveLength(0);
      }
    );

    it('does not inherit smart-format from the agent level into a language', () => {
      const found = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "fr_CA"
  inbound:
    model:
      parameters:
        "smart-format": True
        punctuate: True
  language_settings:
    fr_CA:
      inbound:
        model:
          parameters:
            punctuate: False

start_agent main:
  description: "Main"
`).filter(d => d.code === CODE);
      expect(found).toHaveLength(0);
    });

    it('does not warn without smart-format', () => {
      expect(lintParams('        numerals: True')).toHaveLength(0);
    });

    describe('in language_settings', () => {
      const lintLanguage = (params: string, topLevel = '') =>
        runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "fr_CA"
${topLevel}  language_settings:
    fr_CA:
      inbound:
        model:
          parameters:
${params}

start_agent main:
  description: "Main"
`).filter(d => d.code === CODE);

      it.each([
        { smart: 'False', punctuate: 'False', warns: false },
        { smart: 'False', punctuate: 'True', warns: false },
        { smart: 'False', punctuate: undefined, warns: false },
        { smart: 'True', punctuate: 'False', warns: true },
        { smart: 'True', punctuate: 'True', warns: false },
        { smart: 'True', punctuate: undefined, warns: true },
      ])(
        'smart-format $smart with punctuate $punctuate: warns=$warns',
        ({ smart, punctuate, warns }) => {
          const lines = [`            "smart-format": ${smart}`];
          if (punctuate) lines.push(`            punctuate: ${punctuate}`);
          expect(lintLanguage(lines.join('\n'))).toHaveLength(warns ? 1 : 0);
        }
      );

      it.each([
        { punctuate: undefined, text: 'will be turned on.' },
        { punctuate: 'False', text: 'even though it is set to false' },
      ])(
        'names the language in the message (punctuate $punctuate)',
        ({ punctuate, text }) => {
          const lines = ['            "smart-format": True'];
          if (punctuate) lines.push(`            punctuate: ${punctuate}`);
          const [d] = lintLanguage(lines.join('\n'));
          expect(d.message).toContain("for language 'fr_CA'");
          expect(d.message).toContain(text);
        }
      );

      it('does not name a language for the agent-level model', () => {
        const [d] = lintParams('        "smart-format": True');
        expect(d.message).not.toContain('for language');
      });

      it('recognizes the underscore spelling', () => {
        expect(lintLanguage('            smart_format: True')).toHaveLength(1);
      });

      it('reports each language and the agent-level model separately', () => {
        const found = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de_DE"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "fr_CA"
      - "de_DE"
  inbound:
    model:
      parameters:
        "smart-format": True
  language_settings:
    fr_CA:
      inbound:
        model:
          parameters:
            "smart-format": True
    de_DE:
      inbound:
        model:
          parameters:
            "smart-format": True
            punctuate: True

start_agent main:
  description: "Main"
`).filter(d => d.code === CODE);
        // agent level and fr_CA warn; de_DE has punctuate on
        expect(found).toHaveLength(2);
        expect(found.filter(d => d.message.includes("'fr_CA'"))).toHaveLength(
          1
        );
        expect(found.some(d => d.message.includes("'de_DE'"))).toBe(false);
      });
    });
  });

  describe('voice pronunciations with multiple languages', () => {
    const lintVoice = (voiceLanguage: string, outbound: string) =>
      runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"

config:
  agent_name: "TestAgent"

modality voice:
  language:
${voiceLanguage}
${outbound}
start_agent main:
  description: "Main"
`).filter(d => d.code === 'voice-pronunciations-default-locale-only');

    const PRONUNCIATIONS = `  outbound:
    pronunciations:
      - grapheme: "SQL"
        phoneme: "sequel"
        type: "IPA"
`;
    const TWO_LANGUAGES = `    default_locale: "en_US"
    additional_locales:
      - "fr_CA"`;
    const ONE_LANGUAGE = `    default_locale: "en_US"`;

    it('warns when several languages and root pronunciations are set', () => {
      const found = lintVoice(TWO_LANGUAGES, PRONUNCIATIONS);
      expect(found).toHaveLength(1);
      expect(found[0].severity).toBe(DiagnosticSeverity.Warning);
      expect(found[0].message).toContain('default language only');
    });

    it('does not warn with a single voice language', () => {
      expect(lintVoice(ONE_LANGUAGE, PRONUNCIATIONS)).toHaveLength(0);
    });

    it('does not warn without root pronunciations', () => {
      expect(lintVoice(TWO_LANGUAGES, '')).toHaveLength(0);
    });
  });
  it('allows voice languages that match declared text locales', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"
    - "it"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "fr_CA"
      - "de"
      - "it"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(0);
  });

  it('reports error for voice language not in declared text locales', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "de"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(1);
    expect(voiceLangErrors[0].message).toContain("'de'");
    expect(voiceLangErrors[0].message).toContain(
      'not declared in the language block'
    );
    expect(voiceLangErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('reports error for multiple invalid voice languages', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "fr_CA"
    additional_locales:
      - "de"
      - "it"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(3);
    const errorMessages = voiceLangErrors.map(d => d.message);
    expect(errorMessages.some(m => m.includes("'fr_CA'"))).toBe(true);
    expect(errorMessages.some(m => m.includes("'de'"))).toBe(true);
    expect(errorMessages.some(m => m.includes("'it'"))).toBe(true);
  });

  it('warns when voice languages are defined but no text language block exists', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"

start_agent main:
  description: "Main"
`);

    const missingLangBlock = diagnostics.filter(
      d => d.code === 'voice-language-missing-language-block'
    );
    expect(missingLangBlock).toHaveLength(1);
    expect(missingLangBlock[0].message).toContain("no 'language' block exists");
    expect(missingLangBlock[0].severity).toBe(DiagnosticSeverity.Warning);
  });

  it('handles additional_locales string sequences', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"
    - "it"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "fr_CA"
    additional_locales:
      - "de"
      - "it"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(0);
  });

  it('allows language_settings keys that are declared voice languages', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "fr_CA"
      - "de"
  language_settings:
    fr_CA:
      outbound:
        persona_id: "test123"
    de:
      inbound:
        filler_words_detection: True

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(settingsErrors).toHaveLength(0);
  });

  it('reports error for language_settings key not in voice languages', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    additional_locales:
      - "fr_CA"
  language_settings:
    de:
      inbound:
        filler_words_detection: True

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(settingsErrors).toHaveLength(1);
    expect(settingsErrors[0].message).toContain("'de'");
    expect(settingsErrors[0].severity).toBe(DiagnosticSeverity.Error);
  });

  it('accepts a language_settings key matching the agent default_locale when no voice language block exists', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"

config:
  agent_name: "TestAgent"

modality voice:
  language_settings:
    en_US:
      outbound:
        persona_id: "test123"

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(settingsErrors).toHaveLength(0);
  });

  it('accepts language_settings keys for agent additional_locales when no voice language block exists', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"

config:
  agent_name: "TestAgent"

modality voice:
  language_settings:
    fr_CA:
      outbound:
        persona_id: "test123"
    de:
      inbound:
        filler_words_detection: True

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    // Fallback resolves to default_locale plus additional_locales.
    expect(settingsErrors).toHaveLength(0);
  });

  it('flags language_settings keys not in agent or voice languages', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"

config:
  agent_name: "TestAgent"

modality voice:
  language_settings:
    de:
      inbound:
        filler_words_detection: True

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    // de is not in agent language (only en_US and fr_CA), so it should error
    expect(settingsErrors).toHaveLength(1);
    expect(settingsErrors[0].message).toContain("'de'");
  });

  it('flags language_settings keys when neither agent nor voice language block exists', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  language_settings:
    es:
      outbound:
        persona_id: "test123"

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    // No declared locales at all, so 'es' is still flagged.
    expect(settingsErrors).toHaveLength(1);
    expect(settingsErrors[0].message).toContain("'es'");
  });

  it('accepts language_settings keys for the agent default_locale and additional_locales when voice all_additional_locales is True', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    all_additional_locales: True
  language_settings:
    en_US:
      outbound:
        persona_id: "test123"
    fr_CA:
      outbound:
        persona_id: "test123"

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    // Explicit all_additional_locales: True expands to the agent's full locale set.
    expect(settingsErrors).toHaveLength(0);
  });

  it('flags a language_settings key not in the agent locales when voice all_additional_locales is True', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "fr_CA"
    - "de"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "en_US"
    all_additional_locales: True
  language_settings:
    es:
      outbound:
        persona_id: "test123"

start_agent main:
  description: "Main"
`);

    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(settingsErrors).toHaveLength(1);
    expect(settingsErrors[0].message).toContain("'es'");
  });

  it('errors on a voice default_locale outside the text locales under voice all_additional_locales and ignores voice additional_locales', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "es"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "de"
    additional_locales:
      - "fr"
    all_additional_locales: True

start_agent main:
  description: "Main"
`);

    // The voice default is still checked against the declared text locales; the voice
    // block's own additional_locales is ignored by the compiler, so 'fr' is not flagged.
    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(1);
    expect(voiceLangErrors[0].message).toContain("'de'");
  });

  it('errors on a voice default_locale not declared in the language block when voice all_additional_locales is True and the agent sets all_additional_locales False', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_AU"
  additional_locales:
    - "es"
    - "en_US"
    - "es_MX"
    - "ja"
    - "fr"
  all_additional_locales: False

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "it"
    all_additional_locales: True

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(1);
    expect(voiceLangErrors[0].message).toBe(
      "Voice language 'it' is not declared in the language block. Add it to 'default_locale' or 'additional_locales'."
    );
  });

  it('accepts a declared voice default_locale under voice all_additional_locales when the agent sets all_additional_locales False', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_AU"
  additional_locales:
    - "es"
  all_additional_locales: False

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "es"
    all_additional_locales: True

start_agent main:
  description: "Main"
`);

    expect(
      diagnostics.filter(d => d.code === 'voice-language-not-declared')
    ).toHaveLength(0);
  });

  it('accepts a language_settings key for the voice default_locale under all_additional_locales', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "es"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "de"
    all_additional_locales: True
  language_settings:
    de:
      outbound:
        persona_id: "test123"

start_agent main:
  description: "Main"
`);

    // The compiler keeps the voice default, so language_settings may target it.
    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(settingsErrors).toHaveLength(0);
  });

  it('flags language_settings for the voice default_locale under all_additional_locales when there is no agent language block', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "de"
    all_additional_locales: True
  language_settings:
    de:
      outbound:
        persona_id: "test123"

start_agent main:
  description: "Main"
`);

    // compileAgentAllLocales emits nothing without an agent language block, so the
    // voice default is not a declared language and its settings are still flagged.
    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(settingsErrors).toHaveLength(1);
    expect(settingsErrors[0].message).toContain("'de'");
  });

  it('allows voice locales outside the text locales when the agent language sets all_additional_locales True', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"
  additional_locales:
    - "es"
  all_additional_locales: True

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "de"
    additional_locales:
      - "fr"

start_agent main:
  description: "Main"
`);

    // The agent-level flag opens the text language block, so there is no declared subset.
    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(0);
  });

  it('allows a voice default_locale outside the text locales when the agent language sets all_additional_locales True', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "fr_CA"
  additional_locales:
    - "en_US"
    - "es_MX"
    - "ja"
  all_additional_locales: True

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "it"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(0);
  });

  it('errors on a supported voice default_locale outside the text locales when all_additional_locales is False', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "fr_CA"
  additional_locales:
    - "en_US"
    - "es_MX"
    - "ja"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "it"
    all_additional_locales: False

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(1);
    expect(voiceLangErrors[0].message).toContain("'it'");
    expect(voiceLangErrors[0].message).toContain(
      'not declared in the language block'
    );
  });

  it('errors on a supported voice default_locale outside the text locales without all_additional_locales', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "fr_CA"
  additional_locales:
    - "en_US"
    - "es_MX"
    - "ja"

config:
  agent_name: "TestAgent"

modality voice:
  language:
    default_locale: "it"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(1);
    expect(voiceLangErrors[0].message).toContain("'it'");
    expect(voiceLangErrors[0].message).toContain(
      'not declared in the language block'
    );
  });

  it('does not validate when voice modality has no language config', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"

config:
  agent_name: "TestAgent"

modality voice:

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    const missingLangBlock = diagnostics.filter(
      d => d.code === 'voice-language-missing-language-block'
    );
    const settingsErrors = diagnostics.filter(
      d => d.code === 'voice-language-settings-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(0);
    expect(missingLangBlock).toHaveLength(0);
    expect(settingsErrors).toHaveLength(0);
  });

  it('does not validate when there is no voice modality', () => {
    const diagnostics = runSecurityLint(`
language:
  default_locale: "en_US"

config:
  agent_name: "TestAgent"

start_agent main:
  description: "Main"
`);

    const voiceLangErrors = diagnostics.filter(
      d => d.code === 'voice-language-not-declared'
    );
    expect(voiceLangErrors).toHaveLength(0);
  });
});

describe('voice version mixing validation', () => {
  it('allows V2-only properties', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  inbound:
    filler_words_detection: True
  outbound:
    persona_id: "abc123"
  session_language_switching: "Multilingual"

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(0);
  });

  it('allows V1-only properties', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  voice_id: "abc123"
  outbound_speed: 1.0
  inbound_filler_words_detection: True

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(0);
  });

  it('reports error when V1 and V2 properties are mixed', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  inbound:
    filler_words_detection: True
  voice_id: "abc123"
  outbound_speed: 1.0

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(2); // one per V1 field
    expect(mixingErrors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(mixingErrors[0].message).toContain('V1');
    expect(mixingErrors[0].message).toContain('V2');
  });

  it('reports error for each V1 property when mixed with V2', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  outbound:
    persona_id: "abc123"
  voice_id: "v123"
  outbound_speed: 1.5
  inbound_filler_words_detection: True

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(3); // three V1 fields
    const messages = mixingErrors.map(d => d.message);
    expect(messages.some(m => m.includes("'voice_id'"))).toBe(true);
    expect(messages.some(m => m.includes("'outbound_speed'"))).toBe(true);
    expect(
      messages.some(m => m.includes("'inbound_filler_words_detection'"))
    ).toBe(true);
  });

  it('does not error when voice block is absent', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(0);
  });

  it('does not error when voice block is empty', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(0);
  });

  it('error message lists the V2 properties present', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

modality voice:
  inbound:
    keywords:
      - "urgent"
  language:
    default_locale: "en_US"
  voice_id: "v123"

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(1);
    expect(mixingErrors[0].message).toContain('inbound');
    expect(mixingErrors[0].message).toContain('language');
    expect(mixingErrors[0].message).toContain("'voice_id'");
  });

  it('flags V1 properties alongside language with all_additional_locales: True', () => {
    const diagnostics = runSecurityLint(`
config:
  agent_name: "TestAgent"

language:
  default_locale: "en_US"
  additional_locales:
    - "es"

modality voice:
  voice_id: "Christina"
  language:
    all_additional_locales: True

start_agent main:
  description: "Main"
`);

    const mixingErrors = diagnostics.filter(
      d => d.code === 'voice-version-mixing'
    );
    expect(mixingErrors).toHaveLength(1);
    expect(mixingErrors[0].message).toContain("'voice_id'");
  });
});

// ============================================================================
// unused-variable and @utils.setVariables writes
// ============================================================================

describe('unused-variable with @utils.setVariables', () => {
  const source = (setVariablesBody: string): string => `
variables:
  first_name: mutable string = ""
  really_unused: mutable string = ""
subagent main:
  description: "Main"
  reasoning:
    instructions: ->
      |Do something
    actions:
      capture: @utils.setVariables
        description: "Capture"
${setVariablesBody}
`;

  function unusedNames(body: string): string[] {
    return runSecurityLint(source(body))
      .filter(d => d.code === 'unused-variable')
      .map(d => d.message);
  }

  it.each([
    ['with ellipsis', '        with first_name = ...'],
    ['with literal', '        with first_name = "x"'],
    ['set literal', '        set @variables.first_name = "x"'],
  ])('does not flag a variable assigned only via %s', (_label, body) => {
    const messages = unusedNames(body);
    expect(messages.some(m => m.includes("'first_name'"))).toBe(false);
    // A genuinely unused variable still warns.
    expect(messages.some(m => m.includes("'really_unused'"))).toBe(true);
  });
});
