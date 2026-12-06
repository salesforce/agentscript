/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  BooleanValue,
  StringValue,
  FieldBuilder,
  isNamedMap,
  LintEngine,
  collectDiagnostics,
} from '@agentscript/language';
import type { NamedBlockFactory, Schema } from '@agentscript/language';
import type { Diagnostic } from '@agentscript/types';
import { DiagnosticSeverity, DiagnosticTag } from '@agentscript/types';
import { describe, test, it, expect } from 'vitest';
import { ConnectionBlock } from '../schema.js';
import {
  parseDocument,
  parseWithDiagnostics,
  emitDocument,
  testSchemaCtx,
} from './test-utils.js';
import { defaultRules } from '../lint/passes/index.js';

const factory = ConnectionBlock as unknown as NamedBlockFactory<Schema>;
const SCHEMA_FIELDS = [
  'label',
  'description',
  'inputs',
  'reasoning',
  'response_formats',
  // Legacy fields
  'adaptive_response_allowed',
  'escalation_message',
  'outbound_route_type',
  'outbound_route_name',
];

function runLint(source: string): Diagnostic[] {
  const ast = parseDocument(source);
  const engine = new LintEngine({ passes: defaultRules() });
  const { diagnostics: lintDiags } = engine.run(ast, testSchemaCtx);
  const astDiags = collectDiagnostics(ast);
  return [...astDiags, ...lintDiags];
}

describe('ConnectionBlock schema', () => {
  test('has correct static kind', () => {
    expect(factory.kind).toBe('ConnectionBlock');
  });

  test('is a named block', () => {
    expect(factory.isNamed).toBe(true);
  });

  test('schema contains all expected fields', () => {
    const schemaKeys = Object.keys(factory.schema!);

    for (const field of SCHEMA_FIELDS) {
      expect(schemaKeys, `missing field: ${field}`).toContain(field);
    }
  });

  test('scalar fields have correct underlying types', () => {
    const schema = factory.schema as Record<string, FieldBuilder>;

    // New fields
    expect(schema.label).toBeInstanceOf(FieldBuilder);
    expect(schema.label.__fieldKind).toBe(StringValue.__fieldKind);
    expect(schema.description).toBeInstanceOf(FieldBuilder);
    expect(schema.description.__fieldKind).toBe(StringValue.__fieldKind);

    // Legacy fields
    expect(schema.adaptive_response_allowed).toBeInstanceOf(FieldBuilder);
    expect(schema.adaptive_response_allowed.__fieldKind).toBe(
      BooleanValue.__fieldKind
    );
    expect(schema.escalation_message).toBeInstanceOf(FieldBuilder);
    expect(schema.escalation_message.__fieldKind).toBe(StringValue.__fieldKind);
    expect(schema.outbound_route_type).toBeInstanceOf(FieldBuilder);
    expect(schema.outbound_route_type.__fieldKind).toBe(
      StringValue.__fieldKind
    );
    expect(schema.outbound_route_name).toBeInstanceOf(FieldBuilder);
    expect(schema.outbound_route_name.__fieldKind).toBe(
      StringValue.__fieldKind
    );
  });

  test('response_formats is a collection block field', () => {
    const responseFormats = factory.schema
      .response_formats as unknown as Record<string, unknown>;
    expect(responseFormats.__isCollection).toBe(true);
  });

  test('inputs is defined at connection level', () => {
    const inputs = factory.schema.inputs as unknown as Record<string, unknown>;
    expect(inputs).toBeDefined();
    expect(inputs.__fieldKind).toBe('TypedMap');
  });
});

function getConnection(source: string, name: string): Record<string, unknown> {
  const ast = parseDocument(source);
  const connection = ast.connection!;
  expect(isNamedMap(connection)).toBe(true);
  expect(connection.has(name)).toBe(true);
  return connection.get(name) as unknown as Record<string, unknown>;
}

function getLiteralValue(
  block: Record<string, unknown>,
  field: string
): unknown {
  return (block[field] as Record<string, unknown>).value;
}

