/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Tests for the `collect` language construct.
 *
 * `collect` gathers one or more variables from the user, one field at a time,
 * resuming the subagent across turns (via an end-turn-first self-handoff) until
 * every collected field is filled.
 */
import { describe, it, expect } from 'vitest';
import { parse } from '@agentscript/parser';
import { Dialect, emitDocument } from '@agentscript/language';
import { AgentforceSchema } from '@agentscript/agentforce-dialect';
import { compile } from '../src/compile.js';
import { parseSource, parseFixture, isActionTool } from './test-utils.js';
import {
  NEXT_TOPIC_VARIABLE,
  EMPTY_TOPIC_VALUE,
  STATE_UPDATE_ACTION,
} from '../src/constants.js';
import { DiagnosticSeverity } from '../src/diagnostics.js';
import { isHandOffAction } from '../src/types.js';
import type { SubAgentNode, Tool, Action } from '../src/types.js';

const SCRIPT = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_address_line1: mutable string
        description: "Street address line 1."
    patient_city: mutable string
        description: "Town or city."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            | Route the user.
        actions:
            go_to_intake: @utils.transition to @subagent.patient_intake
                description: "Go to intake."

subagent patient_intake:
    description: "Gather address line 1 and city."
    reasoning:
        instructions: ->
            ask for @variables.patient_address_line1
                instructions: "Please provide the first line of your address."

            ask for @variables.patient_city
                instructions: "Please provide your town or city."
`;

function intakeNode(): SubAgentNode {
  const { output } = compile(parseSource(SCRIPT));
  return output.agent_version.nodes.find(
    n => n.developer_name === 'patient_intake'
  ) as SubAgentNode;
}

// Suppression variant: the builder authored their OWN trailing completion line
// (a `| prose` template) AFTER the last collect. The compiler must respect it
// and NOT inject the deterministic completion handoff.
const SCRIPT_SUPPRESSION = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_address_line1: mutable string
        description: "Street address line 1."
    patient_city: mutable string
        description: "Town or city."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            | Route the user.
        actions:
            go_to_intake: @utils.transition to @subagent.patient_intake
                description: "Go to intake."

subagent patient_intake:
    description: "Gather address line 1 and city."
    reasoning:
        instructions: ->
            ask for @variables.patient_address_line1
                instructions: "Please provide the first line of your address."

            ask for @variables.patient_city
                instructions: "Please provide your town or city."

            | Thank you, your intake is complete. We will be in touch shortly.
`;

// Three-field variant to exercise the right-associated parenthesization the
// runtime evaluator requires for 3+ operand conditions.
const SCRIPT_THREE_FIELDS = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_address_line1: mutable string
        description: "Street address line 1."
    patient_city: mutable string
        description: "Town or city."
    patient_email: mutable string
        description: "Email."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            | Route the user.
        actions:
            go_to_intake: @utils.transition to @subagent.patient_intake
                description: "Go to intake."

subagent patient_intake:
    description: "Gather address line 1, city, and email."
    reasoning:
        instructions: ->
            ask for @variables.patient_address_line1
                instructions: "Please provide the first line of your address."

            ask for @variables.patient_city
                instructions: "Please provide your town or city."

            ask for @variables.patient_email
                instructions: "Please provide your email address."
`;

function intakeNodeThreeFields(): SubAgentNode {
  const { output } = compile(parseSource(SCRIPT_THREE_FIELDS));
  return output.agent_version.nodes.find(
    n => n.developer_name === 'patient_intake'
  ) as SubAgentNode;
}

// Branching variant: a top-level collect followed by two sibling if-wrapped
// collects (email/phone). Exercises collect-inside-if, branch convergence in
// the gather guards + resume gate, and the union capture binding.
const SCRIPT_BRANCHING = `
config:
    agent_name: "CommsBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    communication_preference: mutable string
        description: "email or phone."
    contact_email: mutable string
        description: "Email."
    contact_phone: mutable string
        description: "Phone."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            | Route the user.
        actions:
            go_to_intake: @utils.transition to @subagent.comms_intake
                description: "Go to intake."

subagent comms_intake:
    description: "Collect comms preference, then branch to email or phone."
    reasoning:
        instructions: ->
            ask for @variables.communication_preference
                instructions: "How would you like us to contact you — email or phone?"

            if @variables.communication_preference == "email":
                ask for @variables.contact_email
                    instructions: "What is your email address?"

            if @variables.communication_preference == "phone":
                ask for @variables.contact_phone
                    instructions: "What is your phone number?"
