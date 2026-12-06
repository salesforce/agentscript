/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, expect } from 'vitest';
import { parseAndLintSource } from './test-utils.js';

describe('handoff rules', () => {
  function lint(text: string) {
    const { diagnostics } = parseAndLintSource(text);
    expect(diagnostics.filter(d => d.source === 'parser')).toEqual([]);
    return diagnostics;
  }

  it('accepts a complete handoff flow without diagnostics', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.Reviewer_Agent
  message: a2a.message({role: "ROLE_USER", parts: [a2a.textPart("Review this request")]})
  http_headers: {"X-Request-ID": "review"}
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toEqual([]);
  });

  it('diagnoses missing target', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  message: a2a.message({role: "ROLE_USER", parts: [a2a.textPart("Review this request")]})
  http_headers: {"X-Request-ID": "review"}
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toContainEqual(
      expect.objectContaining({ code: 'missing-required-field', severity: 1 })
    );
  });

  it('diagnoses unknown target', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.unknown
  message: a2a.message({role: "ROLE_USER", parts: [a2a.textPart("Review this request")]})
  http_headers: {"X-Request-ID": "review"}
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toContainEqual(
      expect.objectContaining({ code: 'handoff-target', severity: 1 })
    );
  });

  it('diagnoses wrong-case target', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.reviewer_agent
  message: a2a.message({role: "ROLE_USER", parts: [a2a.textPart("Review this request")]})
  http_headers: {"X-Request-ID": "review"}
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toContainEqual(
      expect.objectContaining({ code: 'handoff-target', severity: 1 })
    );
  });

  it('diagnoses missing message', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.Reviewer_Agent
  http_headers: {"X-Request-ID": "review"}
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toContainEqual(
      expect.objectContaining({ code: 'missing-required-field', severity: 1 })
    );
  });

  it('diagnoses non-object message', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.Reviewer_Agent
  message: "review"
  http_headers: {"X-Request-ID": "review"}
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toContainEqual(
      expect.objectContaining({ code: 'handoff-message', severity: 1 })
    );
  });

  it('diagnoses non-object headers', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.Reviewer_Agent
  message: a2a.message({role: "ROLE_USER", parts: [a2a.textPart("Review this request")]})
  http_headers: []
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toContainEqual(
      expect.objectContaining({ code: 'handoff-http-headers', severity: 1 })
    );
  });

  it('allows omitted http_headers', () => {
    const source = `
config:
  agent_name: "handoff-example"
actions:
  Reviewer_Agent:
    target: "a2a://reviewer_connection"
    kind: "a2a:send_message"
variables:
  downstream_response: mutable object = {}
trigger t:
  kind: "a2a"
  target: "brokers://handoff-example/a2a"
  on_message: ->
    transition to @handoff.review_step
handoff review_step:
  target: @actions.Reviewer_Agent
  message: a2a.message({role: "ROLE_USER", parts: [a2a.textPart("Review this request")]})
  on_exit: ->
    transition to @executor.capture
executor capture:
  do: ->
    set @variables.downstream_response = @handoff.review_step.output
  on_exit: ->
    transition to @echo.done
echo done:
  kind: "a2a:status_update_event"
  state: "TASK_STATE_COMPLETED"
  message: "ok"
`;
    expect(lint(source)).toEqual([]);
  });
});