// ============================================================================
// Telephony connection block parsing
// ============================================================================

describe('telephony connection block', () => {
  const telephonySource = `
connection telephony:
    escalation_message: "Transfer to phone support"
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://phone_route"
    adaptive_response_allowed: True
`.trimStart();

  it('parses a telephony connection block', () => {
    const telephony = getConnection(telephonySource, 'telephony');
    expect(telephony.__kind).toBe('ConnectionBlock');
    expect(getLiteralValue(telephony, 'escalation_message')).toBe(
      'Transfer to phone support'
    );
    expect(getLiteralValue(telephony, 'outbound_route_type')).toBe(
      'OmniChannelFlow'
    );
    expect(getLiteralValue(telephony, 'outbound_route_name')).toBe(
      'flow://phone_route'
    );
    expect(getLiteralValue(telephony, 'adaptive_response_allowed')).toBe(true);
  });

  it('produces no diagnostics for valid telephony connection', () => {
    const { diagnostics } = parseWithDiagnostics(telephonySource);
    expect(diagnostics).toHaveLength(0);
  });

  it('emits and re-parses a telephony connection (roundtrip)', () => {
    const ast = parseDocument(telephonySource);
    const emitted = emitDocument(ast);

    const telephony = getConnection(emitted, 'telephony');
    expect(getLiteralValue(telephony, 'outbound_route_name')).toBe(
      'flow://phone_route'
    );
    expect(getLiteralValue(telephony, 'adaptive_response_allowed')).toBe(true);
  });
});

// ============================================================================
// Multiple connections: messaging + telephony
// ============================================================================

describe('multiple connection types', () => {
  const multiConnectionSource = `
connection messaging:
    escalation_message: "Connecting to chat"
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://chat_route"
    adaptive_response_allowed: True

connection telephony:
    escalation_message: "Connecting to phone"
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://phone_route"
    adaptive_response_allowed: False
`.trimStart();

  it('parses both messaging and telephony connections', () => {
    const messaging = getConnection(multiConnectionSource, 'messaging');
    expect(messaging.__kind).toBe('ConnectionBlock');
    expect(getLiteralValue(messaging, 'escalation_message')).toBe(
      'Connecting to chat'
    );

    const telephony = getConnection(multiConnectionSource, 'telephony');
    expect(telephony.__kind).toBe('ConnectionBlock');
    expect(getLiteralValue(telephony, 'escalation_message')).toBe(
      'Connecting to phone'
    );
  });

  it('produces no diagnostics for multiple connections', () => {
    const { diagnostics } = parseWithDiagnostics(multiConnectionSource);
    expect(diagnostics).toHaveLength(0);
  });

  it('roundtrips both messaging and telephony connections', () => {
    const ast = parseDocument(multiConnectionSource);
    const emitted = emitDocument(ast);

    const messaging = getConnection(emitted, 'messaging');
    const telephony = getConnection(emitted, 'telephony');

    expect(getLiteralValue(messaging, 'outbound_route_name')).toBe(
      'flow://chat_route'
    );
    expect(getLiteralValue(telephony, 'outbound_route_name')).toBe(
      'flow://phone_route'
    );
    expect(getLiteralValue(telephony, 'adaptive_response_allowed')).toBe(false);
  });
});

// ============================================================================
// Minimal telephony connection
// ============================================================================

describe('minimal telephony connection', () => {
  it('parses telephony connection with minimal fields', () => {
    const source = `
connection telephony:
    escalation_message: "Transferring to phone support"
`.trimStart();

    const telephony = getConnection(source, 'telephony');
    expect(getLiteralValue(telephony, 'escalation_message')).toBe(
      'Transferring to phone support'
    );
  });

  it('parses empty telephony connection (no fields)', () => {
    const source = 'connection telephony:\n';
    const { diagnostics } = parseWithDiagnostics(source);
    expect(diagnostics).toHaveLength(0);

    const telephony = getConnection(source, 'telephony');
    expect(telephony.__kind).toBe('ConnectionBlock');
  });
});