`;

function commsIntakeNode(): {
  node: SubAgentNode;
  diagnostics: ReturnType<typeof compile>['diagnostics'];
} {
  const { output, diagnostics } = compile(parseSource(SCRIPT_BRANCHING));
  const node = output.agent_version.nodes.find(
    n => n.developer_name === 'comms_intake'
  ) as SubAgentNode;
  return { node, diagnostics };
}

// Compiled `enabled` conditions are always strings when present (the
// generated type widens the field to `unknown` since it's shared with
// authored expressions that can be int/bool/float literals). Narrow it back
// down for the lifecycle-hook actions under test here.
function enabledAsString(a: { enabled?: unknown }): string | undefined {
  return typeof a.enabled === 'string' ? a.enabled : undefined;
}

type BriAction = NonNullable<
  SubAgentNode['before_reasoning_iteration']
>[number];

function gatherActionFor(node: SubAgentNode, needle: string): BriAction {
  const bri = node.before_reasoning_iteration!;
  const match = bri.filter(
    a =>
      Array.isArray(a.state_updates) &&
      a.state_updates.some(su =>
        Object.values(su).some(v => typeof v === 'string' && v.includes(needle))
      )
  );
  expect(match.length).toBe(1);
  return match[0];
}

describe('collect lowering', () => {
  it('compiles without errors and treats collect as procedural (BRI present)', () => {
    const { output, diagnostics } = compile(parseSource(SCRIPT));
    const errors = diagnostics.filter(
      d => d.severity === DiagnosticSeverity.Error
    );
    expect(errors).toEqual([]);

    const node = output.agent_version.nodes.find(
      n => n.developer_name === 'patient_intake'
    ) as SubAgentNode;
    expect(node.before_reasoning_iteration).toBeDefined();
    expect(node.before_reasoning_iteration!.length).toBeGreaterThan(0);
  });

  it('emits a chained gather instruction per collect, gated on is None/is not None', () => {
    const node = intakeNode();
    const bri = node.before_reasoning_iteration!;

    const gatherActions = bri.filter(
      a =>
        Array.isArray(a.state_updates) &&
        a.state_updates.some(su =>
          Object.values(su).some(
            v => typeof v === 'string' && v.includes('Please provide')
          )
        )
    );
    expect(gatherActions.length).toBe(2);

    // First field: gated only on itself being None.
    const first = gatherActions[0];
    expect(first.enabled).toContain('state.patient_address_line1 is None');
    expect(first.enabled).not.toContain('patient_city');

    // Second field: gated on first being filled AND itself being None.
    const second = gatherActions[1];
    expect(second.enabled).toContain('state.patient_address_line1 is not None');
    expect(second.enabled).toContain('state.patient_city is None');
  });

  it('carries a `|` pipe multi-line instruction into the gather prose', () => {
    // Regression: a `collect` whose `instructions:` is a `|` pipe template
    // (rather than a quoted string), including a blank line, must reach the
    // gather prose. Previously collectInstructionsText only handled StringLiteral
    // and returned '' for a TemplateExpression, producing empty gather prose.
    const script = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_city: mutable string
        description: "Town or city."

subagent patient_intake:
    description: "Gather city."
    reasoning:
        instructions: ->
            ask for @variables.patient_city
                instructions: |
                    Please provide your town or city.

                    We need this to route your request.
`;
    const { output } = compile(parseSource(script));
    const node = output.agent_version.nodes.find(
      n => n.developer_name === 'patient_intake'
    ) as SubAgentNode;
    const text = JSON.stringify(node.before_reasoning_iteration);
    expect(text).toContain('Please provide your town or city.');
    expect(text).toContain('We need this to route your request.');
    // Guidance, not verbatim: the removed `message:` field forced the LLM to
    // reproduce the text ("Use exactly this message: …"); `instructions:` must not.
    expect(text).not.toContain('Use exactly this message');
  });

  it('keeps a collect sandwiched between two `|` instructions on both sides', () => {
    // Regression (dual-parser divergence): a `collect` at the same indent as a
    // preceding `|` template — with the template's own multi-line continuation
    // dedenting back to that indent first — was dropped entirely by
    // parser-javascript. templateContinues() terminated the template on the
    // statement keywords if/else/run/set/transition but NOT `collect`, so the
    // `collect` line (and its message) was absorbed as template content and
    // never reached the compiler. Tree-sitter parsed it correctly, hiding the
    // gap. This mirrors the reported bug: a collect between two pipe
    // instructions loses its gather prose.
    const script = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_city: mutable string
        description: "Town or city."

subagent patient_intake:
    description: "Gather city."
    reasoning:
        instructions: ->
            | Your job is to redirect the conversation to relevant
              topics politely and succinctly.
            ask for @variables.patient_city
                instructions: "Please provide your town or city."
            | After collecting, thank the user and wrap up.
`;
    const { output } = compile(parseSource(script));
    const node = output.agent_version.nodes.find(
      n => n.developer_name === 'patient_intake'
    ) as SubAgentNode;
    const text = JSON.stringify(node);
    // Both pipe instructions survive...
    expect(text).toContain('Your job is to redirect the conversation');
    expect(text).toContain('After collecting, thank the user and wrap up.');
    // ...AND the sandwiched collect's gather prose is present.
    expect(text).toContain('Please provide your town or city.');
    expect(text).toContain('call capture_patient_intake_fields with');
  });

  it('references the capture action by bare name in the gather prose', () => {
    const node = intakeNode();
    const bri = node.before_reasoning_iteration!;
    const text = JSON.stringify(bri);
    // Bare tool name, NOT the `{!@actions.X}` reference syntax: the prose is
    // injected into a dynamic instructions template the runtime does not run
    // through the action-reference resolver, so a literal `{!@actions.X}` would
    // leak to the LLM and cause the double-ask loop.
    expect(text).toContain('call capture_patient_intake_fields with');
    expect(text).not.toContain('{!@actions.capture_patient_intake_fields}');
  });

  it('emits a capture action as a reasoning tool that writes all fields', () => {
    const node = intakeNode();
    const capture = node
      .tools!.filter(isActionTool)
      .find(t => t.name === 'capture_patient_intake_fields');
    expect(capture).toBeDefined();
    expect(capture!.target).toBe(STATE_UPDATE_ACTION);
    const updatedVars = (capture!.state_updates ?? []).flatMap(su =>
      Object.keys(su)
    );
    expect(updatedVars).toContain('patient_address_line1');
    expect(updatedVars).toContain('patient_city');
    expect(capture!.llm_inputs).toEqual([
      'patient_address_line1',
      'patient_city',
    ]);
  });

  it("carries each collected variable's authored description onto the capture tool's input parameters", () => {
    // The reasoner renders input_parameters[].description into the tool's
    // function-calling parameter schema, so the variable's description steers
    // what the LLM extracts for each field (e.g. "Town or city." not the whole
    // address).
    const node = intakeNode();
    const capture = node.tools!.find(
      t => 'name' in t && t.name === 'capture_patient_intake_fields'
    ) as Tool;
    expect(capture).toBeDefined();

    const byName = new Map(
      (capture.input_parameters ?? []).map(p => [p.developer_name, p])
    );
    expect(byName.get('patient_address_line1')?.description).toBe(
      'Street address line 1.'
    );
    expect(byName.get('patient_city')?.description).toBe('Town or city.');
  });

  it('omits the capture-tool param description when the variable has no authored description', () => {
    // A variable with no `description:` gets one defaulted to its label at
    // compile time. Emitting that would just echo the label to the LLM (which
    // the reasoner already falls back to), so the param must carry no
    // description at all.
    const script = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_city: mutable string

subagent patient_intake:
    description: "Gather city."
    reasoning:
        instructions: ->
            ask for @variables.patient_city
                instructions: "Which city?"
`;
    const { output } = compile(parseSource(script));
    const node = output.agent_version.nodes.find(
      n => n.developer_name === 'patient_intake'
    ) as SubAgentNode;
    const capture = node.tools!.find(
      t => 'name' in t && t.name === 'capture_patient_intake_fields'
    ) as Tool;
    expect(capture).toBeDefined();
    const cityParam = (capture.input_parameters ?? []).find(
      p => p.developer_name === 'patient_city'
    );
    expect(cityParam).toBeDefined();
    expect(cityParam!.description).toBeUndefined();
  });

  it('emits PARTIAL-SAFE state_updates that never reference an absent result field', () => {
    // Regression guard for the one-field-per-turn capture crash: the gather
    // prompt asks for a single field per turn, so the LLM calls the capture
    // tool with ONLY that field. A plain `result.<field>` state-update then
    // raises a runtime SecurityError the moment it evaluates a field absent
    // from the partial result. Each state-update must instead be guarded so an
    // unprovided field falls back to its current state value.
    const node = intakeNode();
    const capture = node.tools!.find(
      t => 'name' in t && t.name === 'capture_patient_intake_fields'
    );
    expect(capture).toBeDefined();

    const expr = (field: string): string =>
      `result.${field} if "${field}" in result else state.${field}`;
    expect(capture!.state_updates).toEqual([
      { patient_address_line1: expr('patient_address_line1') },
      { patient_city: expr('patient_city') },
    ]);

    // No state-update may be a bare `result.<field>` (the brittle form that
    // crashed on partial results); every one must carry the `in result` guard.
    for (const su of capture!.state_updates ?? []) {
      for (const value of Object.values(su)) {
        expect(value).toContain('in result');
        expect(value).not.toMatch(/^result\.[A-Za-z_]+$/);
      }
    }
  });

  it('emits a self-targeted end-turn-first handoff gated while incomplete', () => {
    const node = intakeNode();
    const handoffs = (node.after_reasoning ?? []).filter(isHandOffAction);
    const resume = handoffs.find(h => h.target === 'patient_intake');
    expect(resume).toBeDefined();
    expect(resume!.end_turn_first).toBe(true);
    // Fires only while incomplete (at least one field still None) AND no pending
    // transition — the next_topic-EMPTY term lets the cancel tool switch OFF the
    // resume (W-23142782): once the tool sets next_topic to the router, the
    // same-node resume no longer re-arms and the turn ends on the collecting node.
    expect(resume!.enabled).toBe(
      '(state.patient_address_line1 is None or state.patient_city is None) and ' +
        'state.AgentScriptInternal_next_topic=="__EMPTY__"'
    );
    // Resets next_topic when resuming.
    expect(resume!.state_updates).toEqual([
      { [NEXT_TOPIC_VARIABLE]: EMPTY_TOPIC_VALUE },
    ]);
  });

  it('emits the resume handoff in after_reasoning, NOT after_all_tool_calls', () => {
    // Regression guard: the auto-resume handoff MUST be attached to
    // after_reasoning so it fires on no-tool-call "ask a field" turns. In the
    // runtime react graph, a turn where the LLM calls no tool goes
    // tool_planner -> after_reasoning, bypassing after_all_tool_calls; emitting
    // the handoff in after_all_tool_calls means it never fires on ask-turns,
    // the turn does not suspend, and the runtime resets to the router.
    const node = intakeNode();
    const afterReasoningSelfHandoffs = (node.after_reasoning ?? []).filter(
      a => isHandOffAction(a) && a.target === 'patient_intake'
    );
    expect(afterReasoningSelfHandoffs.length).toBe(1);

    const afterAllToolCallsSelfHandoffs = (
      node.after_all_tool_calls ?? []
    ).filter(a => isHandOffAction(a) && a.target === 'patient_intake');
    expect(afterAllToolCallsSelfHandoffs).toEqual([]);
  });

  it('does NOT emit ANY handoff to the router from a collect node (no double goodbye)', () => {
    // The deployed HTA reasoner transitions to a different-node handoff target
    // in the SAME turn (it ignores end_turn_first), so ANY handoff back to the
    // router re-runs the router's instruction injection and emits a SECOND
    // closing message — the double goodbye. This covers both the completion path
    // (handoff dropped in W-22865019) and the change-of-intent / cancel path
    // (handoff dropped in W-23142782, superseding the no-op end_turn_first fix in
    // bbb0d6cf). Routing back to the router happens on the user's NEXT message
    // via reset_to_initial_node, not via a handoff. The only handoff a collect
    // node emits is the same-node resume.
    const node = intakeNode();
    const routerHandoffs = (node.after_reasoning ?? []).filter(
      a => isHandOffAction(a) && a.target === 'router'
    );
    expect(routerHandoffs).toEqual([]);
  });

  it('emits ONLY the incomplete->self resume handoff in after_reasoning', () => {
    const node = intakeNode();
    const handoffs = (node.after_reasoning ?? []).filter(isHandOffAction);
    // Exactly one handoff: the same-node resume (suspends, end_turn_first). No
    // cancel handoff (W-23142782) — the cancel tool's next_topic write gates the
    // resume off so the cancel turn ends on the collecting node with a single
    // acknowledgement, and reset_to_initial_node re-routes on the next message.
    expect(handoffs.length).toBe(1);
    const resume = handoffs[0];
    expect(resume.target).toBe('patient_intake');
    expect(resume.end_turn_first).toBe(true);
  });

  it('round-trips collect source through parse + emitDocument', () => {
    const src = `subagent intake:
   reasoning:
      instructions: ->
         ask for @variables.patient_city
            instructions: "Please provide your town or city."
`;
    const { rootNode: root } = parse(src);
    const mappingNode =
      root.namedChildren.find(n => n.type === 'mapping') ?? root;
    const dialect = new Dialect();
    const { value } = dialect.parse(mappingNode, AgentforceSchema);
    const emitted = emitDocument(
      value as Record<string, unknown>,
      AgentforceSchema
    );
    expect(emitted).toContain('ask for @variables.patient_city');
    expect(emitted).not.toContain('ask for @variables.patient_city:');
    expect(emitted).toContain(
      'instructions: "Please provide your town or city."'
    );
  });

  it('right-associates the resume handoff condition for 3+ fields', () => {
    const node = intakeNodeThreeFields();
    const handoffs = (node.after_reasoning ?? []).filter(isHandOffAction);
    const resume = handoffs.find(h => h.target === 'patient_intake');
    expect(resume).toBeDefined();
    // Right-associated incomplete condition `A or (B or C)` — explicit parens
    // for 3+ operands, matching the only existing 3-operand golden condition
    // (pronto) — then conjoined with the next_topic-EMPTY mutual-exclusion term
    // (W-23142782).
    expect(resume!.enabled).toBe(
      '(state.patient_address_line1 is None or (state.patient_city is None or state.patient_email is None)) and ' +
        'state.AgentScriptInternal_next_topic=="__EMPTY__"'
    );
  });

  it('right-associates the third gather guard for 3+ fields', () => {
    const node = intakeNodeThreeFields();
    const bri = node.before_reasoning_iteration!;
    const gatherActions = bri.filter(
      a =>
        Array.isArray(a.state_updates) &&
        a.state_updates.some(su =>
          Object.values(su).some(
            v => typeof v === 'string' && v.includes('email address')
          )
        )
    );
    expect(gatherActions.length).toBe(1);
    // Third field guard: two `is not None` priors AND this field `is None`,
    // right-associated to `A and (B and C)`.
    expect(gatherActions[0].enabled).toBe(
      'state.patient_address_line1 is not None and (state.patient_city is not None and state.patient_email is None)'
    );
  });

  it('compiles collect-inside-if with NO unsupported warning', () => {
    const { diagnostics } = commsIntakeNode();
    const warnings = diagnostics.filter(
      d =>
        typeof d.message === 'string' &&
        d.message.includes('ask for') &&
        d.code !== 'ask-for-beta-services'
    );
    expect(warnings).toEqual([]);
  });

  it('unions top-level AND nested collect targets into the capture tool', () => {
    const { node } = commsIntakeNode();
    const capture = node
      .tools!.filter(isActionTool)
      .find(t => t.name === 'capture_comms_intake_fields');
    expect(capture).toBeDefined();
    expect(capture!.llm_inputs).toEqual([
      'communication_preference',
      'contact_email',
      'contact_phone',
    ]);
    const updatedVars = (capture!.state_updates ?? []).flatMap(su =>
      Object.keys(su)
    );
    expect(updatedVars).toEqual([
      'communication_preference',
      'contact_email',
      'contact_phone',
    ]);
  });

  it('ANDs the wrapping if predicate into a nested collect gather guard', () => {
    const { node } = commsIntakeNode();
    const emailGather = gatherActionFor(node, 'email address');
    // Wrapping if predicate (stored in the runtime condition variable) AND-ed
    // with the prior-step complete guard AND this field still None.
    expect(enabledAsString(emailGather)).toBe(
      '(state.AgentScriptInternal_condition_1) and ' +
        '(state.communication_preference is not None and state.contact_email is None)'
    );
  });

  it('branch convergence: a sibling branch does not gate on its sibling', () => {
    const { node } = commsIntakeNode();
    const phoneGather = gatherActionFor(node, 'phone number');
    // phone's prior guard is the step BEFORE the branch group
    // (communication_preference), NOT its mutually-exclusive sibling email.
    expect(enabledAsString(phoneGather)).toContain(
      'state.communication_preference is not None'
    );
    expect(enabledAsString(phoneGather)).not.toContain('contact_email');
    expect(enabledAsString(phoneGather)).toBe(
      '(state.AgentScriptInternal_condition_1) and ' +
        '(state.communication_preference is not None and state.contact_phone is None)'
    );
  });

  it('resume gate OR-converges branch siblings into one branch step', () => {
    const { node } = commsIntakeNode();
    const handoffs = (node.after_reasoning ?? []).filter(isHandOffAction);
    const resume = handoffs.find(h => h.target === 'comms_intake');
    expect(resume).toBeDefined();
    // Incomplete while: the preference step is unfilled OR the branch step is
    // unfilled (the branch step needs ALL siblings unfilled to count incomplete),
    // then conjoined with the next_topic-EMPTY mutual-exclusion term so a
    // mid-gather cancel is not overridden by the resume (W-23142782).
    expect(resume!.enabled).toBe(
      '(state.communication_preference is None or ' +
        '(state.contact_email is None and state.contact_phone is None)) and ' +
        'state.AgentScriptInternal_next_topic=="__EMPTY__"'
    );
  });

  it('sets focus_prompt to the agent-instructions state var for a collect-only subagent', () => {
    // A subagent whose instructions contain ONLY `collect` statements (no
    // `| prose`) must still surface the gathered instructions to the LLM via
    // focus_prompt — otherwise the accumulated gather prose in
    // AgentScriptInternal_agent_instructions is never shown and the LLM
    // hallucinates fields. Regression guard for the collect-only focus_prompt bug.
    const node = intakeNode();
    expect(node.focus_prompt).toBe(
      '{{state.AgentScriptInternal_agent_instructions}}'
    );
  });

  it('sets focus_prompt for a collect-inside-if-only subagent', () => {
    // Branching collect with no top-level `| prose` must also emit focus_prompt.
    const { node } = commsIntakeNode();
    expect(node.focus_prompt).toBe(
      '{{state.AgentScriptInternal_agent_instructions}}'
    );
  });

  const COMPLETION_MESSAGE =
    'All required details have been captured. Thank the user and confirm the request is complete.';

  function completionActions(node: SubAgentNode): BriAction[] {
    const bri = node.before_reasoning_iteration ?? [];
    return bri.filter(
      a =>
        Array.isArray(a.state_updates) &&
        a.state_updates.some(su =>
          Object.values(su).some(
            v => typeof v === 'string' && v.includes(COMPLETION_MESSAGE)
          )
        )
    );
  }

  it('no longer injects a completion-MESSAGE BRI action (linear)', () => {
    // The product decision: the compiler must NOT inject conversational content
    // on completion. The completion-message BRI action is replaced by a
    // deterministic completion handoff (see the after_reasoning tests).
    const node = intakeNodeThreeFields();
    expect(completionActions(node)).toEqual([]);
    // No BRI state-update anywhere should carry the old completion-message text.
    expect(JSON.stringify(node.before_reasoning_iteration)).not.toContain(
      COMPLETION_MESSAGE
    );
  });

  it('no longer injects a completion-MESSAGE BRI action (branching)', () => {
    const { node } = commsIntakeNode();
    expect(completionActions(node)).toEqual([]);
    expect(JSON.stringify(node.before_reasoning_iteration)).not.toContain(
      COMPLETION_MESSAGE
    );
  });

  it('does NOT emit ANY router handoff for branching collects (no double goodbye)', () => {
    const { node } = commsIntakeNode();
    const handoffs = (node.after_reasoning ?? []).filter(isHandOffAction);
    // Exactly one handoff: the incomplete->self resume. No router handoff on
    // either the completion path (W-22865019) or the change-of-intent path
    // (W-23142782) — the cancel tool's next_topic write gates the resume off and
    // the turn ends on the collecting node, with reset_to_initial_node routing
    // the next message back to the router.
    expect(handoffs.length).toBe(1);
    expect(handoffs[0].target).toBe('comms_intake');
    const routerHandoffs = handoffs.filter(h => h.target === 'router');
    expect(routerHandoffs).toEqual([]);
  });

  it('SUPPRESSION: does NOT inject a completion handoff when the builder authored trailing content', () => {
    // A non-collect statement (here a `| prose` template) after the last collect
    // signals the builder owns the completion; respect it and suppress the
    // injected completion handoff. The resume handoff is still emitted.
    const node = (() => {
      const { output } = compile(parseSource(SCRIPT_SUPPRESSION));
      return output.agent_version.nodes.find(
        n => n.developer_name === 'patient_intake'
      ) as SubAgentNode;
    })();
    const handoffs = (node.after_reasoning ?? []).filter(isHandOffAction);
    // Resume handoff (incomplete->self) still present...
    expect(handoffs.some(h => h.target === 'patient_intake')).toBe(true);
    // ...and there is NO router handoff at all. Trailing content suppresses the
    // COMPLETION instruction, and the change-of-intent path (W-23142782) never
    // emitted a handoff — it relies on the cancel tool gating off the resume.
    const routerHandoffs = handoffs.filter(h => h.target === 'router');
    expect(routerHandoffs).toEqual([]);
  });

  it('does not emit a completion handoff for subagents without collect', () => {
    const { output } = compile(parseSource(SCRIPT));
    const router = output.agent_version.nodes.find(
      n => n.developer_name === 'router'
    ) as SubAgentNode;
    const completionHandoffs = (router.after_reasoning ?? []).filter(
      a => isHandOffAction(a) && a.target === 'router'
    );
    expect(completionHandoffs).toEqual([]);
    expect(completionActions(router)).toEqual([]);
  });

  const STOP_INSTRUCTION =
    'All required details are collected. Do not ask for anything further.';

  function stopInstructionActions(node: SubAgentNode): BriAction[] {
    const bri = node.before_reasoning_iteration ?? [];
    return bri.filter(
      a =>
        Array.isArray(a.state_updates) &&
        a.state_updates.some(su =>
          Object.values(su).some(
            v => typeof v === 'string' && v.includes(STOP_INSTRUCTION)
          )
        )
    );
  }

  it('injects a terminal STOP instruction gated on the complete condition (W-23142779)', () => {
    // Regression guard: on the completion turn the BRI reset empties the
    // agent-instructions variable and no gather prompt is appended (every field
    // is filled), leaving the LLM with no instruction and causing it to
    // hallucinate field values. A gated stop-instruction must re-assert that
    // everything is collected, enabled ONLY on the complete condition.
    const node = intakeNode();
    const stops = stopInstructionActions(node);
    expect(stops.length).toBe(1);
    expect(enabledAsString(stops[0])).toBe(
      'state.patient_address_line1 is not None and state.patient_city is not None'
    );
  });

  it('terminal STOP instruction gate is the complete condition (complement of the resume gate)', () => {
    // The stop instruction fires on the complete turn — gated on
    // buildCompleteCondition, the exact complement of the resume handoff's
    // incomplete gate.
    const node = intakeNode();
    const resume = (node.after_reasoning ?? []).find(
      a => isHandOffAction(a) && a.target === 'patient_intake'
    );
    const stops = stopInstructionActions(node);
    expect(resume).toBeDefined();
    expect(stops.length).toBe(1);
    expect(enabledAsString(stops[0])).toBe(
      'state.patient_address_line1 is not None and state.patient_city is not None'
    );
    expect(enabledAsString(stops[0])).not.toBe(enabledAsString(resume!));
  });

  it('terminal STOP instruction appends to the agent-instructions var (does not overwrite)', () => {
    // It must template-append to the existing instructions, not replace them,
    // and target the state-update action like the other BRI instruction appends.
    const node = intakeNode();
    const bri = node.before_reasoning_iteration ?? [];
    const stop = bri.find(
      a =>
        Array.isArray(a.state_updates) &&
        a.state_updates.some(su =>
          Object.values(su).some(
            v => typeof v === 'string' && v.includes(STOP_INSTRUCTION)
          )
        )
    )!;
    expect(stop.target).toBe(STATE_UPDATE_ACTION);
    expect(stop.state_updates).toEqual([
      {
        AgentScriptInternal_agent_instructions: `template::{{state.AgentScriptInternal_agent_instructions}}\n${STOP_INSTRUCTION}`,
      },
    ]);
  });

  it('right-associates the terminal STOP gate for 3+ fields', () => {
    const node = intakeNodeThreeFields();
    const stops = stopInstructionActions(node);
    expect(stops.length).toBe(1);
    expect(enabledAsString(stops[0])).toBe(
      'state.patient_address_line1 is not None and (state.patient_city is not None and state.patient_email is not None)'
    );
  });

  it('terminal STOP instruction is SUPPRESSED when the builder authored trailing content', () => {
    const node = (() => {
      const { output } = compile(parseSource(SCRIPT_SUPPRESSION));
      return output.agent_version.nodes.find(
        n => n.developer_name === 'patient_intake'
      ) as SubAgentNode;
    })();
    expect(stopInstructionActions(node)).toEqual([]);
  });

  it('does not emit a terminal STOP instruction for subagents without collect', () => {
    const { output } = compile(parseSource(SCRIPT));
    const router = output.agent_version.nodes.find(
      n => n.developer_name === 'router'
    ) as SubAgentNode;
    expect(stopInstructionActions(router)).toEqual([]);
  });

  it('does not emit a resume handoff for subagents without collect', () => {
    const { output } = compile(parseSource(SCRIPT));
    const router = output.agent_version.nodes.find(
      n => n.developer_name === 'router'
    ) as SubAgentNode;
    const selfHandoffs = [
      ...(router.after_all_tool_calls ?? []),
      ...(router.after_reasoning ?? []),
    ].filter(a => isHandOffAction(a) && a.target === 'router');
    expect(selfHandoffs).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Change-of-intent / cancel mid-gather (W-23142782)
  // -------------------------------------------------------------------------

  const CANCEL_INSTRUCTION =
    'If the user changes their mind, cancels, says never mind, or asks for ' +
    'something else instead, do not ask for the next field — call ' +
    'cancel_patient_intake_collect instead.';

  function cancelTool(node: SubAgentNode): Tool | undefined {
    return node
      .tools!.filter(isActionTool)
      .find(t => t.name === 'cancel_patient_intake_collect');
  }

  function cancelInstructionActions(node: SubAgentNode): BriAction[] {
    const bri = node.before_reasoning_iteration ?? [];
    return bri.filter(
      a =>
        Array.isArray(a.state_updates) &&
        a.state_updates.some(su =>
          Object.values(su).some(
            v => typeof v === 'string' && v.includes(CANCEL_INSTRUCTION)
          )
        )
    );
  }

  it('synthesizes a cancel tool that routes back to the initial node (router)', () => {
    // The cancel tool is the change-of-intent escape hatch: a state-update
    // action modeled on @utils.transition that writes the initial node into
    // next_topic. It takes no inputs (it only flips routing), so the user's new
    // request is never captured into a collect field.
    const node = intakeNode();
    const cancel = cancelTool(node);
    expect(cancel).toBeDefined();
    expect(cancel!.target).toBe(STATE_UPDATE_ACTION);
    expect(cancel!.llm_inputs).toEqual([]);
    expect(cancel!.input_parameters).toEqual([]);
    expect(cancel!.state_updates).toEqual([
      { [NEXT_TOPIC_VARIABLE]: '"router"' },
    ]);
  });

  it('emits NO cancel handoff — the cancel tool gates off the resume instead', () => {
    // W-23142782 (superseding bbb0d6cf): the deployed HTA reasoner ignores
    // end_turn_first, so a different-node cancel handoff would transition to the
    // router in the SAME turn and emit a second closing message (double goodbye).
    // The earlier fix set end_turn_first:true on that handoff, but that flag is a
    // no-op on HTA, so the bug still reproduced live. The correct fix drops the
    // handoff entirely: the cancel tool's next_topic write gates OFF the resume
    // handoff, the turn ends on the collecting node with a single acknowledgement,
    // and reset_to_initial_node routes the user's next message back to the router.
    const node = intakeNode();
    const cancelHandoffs = (node.after_reasoning ?? []).filter(
      a => isHandOffAction(a) && a.target === 'router'
    );
    expect(cancelHandoffs).toEqual([]);
  });

  it('gates the resume handoff on next_topic EMPTY so a cancel is not overridden', () => {
    // Resume (same-node, end_turn_first) and cancel (different-node) must be
    // mutually exclusive. The resume gate is conjoined with next_topic=="__EMPTY__",
    // so once the cancel tool sets next_topic to the router the resume no longer
    // re-arms — otherwise the still-incomplete gather would trap the user again.
    const node = intakeNode();
    const resume = (node.after_reasoning ?? []).find(
      a => isHandOffAction(a) && a.target === 'patient_intake'
    );
    expect(resume).toBeDefined();
    expect(resume!.enabled).toContain(
      `state.${NEXT_TOPIC_VARIABLE}=="__EMPTY__"`
    );
  });

  it('injects a change-of-intent instruction gated on the incomplete condition', () => {
    // The instruction is enabled ONLY while the gather is incomplete — the same
    // condition that arms the resume handoff, i.e. exactly the ask turns where a
    // change-of-intent can happen — and tells the model to call the cancel tool
    // instead of asking for the next field.
    const node = intakeNode();
    const instrs = cancelInstructionActions(node);
    expect(instrs.length).toBe(1);
    expect(enabledAsString(instrs[0])).toBe(
      'state.patient_address_line1 is None or state.patient_city is None'
    );
  });

  it('change-of-intent instruction appends to the agent-instructions var (does not overwrite)', () => {
    const node = intakeNode();
    const instrs = cancelInstructionActions(node);
    expect(instrs.length).toBe(1);
    expect((instrs[0] as Action).target).toBe(STATE_UPDATE_ACTION);
    expect((instrs[0] as Action).state_updates).toEqual([
      {
        AgentScriptInternal_agent_instructions: `template::{{state.AgentScriptInternal_agent_instructions}}\n${CANCEL_INSTRUCTION}`,
      },
    ]);
  });

  it('change-of-intent instruction is NOT suppressed by builder trailing content', () => {
    // Unlike the terminal STOP instruction, the cancel instruction operates on
    // the incomplete (mid-gather) path, orthogonal to the completion-path
    // trailing-content suppression. A builder closing message must not disable
    // the user's ability to bail before the gather finishes.
    const node = (() => {
      const { output } = compile(parseSource(SCRIPT_SUPPRESSION));
      return output.agent_version.nodes.find(
        n => n.developer_name === 'patient_intake'
      ) as SubAgentNode;
    })();
    // Cancel tool present...
    expect(
      node.tools!.some(
        t => 'name' in t && t.name === 'cancel_patient_intake_collect'
      )
    ).toBe(true);
    // ...and the cancel instruction is still injected.
    expect(cancelInstructionActions(node).length).toBe(1);
  });

  it('does not synthesize a cancel tool or handoff for subagents without collect', () => {
    const { output } = compile(parseSource(SCRIPT));
    const router = output.agent_version.nodes.find(
      n => n.developer_name === 'router'
    ) as SubAgentNode;
    expect(
      router.tools!.some(t => 'name' in t && /^cancel_/.test(t.name ?? ''))
    ).toBe(false);
    const cancelHandoffs = [
      ...(router.after_all_tool_calls ?? []),
      ...(router.after_reasoning ?? []),
    ].filter(
      a =>
        isHandOffAction(a) &&
        typeof a.enabled === 'string' &&
        a.enabled.includes('=="router"')
    );
    expect(cancelHandoffs).toEqual([]);
  });
});

