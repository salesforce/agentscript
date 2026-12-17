/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import type { NamedMap } from '@agentscript/language';
import {
  BooleanLiteral,
  NoneLiteral,
  NumberLiteral,
  StringLiteral,
  TemplateExpression,
  UnaryExpression,
} from '@agentscript/language';
import {
  extractNumberValue,
  extractStringValue,
  iterateNamedMap,
} from '../ast-helpers.js';

/** A value in an MCP server's `params` map (agent-dsl McpServer.params). */
export type McpServerParamValue = string | number | boolean | null;

/**
 * MCP server entry matching agent-dsl McpServer. The wire shape is a map keyed
 * by server name, so the dialect's `mcp_servers:` entries map across 1:1.
 */
export interface McpServerConfiguration {
  /** Registry reference, `mcp://<Registry_Name>`. */
  target: string;
  read_timeout_seconds?: number;
  headers?: Record<string, string | null>;
  params?: Record<string, McpServerParamValue>;
}

/**
 * Define `key` as an own enumerable data property. Server, header, and param
 * names are user-controlled, and `result['__proto__'] = ...` would replace the
 * object's prototype instead of creating an entry.
 */
function defineOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * The authored entries of a wildcard block (`headers:` / `params:`). Internal
 * AST properties all start with `__`, which the dialect reserves, so every
 * other own key is an authored entry.
 */
function wildcardEntries(block: unknown): Array<[string, unknown]> {
  if (!block || typeof block !== 'object') return [];
  return Object.entries(block).filter(([key]) => !key.startsWith('__'));
}

/**
 * A header value: a string, or `None` for null. Anything else is already
 * reported by the dialect's NullableStringValue type check.
 */
function compileHeaders(
  headersBlock: unknown
): Record<string, string | null> | undefined {
  if (!headersBlock || typeof headersBlock !== 'object') return undefined;
  const headers: Record<string, string | null> = {};
  for (const [key, value] of wildcardEntries(headersBlock)) {
    if (value instanceof NoneLiteral) {
      defineOwn(headers, key, null);
    } else if (value instanceof StringLiteral) {
      defineOwn(headers, key, value.value);
    }
  }
  return headers;
}

/**
 * A param value: a string (quoted or template), a finite number (including a
 * negative one), a boolean, or `None` for null. Returns `undefined` for any
 * other expression, which the dialect's ScalarValue type check already
 * reports.
 */
function paramValue(value: unknown): McpServerParamValue | undefined {
  if (value instanceof NoneLiteral) return null;
  if (value instanceof StringLiteral) return value.value;
  if (value instanceof TemplateExpression) return value.content;
  if (value instanceof BooleanLiteral) return value.value;
  if (
    value instanceof NumberLiteral ||
    (value instanceof UnaryExpression &&
      value.operator === '-' &&
      value.operand instanceof NumberLiteral)
  ) {
    const n = extractNumberValue(value);
    return n !== undefined && Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function compileParams(
  paramsBlock: unknown
): Record<string, McpServerParamValue> | undefined {
  if (!paramsBlock || typeof paramsBlock !== 'object') return undefined;
  const params: Record<string, McpServerParamValue> = {};
  for (const [key, value] of wildcardEntries(paramsBlock)) {
    const compiled = paramValue(value);
    if (compiled !== undefined) defineOwn(params, key, compiled);
  }
  return params;
}

/**
 * A positive integer, or `undefined`. An invalid value is already reported by
 * the dialect's constraints on `read_timeout_seconds`; it is dropped here so
 * the output stays valid wire data.
 */
function compileReadTimeout(value: unknown): number | undefined {
  const n = extractNumberValue(value);
  return n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * Compile the top-level `mcp_servers:` collection into the AgentJSON
 * `agent_version.mcp_servers` map.
 *
 * Every value is validated by the dialect (`missing-required-field`,
 * `constraint-*`, `type-mismatch`), so this reports nothing itself: it drops
 * what lint already flagged so the output stays valid wire data, and a single
 * mistake shows one diagnostic rather than a lint error plus a compiler error.
 *
 * Returns `undefined` when the block is absent or empty so the key is omitted
 * from the output (the DSL field is optional, and `{}` would be noise). Entries
 * without a `target` are skipped. An authored `headers:` or `params:` block is
 * emitted even when empty, matching what was written.
 */
export function compileMcpServers(
  mcpServers: NamedMap<Record<string, unknown>> | undefined
): Record<string, McpServerConfiguration> | undefined {
  const entries = iterateNamedMap(mcpServers);
  if (entries.length === 0) return undefined;

  const result: Record<string, McpServerConfiguration> = {};
  for (const [name, server] of entries) {
    const target = extractStringValue(server.target);
    if (!target) continue;

    const compiled: McpServerConfiguration = { target };
    const readTimeout = compileReadTimeout(server.read_timeout_seconds);
    if (readTimeout !== undefined) compiled.read_timeout_seconds = readTimeout;
    const headers = compileHeaders(server.headers);
    if (headers) compiled.headers = headers;
    const params = compileParams(server.params);
    if (params) compiled.params = params;

    defineOwn(result, name, compiled);
  }

  return Object.keys(result).length > 0 ? result : undefined;
}