// ============================================================================
// Connection with inputs
// ============================================================================

describe('connection with inputs', () => {
  const connectionWithInputsSource = `
connection messaging:
    escalation_message: "Houston we have a problem. -- {!@variables.signature}"
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route_to_ELL_Agent"

    inputs:
        legal_disclosure: string = "this is a disclosure"
            description: "Legal disclosure message"
        signature: string = "ciao"
            description: "Signature text"
`.trimStart();

  it('parses connection block with inputs', () => {
    const messaging = getConnection(connectionWithInputsSource, 'messaging');
    expect(messaging.__kind).toBe('ConnectionBlock');
    expect(getLiteralValue(messaging, 'escalation_message')).toContain(
      'Houston we have a problem'
    );
    expect(getLiteralValue(messaging, 'outbound_route_type')).toBe(
      'OmniChannelFlow'
    );
    expect(getLiteralValue(messaging, 'outbound_route_name')).toBe(
      'flow://Route_to_ELL_Agent'
    );

    const inputs = messaging.inputs;
    expect(isNamedMap(inputs)).toBe(true);
    if (isNamedMap(inputs)) {
      expect(inputs.has('legal_disclosure')).toBe(true);
      expect(inputs.has('signature')).toBe(true);
    }
  });

  it('produces no diagnostics for connection with inputs', () => {
    const { diagnostics } = parseWithDiagnostics(connectionWithInputsSource);
    expect(diagnostics).toHaveLength(0);
  });

  it('roundtrips connection with inputs', () => {
    const ast = parseDocument(connectionWithInputsSource);
    const emitted = emitDocument(ast);

    const messaging = getConnection(emitted, 'messaging');
    expect(getLiteralValue(messaging, 'outbound_route_name')).toBe(
      'flow://Route_to_ELL_Agent'
    );

    const inputs = messaging.inputs;
    expect(isNamedMap(inputs)).toBe(true);
    if (isNamedMap(inputs)) {
      expect(inputs.has('legal_disclosure')).toBe(true);
      expect(inputs.has('signature')).toBe(true);
    }
  });

  it('rejects invalid properties on connection inputs', () => {
    const invalidSource = `
connection messaging:
    inputs:
            legal_disclosure: string = "test"
                description: "Legal disclosure"
                is_required: True
                is_user_input: True
                label: "Label"
                schema: "schema://test"
`.trimStart();

    const diagnostics = runLint(invalidSource);
    expect(diagnostics.length).toBeGreaterThan(0);

    // Check for connection-input-invalid-property errors
    const propertyErrors = diagnostics.filter(
      d => d.code === 'connection-input-invalid-property'
    );
    expect(propertyErrors.length).toBeGreaterThan(0);

    // Should report errors for is_required, is_user_input, label, schema
    const errorMessages = propertyErrors.map(d => d.message).join(' ');
    expect(errorMessages).toContain('is_required');
    expect(errorMessages).toContain('is_user_input');
    expect(errorMessages).toContain('label');
    expect(errorMessages).toContain('schema');
  });

  it('allows only description property on connection inputs', () => {
    const validSource = `
connection messaging:
    inputs:
            legal_disclosure: string = "test"
                description: "Legal disclosure"
`.trimStart();

    const diagnostics = runLint(validSource);
    // Should have no connection-input-invalid-property errors
    const propertyErrors = diagnostics.filter(
      d => d.code === 'connection-input-invalid-property'
    );
    expect(propertyErrors).toHaveLength(0);
  });

  it('allows only string, number, and boolean types for connection inputs', () => {
    const validSource = `
connection messaging:
    inputs:
            name: string = "test"
                description: "A string field"
            age: number = 25
                description: "A number field"
            active: boolean = True
                description: "A boolean field"
`.trimStart();

    const diagnostics = runLint(validSource);
    // Should have no connection-input-invalid-type errors
    const typeErrors = diagnostics.filter(
      d => d.code === 'connection-input-invalid-type'
    );
    expect(typeErrors).toHaveLength(0);
  });

  it('rejects invalid types for connection inputs', () => {
    const invalidSource = `
connection messaging:
    inputs:
            metadata: object
                description: "An object field"
            created: date
                description: "A date field"
            items: list[string]
                description: "A list field"
`.trimStart();

    const diagnostics = runLint(invalidSource);
    expect(diagnostics.length).toBeGreaterThan(0);

    // Check for connection-input-invalid-type errors
    const typeErrors = diagnostics.filter(
      d => d.code === 'connection-input-invalid-type'
    );
    expect(typeErrors.length).toBeGreaterThan(0);

    // Should report errors for object, date, and list types
    const errorMessages = typeErrors.map(d => d.message).join(' ');
    expect(errorMessages).toContain('object');
    expect(errorMessages).toContain('date');
    expect(errorMessages).toContain('list');

    // Verify error messages include supported types dynamically
    expect(errorMessages).toContain('Supported types: string, number, boolean');
  });

  it('error messages include dynamic allowed values', () => {
    const invalidSource = `
connection messaging:
    inputs:
            test: object
                description: "test"
                is_required: True
`.trimStart();

    const diagnostics = runLint(invalidSource);

    // Check type error message
    const typeError = diagnostics.find(
      d => d.code === 'connection-input-invalid-type'
    );
    expect(typeError).toBeDefined();
    expect(typeError?.message).toContain(
      'Supported types: string, number, boolean'
    );

    // Check property error message
    const propError = diagnostics.find(
      d => d.code === 'connection-input-invalid-property'
    );
    expect(propError).toBeDefined();
    expect(propError?.message).toContain('Supported properties: description');
  });

  it('parses connection with boolean input type', () => {
    const source = `
connection messaging:
    escalation_message: "Escalating to agent"
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://AgentRoute"

    inputs:
            is_verified_user: boolean = False
                description: "Whether the user has been verified"
            enable_rich_formatting: boolean = True
                description: "Enable rich message formatting"
            conversation_count: number = 0
                description: "Number of previous conversations"
`.trimStart();

    const { diagnostics } = parseWithDiagnostics(source);
    expect(diagnostics).toHaveLength(0);

    const messaging = getConnection(source, 'messaging');
    const inputs = messaging.inputs;
    expect(isNamedMap(inputs)).toBe(true);

    if (isNamedMap(inputs)) {
      expect(inputs.has('is_verified_user')).toBe(true);
      expect(inputs.has('enable_rich_formatting')).toBe(true);
      expect(inputs.has('conversation_count')).toBe(true);

      const isVerified = inputs.get('is_verified_user') as Record<
        string,
        unknown
      >;
      expect(isVerified).toBeDefined();
      const defaultValue = isVerified.defaultValue as Record<string, unknown>;
      expect(defaultValue.value).toBe(false);

      const enableFormatting = inputs.get('enable_rich_formatting') as Record<
        string,
        unknown
      >;
      const formattingDefault = enableFormatting.defaultValue as Record<
        string,
        unknown
      >;
      expect(formattingDefault.value).toBe(true);
    }
  });
});