// A `collect` placed directly in the start_agent (the graph's initial node) is
// rejected at compile time (W-23177847). Its lowering assumes the gathering
// node is a non-initial subagent reached via a transition; in the initial node
// reset_to_initial_node would reset back into the gather every turn and there
// is no router to fall back to, trapping the user.
const SCRIPT_COLLECT_IN_START_AGENT = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_city: mutable string
        description: "Town or city."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            ask for @variables.patient_city
                instructions: "Please provide your town or city."
`;

// Two `ask for`s directly in the start_agent — each must be flagged at its own
// exact position (one error per occurrence, not just the first).
const SCRIPT_TWO_COLLECTS_IN_START_AGENT = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_city: mutable string
        description: "Town or city."
    patient_zip: mutable string
        description: "ZIP code."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            ask for @variables.patient_city
                instructions: "Please provide your town or city."
            ask for @variables.patient_zip
                instructions: "Please provide your ZIP code."
`;

describe('collect placement validation (W-23177847)', () => {
  it('rejects a collect inside start_agent with a clear, actionable error', () => {
    const { diagnostics } = compile(parseSource(SCRIPT_COLLECT_IN_START_AGENT));
    const errors = diagnostics.filter(
      d => d.severity === DiagnosticSeverity.Error
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(
      errors.some(d =>
        d.message.includes("'ask for' cannot be used in start_agent")
      )
    ).toBe(true);
  });

  it('anchors the error at the exact target range, not the whole clause', () => {
    const { diagnostics } = compile(parseSource(SCRIPT_COLLECT_IN_START_AGENT));
    const error = diagnostics.find(d =>
      d.message.includes("'ask for' cannot be used in start_agent")
    );
    expect(error).toBeDefined();
    const { start, end } = error!.range;
    // Precise: the target sits on a single line (the whole clause would span
    // the `ask for` line through the `instructions:` body), and it is not the
    // (0,0) fallback.
    expect(start.line).toBe(end.line);
    expect(start.line === 0 && start.character === 0).toBe(false);
    // Points at the `@variables.patient_city` target on the `ask for` line.
    expect(start.line).toBe(14);
    expect(start.character).toBe(20);
  });

  it('emits one error per `ask for`, each at its own line', () => {
    const { diagnostics } = compile(
      parseSource(SCRIPT_TWO_COLLECTS_IN_START_AGENT)
    );
    const errors = diagnostics.filter(d =>
      d.message.includes("'ask for' cannot be used in start_agent")
    );
    expect(errors).toHaveLength(2);
    const lines = errors.map(d => d.range.start.line).sort((a, b) => a - b);
    expect(lines[0]).not.toBe(lines[1]);
  });

  it('does not synthesize collect artifacts on the rejected start_agent node', () => {
    const { output } = compile(parseSource(SCRIPT_COLLECT_IN_START_AGENT));
    const router = output.agent_version.nodes.find(
      n => n.developer_name === 'router'
    ) as SubAgentNode;
    // No capture / cancel tool, no self-resume handoff — the construct is
    // rejected before any artifacts are emitted.
    expect(
      (router.tools ?? []).some(
        t => 'name' in t && /^(capture|cancel)_/.test(t.name ?? '')
      )
    ).toBe(false);
  });

  it('still compiles a collect inside a non-initial subagent without errors', () => {
    // Regression guard: the valid placement (SCRIPT — collect in patient_intake,
    // a subagent reached via @utils.transition) must remain error-free.
    const { diagnostics } = compile(parseSource(SCRIPT));
    const errors = diagnostics.filter(
      d => d.severity === DiagnosticSeverity.Error
    );
    expect(errors).toEqual([]);
  });
});

// Two subagents each using `collect` — the beta-services notice must still fire
// only ONCE per script (keyed by diagnostic code via ctx.infoOnce).
const SCRIPT_TWO_COLLECT_SUBAGENTS = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_address_line1: mutable string
        description: "Street address line 1."
    patient_city: mutable string
        description: "Town or city."

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            | Route the user.
        actions:
            go_to_intake: @utils.transition to @subagent.patient_intake
                description: "Go to intake."
            go_to_billing: @utils.transition to @subagent.billing_intake
                description: "Go to billing."

subagent patient_intake:
    description: "Gather address line 1."
    reasoning:
        instructions: ->
            ask for @variables.patient_address_line1
                instructions: "Please provide the first line of your address."

subagent billing_intake:
    description: "Gather city."
    reasoning:
        instructions: ->
            ask for @variables.patient_city
                instructions: "Please provide your town or city."
`;

const COLLECT_BETA_SERVICES_MESSAGE =
  "'ask for' is a pilot or beta service that is subject to the Beta Services Terms at Agreements - Salesforce.com (salesforce.com/company/legal/customer-agreements) or a written Unified Pilot Agreement if executed by Customer, and applicable terms in the Product Terms Directory (ptd.salesforce.com). Use of this pilot or beta service is at the Customer's sole discretion.";

describe('collect beta-services legal notice', () => {
  it('emits exactly ONE Information diagnostic with the exact message and code', () => {
    const { diagnostics } = compile(parseSource(SCRIPT));
    const notices = diagnostics.filter(d => d.code === 'ask-for-beta-services');
    expect(notices).toHaveLength(1);
    expect(notices[0].severity).toBe(DiagnosticSeverity.Information);
    expect(notices[0].message).toBe(COLLECT_BETA_SERVICES_MESSAGE);
  });

  it('emits the notice only ONCE across multiple subagents using collect', () => {
    const { diagnostics } = compile(parseSource(SCRIPT_TWO_COLLECT_SUBAGENTS));
    const notices = diagnostics.filter(d => d.code === 'ask-for-beta-services');
    expect(notices).toHaveLength(1);
    expect(notices[0].severity).toBe(DiagnosticSeverity.Information);
  });

  it('emits NO notice for a script that does not use collect', () => {
    const { diagnostics } = compile(parseFixture('001_loan_origination.agent'));
    const notices = diagnostics.filter(d => d.code === 'ask-for-beta-services');
    expect(notices).toHaveLength(0);
  });

  it('anchors the notice at the start of the file (script-wide notice)', () => {
    const { diagnostics } = compile(parseSource(SCRIPT));
    const notice = diagnostics.find(d => d.code === 'ask-for-beta-services');
    expect(notice).toBeDefined();
    expect(notice!.range).toEqual({
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    });
  });
});

// A multi-variable `ask for` is only supported in a workflow step. In a
// subagent's reasoning.instructions it is rejected rather than lowered.
describe('multi-variable ask for in a subagent', () => {
  const source = `
config:
    agent_name: "CollectBot"
    agent_type: "AgentforceServiceAgent"
    default_agent_user: "test@example.com"

variables:
    patient_address_line1: mutable string
    patient_city: mutable string

start_agent router:
    description: "Router"
    reasoning:
        instructions: ->
            | Route the user.
        actions:
            go_to_intake: @utils.transition to @subagent.intake
                description: "Go to intake."

subagent intake:
    description: "Gather the address."
    reasoning:
        instructions: ->
            ask for @variables.patient_address_line1, @variables.patient_city
                instructions: "Take the street address and city together."
`;

  it('reports one error at the second variable', () => {
    const { diagnostics } = compile(parseSource(source));
    const errors = diagnostics.filter(
      d => d.code === 'collect-multiple-targets-not-supported'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
    expect(errors[0].message).toBe(
      "'ask for' with more than one variable is only supported in a workflow step."
    );
    // The second target follows 12 spaces of indent, `ask for ` and
    // `@variables.patient_address_line1, `.
    expect(errors[0].range?.start).toEqual({ line: 23, character: 54 });
  });
});