// ============================================================================
// Response formats validation
// ============================================================================

describe('response_formats validation', () => {
  it('errors when response_format has source only (missing description and inputs)', () => {
    const invalidSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            source: "SurfaceAction__MessagingChoices"
`.trimStart();

    const diagnostics = runLint(invalidSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    // Should have 2 errors: missing description and missing inputs
    expect(formatErrors.length).toBeGreaterThanOrEqual(2);
    const messages = formatErrors.map(e => e.message).join(' ');
    expect(messages).toContain('description');
    expect(messages).toContain('inputs');
  });

  it('allows response_format with target and inputs', () => {
    const validSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            description: "My format description"
            target: "apex://MyApexClass"
            inputs:
                field: string
`.trimStart();

    const diagnostics = runLint(validSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(formatErrors).toHaveLength(0);
  });

  it('errors when response_format has target only (missing description and inputs)', () => {
    const invalidSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            target: "apex://MyApexClass"
`.trimStart();

    const diagnostics = runLint(invalidSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    // Should have 2 errors: missing description and missing inputs
    expect(formatErrors.length).toBeGreaterThanOrEqual(2);
    const messages = formatErrors.map(e => e.message).join(' ');
    expect(messages).toContain('description');
    expect(messages).toContain('inputs');
  });

  it('allows response_format with inputs only', () => {
    const validSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            description: "My format description"
            inputs:
                field: string
`.trimStart();

    const diagnostics = runLint(validSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(formatErrors).toHaveLength(0);
  });

  it('errors when response_format has no inputs', () => {
    const invalidSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            description: "Some description"
`.trimStart();

    const diagnostics = runLint(invalidSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(formatErrors.length).toBeGreaterThan(0);
    expect(formatErrors[0].message).toContain('inputs');
  });

  it('errors for multiple response_formats missing inputs and descriptions', () => {
    const invalidSource = `
connection messaging:
    response_formats:
        format1:
            label: "Format 1"
        format2:
            label: "Format 2"
        format3:
            label: "Format 3"
            description: "Valid format"
            source: "SurfaceAction__Valid"
            inputs:
                field: string
`.trimStart();

    const diagnostics = runLint(invalidSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    // Should have errors for format1 and format2 (missing description + inputs = 4 errors total)
    // format3 is valid, so it contributes none.
    expect(formatErrors.length).toBeGreaterThanOrEqual(4);
    const errorMessages = formatErrors.map(d => d.message).join(' ');
    expect(errorMessages).toContain('description');
    expect(errorMessages).toContain('inputs');
  });

  it('allows response_format with source and inputs together', () => {
    const validSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            description: "My format description"
            source: "SurfaceAction__MessagingChoices"
            inputs:
                field: string
`.trimStart();

    const diagnostics = runLint(validSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(formatErrors).toHaveLength(0);
  });

  it('errors when response_format has source and target but no description or inputs', () => {
    const invalidSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            source: "SurfaceAction__MessagingChoices"
            target: "apex://MyApexClass"
`.trimStart();

    const diagnostics = runLint(invalidSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    // Should have 2 errors: missing description and missing inputs
    expect(formatErrors.length).toBeGreaterThanOrEqual(2);
    const messages = formatErrors.map(e => e.message).join(' ');
    expect(messages).toContain('description');
    expect(messages).toContain('inputs');
  });

  it('allows response_format with source, inputs, and target all together', () => {
    const validSource = `
connection messaging:
    response_formats:
        my_format:
            label: "My Format"
            description: "My format description"
            source: "SurfaceAction__MessagingChoices"
            target: "apex://MyApexClass"
            inputs:
                field: string
`.trimStart();

    const diagnostics = runLint(validSource);
    const formatErrors = diagnostics.filter(
      d => d.code === 'missing-required-field'
    );
    expect(formatErrors).toHaveLength(0);
  });

  it('accepts reasoning.response_actions binding names in @response_actions references', () => {
    const source = `
connection messaging:
    reasoning:
        response_actions:
            penguins: @response_formats.penguins_2

        instructions: ->
            | Use {!@response_actions.penguins} when discussing penguins

    response_formats:
        penguins_2:
            label: "Penguin Format"
            source: "SurfaceAction__Penguins"
`.trimStart();

    const diagnostics = runLint(source);
    const refErrors = diagnostics.filter(d =>
      d.message.includes('is not defined in response_actions')
    );
    expect(refErrors).toHaveLength(0);
  });

  it('suggests reasoning.response_actions aliases when @response_actions reference is invalid', () => {
    const source = `
connection messaging:
    reasoning:
        response_actions:
            my_choice: @response_formats.messaging_choices

        instructions: |
            Use {!@response_actions.my_wrong_choice}

    response_formats:
        messaging_choices:
            label: "Choices"
            source: "SurfaceAction__Choices"
`.trimStart();

    const diagnostics = runLint(source);
    const refError = diagnostics.find(d =>
      d.message.includes("'my_wrong_choice' is not defined in response_actions")
    );
    expect(refError).toBeDefined();
    // Error is generated for invalid reference
    expect(refError?.message).toContain('my_wrong_choice');
  });
});

// ============================================================================
// escalation_message template interpolation
// ============================================================================

describe('escalation_message template interpolation', () => {
  it('parses pipe template in escalation_message as TemplateExpression', () => {
    const source = `
connection messaging:
    escalation_message: |
        Transferring {!@inputs.agent_name} to support
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route"
    inputs:
        agent_name: string = "Support"
            description: "Agent name"
`.trimStart();

    const messaging = getConnection(source, 'messaging');
    const msg = messaging.escalation_message as Record<string, unknown>;
    expect(msg.__kind).toBe('TemplateExpression');
  });

  it('produces no diagnostics for valid @inputs reference in escalation_message', () => {
    const source = `
connection messaging:
    escalation_message: |
        Transferring {!@inputs.agent_name} to support
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route"
    inputs:
        agent_name: string = "Support"
            description: "Agent name"
`.trimStart();

    const diagnostics = runLint(source);
    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors).toHaveLength(0);
  });

  it('produces no diagnostics for valid @variables reference in escalation_message', () => {
    const source = `
variables:
    customer_name: mutable string

connection telephony:
    escalation_message: |
        Connecting {!@variables.customer_name} to support
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route"
`.trimStart();

    const diagnostics = runLint(source);
    const refErrors = diagnostics.filter(d => d.code === 'undefined-reference');
    expect(refErrors).toHaveLength(0);
  });

  it('produces undefined-reference diagnostic for unknown @variables in escalation_message', () => {
    const source = `
variables:
    customer_name: mutable string

connection telephony:
    escalation_message: |
        Connecting {!@variables.nonexistent_var} to support
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route"
`.trimStart();

    const diagnostics = runLint(source);
    const refError = diagnostics.find(
      d =>
        d.code === 'undefined-reference' &&
        d.message.includes('nonexistent_var')
    );
    expect(refError).toBeDefined();
  });

  it('roundtrips escalation_message with pipe template', () => {
    const source = `
connection messaging:
    escalation_message: |
        Transferring {!@inputs.agent_name} to support
    outbound_route_type: "OmniChannelFlow"
    outbound_route_name: "flow://Route"
    inputs:
        agent_name: string = "Support"
            description: "Agent name"
`.trimStart();

    const ast = parseDocument(source);
    const emitted = emitDocument(ast);
    expect(emitted).toContain('{!@inputs.agent_name}');
  });
});

describe('connection names', () => {
  function nameWarnings(...names: string[]): Diagnostic[] {
    const source = names
      .map(name => `connection ${name}:\n    label: "${name}"\n`)
      .join('\n');
    const engine = new LintEngine({ passes: defaultRules() });
    return engine
      .run(parseDocument(source), testSchemaCtx)
      .diagnostics.filter(d => d.code === 'connection-duplicate-name');
  }

  it('warns on a name that differs only in case', () => {
    const warnings = nameWarnings('Voice', 'voice');

    expect(warnings.map(d => d.message)).toEqual([
      "Connection 'voice' duplicates 'Voice': connection names that differ only in case or '_' count as the same name.",
    ]);
    // Points at the second connection header, `connection voice` on line 3 (0-based).
    expect(warnings[0].range).toEqual({
      start: { line: 3, character: 0 },
      end: { line: 3, character: 16 },
    });
  });

  it('warns on a name with the _ moved', () => {
    const warnings = nameWarnings('custom_connection2', 'customconnection_2');

    expect(warnings.map(d => d.message)).toEqual([
      "Connection 'customconnection_2' duplicates 'custom_connection2': connection names that differ only in case or '_' count as the same name.",
    ]);
  });

  it('compares every later duplicate with the first', () => {
    const warnings = nameWarnings('web_chat', 'webchat', 'Web_Chat');

    expect(warnings.map(d => d.message)).toEqual([
      expect.stringContaining("'webchat' duplicates 'web_chat'"),
      expect.stringContaining("'Web_Chat' duplicates 'web_chat'"),
    ]);
  });

  it('does not warn on distinct names', () => {
    expect(nameWarnings('messaging', 'service_email', 'voice')).toEqual([]);
  });

  it('leaves identical names to duplicate-key', () => {
    expect(nameWarnings('web_chat', 'web_chat')).toEqual([]);
  });
});

describe('conditional additional_system_instructions', () => {
  it('round-trips the procedure form with comments and else-if chains', () => {
    const source = `
connection service_email:
    additional_system_instructions: ->
        # Lead comment.
        | Always confirm identity.
        if @variables.verified: # Trailing comment.
            # Branch comment.
            | Verified guidance.
        else if @variables.tier == "gold":
            | Gold guidance.
        else:
            | Unverified guidance.
`.trimStart();

    expect(emitDocument(parseDocument(source))).toBe(source.trimEnd());
  });

  /** Returns the lint codes for `source`, ignoring unused-variable warnings. */
  function lintCodes(source: string): Diagnostic['code'][] {
    const engine = new LintEngine({ passes: defaultRules() });
    return engine
      .run(parseDocument(source), testSchemaCtx)
      .diagnostics.map(d => d.code)
      .filter(code => code !== 'unused-variable');
  }

  it('accepts variables and system variables in an if, and reports inputs', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    inputs:
        case_id: string
            description: "Case"
    additional_system_instructions: ->
        if @variables.verified:
            | On {!@system_variables.current_modality}, case {!@inputs.case_id}.
`;

    expect(lintCodes(source)).toEqual([
      'conditional-connection-instructions-input',
    ]);
  });

  it('reports inputs in conditions and in lines outside the if', () => {
    const source = `
connection service_email:
    inputs:
        case_id: string
            description: "Case"
    additional_system_instructions: ->
        | Case {!@connection.service_email.inputs.case_id}.
        if @inputs.case_id == "a":
            | Case A.
`;

    expect(lintCodes(source)).toEqual([
      'conditional-connection-instructions-input',
      'conditional-connection-instructions-input',
    ]);
  });

  it('accepts inputs in static text', () => {
    const source = `
connection service_email:
    inputs:
        case_id: string
            description: "Case"
    additional_system_instructions: |
        Case {!@inputs.case_id}.
`;

    expect(lintCodes(source)).toEqual([]);
  });

  // Each test below matches what the same text reports under system.instructions.
  it('reports @outputs in an if', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    additional_system_instructions: ->
        if @variables.verified:
            | {!@outputs.x}
`;

    expect(lintCodes(source)).toEqual(['instruction-output-reference']);
  });

  it('reports @outputs in static text', () => {
    const source = `
connection service_email:
    additional_system_instructions: |
        {!@outputs.x}
`;

    expect(lintCodes(source)).toEqual(['instruction-output-reference']);
  });

  it('reports an undefined variable in an if', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    additional_system_instructions: ->
        if @variables.nope:
            | Text.
`;

    expect(lintCodes(source)).toEqual(['undefined-reference']);
  });

  it('reports a nested if', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    additional_system_instructions: ->
        if @variables.verified:
            if @variables.verified:
                | Text.
`;

    expect(lintCodes(source)).toEqual(['unsupported-nested-if']);
  });

  it('reports set, run, and transition statements', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    additional_system_instructions: ->
        if @variables.verified:
            set @variables.verified = False
            run @actions.lookup
            transition to @subagent.main

start_agent main:
    description: "Main"
`;

    // A connection has no actions of its own, so `@actions.lookup` is also
    // undefined.
    expect(lintCodes(source)).toEqual([
      'unsupported-system-instruction-statement',
      'unsupported-system-instruction-statement',
      'undefined-reference',
      'unsupported-system-instruction-statement',
    ]);
  });

  it('reports a reference without ! in an if', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    additional_system_instructions: ->
        if @variables.verified:
            | Verified: {@variables.verified}
`;

    expect(lintCodes(source)).toEqual(['instruction-template-syntax']);
  });

  it('reports a reference without ! in static text', () => {
    const source = `
variables:
    verified: mutable boolean = False

connection service_email:
    additional_system_instructions: |
        Verified: {@variables.verified}
`;

    expect(lintCodes(source)).toEqual(['instruction-template-syntax']);
  });
});

describe('deprecated connection inputs', () => {
  // engine.run already returns node-attached lint diagnostics, so don't merge
  // collectDiagnostics() here (that would count each warning twice).
  const deprecatedInputWarnings = (source: string) =>
    new LintEngine({ passes: defaultRules() })
      .run(parseDocument(source), testSchemaCtx)
      .diagnostics.filter(d => d.code === 'deprecated-connection-input');

  const DEPRECATED_MESSAGE =
    'The auto_hangup input is deprecated and will be removed in a future release. Auto-Hangup is on by default, so remove it from your agent script.';

  it('warns on telephony auto_hangup = True', () => {
    const warnings = deprecatedInputWarnings(
      `
connection telephony:
    label: "Telephony"
    inputs:
        auto_hangup: boolean = True
            description: "Automatically hang up the call."
`.trimStart()
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toBe(DEPRECATED_MESSAGE);
    expect(warnings[0].tags).toEqual([DiagnosticTag.Deprecated]);
    expect(warnings[0].range.start.line).toBe(3);
  });

  it('warns on telephony auto_hangup = False', () => {
    const warnings = deprecatedInputWarnings(
      `
connection telephony:
    label: "Telephony"
    inputs:
        auto_hangup: boolean = False
`.trimStart()
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(warnings[0].message).toBe(DEPRECATED_MESSAGE);
  });

  it('warns on telephony auto_hangup without a default value', () => {
    const warnings = deprecatedInputWarnings(
      `
connection telephony:
    label: "Telephony"
    inputs:
        auto_hangup: boolean
`.trimStart()
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toBe(DEPRECATED_MESSAGE);
  });

  it('matches the input name case-insensitively', () => {
    const warnings = deprecatedInputWarnings(
      `
connection telephony:
    label: "Telephony"
    inputs:
        AUTO_HANGUP: boolean = True
`.trimStart()
    );
    expect(warnings).toHaveLength(1);
  });

  it('allows other telephony inputs', () => {
    const warnings = deprecatedInputWarnings(
      `
connection telephony:
    label: "Telephony"
    inputs:
        greeting: string = "hello"
            description: "A greeting"
`.trimStart()
    );
    expect(warnings).toHaveLength(0);
  });

  it('does not flag auto_hangup on other connection types', () => {
    const warnings = deprecatedInputWarnings(
      `
connection service_email:
    label: "Email"
    inputs:
        auto_hangup: boolean = True
`.trimStart()
    );
    expect(warnings).toHaveLength(0);
  });

  const lintDiagnostics = (source: string) =>
    new LintEngine({ passes: defaultRules() }).run(
      parseDocument(source),
      testSchemaCtx
    ).diagnostics;

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'ignores telephony input named %s (no inherited-property lookup)',
    name => {
      const diagnostics = lintDiagnostics(
        `
connection telephony:
    label: "Telephony"
    inputs:
        ${name}: boolean = True
`.trimStart()
      );
      expect(
        diagnostics.filter(d => d.code === 'deprecated-connection-input')
      ).toHaveLength(0);
      expect(
        diagnostics.filter(d => d.code === 'lint-pass-error')
      ).toHaveLength(0);
    }
  );
});
