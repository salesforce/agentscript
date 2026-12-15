/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

import { VariableDeclarationNode } from '@agentscript/language';
import type { Range } from '@agentscript/types';
import type { Diagnostic } from './diagnostics.js';
import type { AgentDSLAuthoring, AgentVersion } from './types.js';
import type { ParsedAgentforce } from './parsed-types.js';
import { CompilerContext } from './compiler-context.js';
import { SCHEMA_VERSION } from './constants.js';
import { validateKnowledgeReferences } from './validation/validate-knowledge-refs.js';
import { validateOutput } from './validation/validate-output.js';
import {
  compileAgentConfiguration,
  extractAdditionalParameters,
} from './config/agent-configuration.js';
import { compileContextVariables } from './config/context-variables.js';
import { compileAccess } from './config/compile-access.js';
import { compileRuntime } from './config/compile-runtime.js';
import { compileFileUpload } from './config/compile-file-upload.js';
import { compileBilling } from './config/compile-billing.js';
import { compileIsolation } from './config/compile-isolation.js';
import { compileMcpServers } from './agent-version/compile-mcp-servers.js';
import { compileAgentVersion } from './agent-version/compile-agent-version.js';
import { compileContext } from './context/compile-context.js';
import { agentDslAuthoring, contextConfigurationSchema } from './types.js';

/**
 * AgentJSON as produced by compile(). The schema also accepts an array of
 * agent versions, but the compiler always emits exactly one.
 */
export type CompiledAgentDSL = Omit<AgentDSLAuthoring, 'agent_version'> & {
  agent_version: AgentVersion;
};

/**
 * Result of the compile() function.
 */
export interface CompileResult {
  /** The AgentJSON output object (plain values — all Sourced<T> unwrapped) */
  output: CompiledAgentDSL;
  /** Source range data for serializer: (object, key) → Range */
  ranges: WeakMap<object, Map<string, Range>>;
  /** Compiler diagnostics (errors, warnings) */
  diagnostics: Diagnostic[];
}

export interface CompileOptions {
  /** Enable to optimize emitted AgentJSON for performance. Default true. */
  optimize?: boolean;
  /**
   * Experimental. Inline condition slots that a single gate reads (optimization
   * 4b), dropping the runtime envelope that snapshots them. Only takes effect
   * when `optimize` is on. Default false.
   */
  inlineConditionSlots?: boolean;
}

/**
 * Compile a parsed AgentScript AST into AgentJSON (AgentDSLAuthoring schema v2.0).
 *
 * Output values are plain primitives. Source ranges are tracked in `ranges`
 * (populated automatically by ctx.track()). Pass both to serializeWithSourceMap().
 */
export function compile(
  ast: ParsedAgentforce,
  options?: CompileOptions
): CompileResult {
  const ctx = new CompilerContext(options);

  // Step 1: Validate @knowledge references
  validateKnowledgeReferences(ast.knowledge, ctx);

  // Step 2: Compile context variables (linked variables)
  const contextVariables = compileContextVariables(ast.variables, ctx);

  // Step 3: Populate mutable variable names in context
  if (ast.variables) {
    for (const [name, varDef] of ast.variables) {
      const def = varDef as VariableDeclarationNode;
      if (def.modifier?.name !== 'linked') {
        ctx.mutableVariableNames.add(name);
      }
    }
  }

  // Step 4: Compile global agent configuration
  const globalConfiguration = compileAgentConfiguration(
    ast.config,
    ast.access,
    contextVariables,
    ctx
  );

  // Step 4b: Compile access independently and attach to global configuration
  // (output schema field is still named `security` for AgentJSON compatibility).
  const security = compileAccess(ast.access, ctx);
  if (security) {
    globalConfiguration.security = security;
  }

  // Step 4c: Compile runtime block (nested under config; output maps to agent_version)
  const runtime = compileRuntime(ast.config?.runtime, ctx);

  // Step 4d: Compile file_upload block (nested under config; output maps to agent_version)
  const fileUpload = compileFileUpload(ast.config?.file_upload, ctx);

  // Step 4e: Compile billing block (nested under config; output maps to agent_version)
  const billing = compileBilling(ast.config?.billing, ctx);

  // Step 4f: Compile isolation block (nested under config; output maps to agent_version)
  const isolation = compileIsolation(ast.config?.isolation);

  // Step 4g: Compile top-level mcp_servers (output maps to agent_version.mcp_servers)
  const mcpServers = compileMcpServers(ast.mcp_servers);

  // Step 5: Extract additional parameters
  const additionalParameters = extractAdditionalParameters(
    ast.config,
    ast.knowledge
  );

  // Step 6: Compile agent version
  const agentVersion = compileAgentVersion(
    ast,
    contextVariables,
    additionalParameters,
    runtime,
    fileUpload,
    billing,
    isolation,
    mcpServers,
    ctx
  );

  // Step 7: Compile context block (script stays top-level; output maps to agent_version)
  const context = compileContext(ast.context, ctx);

  // Step 8: Assemble and track output (unwraps Sourced values, records ranges)
  const output = ctx.track<CompiledAgentDSL>({
    schema_version: SCHEMA_VERSION,
    global_configuration: globalConfiguration,
    agent_version: agentVersion,
  });

  // Step 9: Validate base output against Zod schema
  validateOutput(output, agentDslAuthoring, ctx);

  // Context is top-level in script but maps to agent_version in compiled output.
  // The generated schema has context at top-level; we validate with that schema
  // but place it under agent_version for the runtime.
  if (context) {
    const contextValidation = contextConfigurationSchema.safeParse(context);
    if (contextValidation.success) {
      Object.assign(output.agent_version, { context });
    } else {
      ctx.error(
        `Context validation failed: ${contextValidation.error.message}`
      );
    }
  }

  return {
    output,
    ranges: ctx.ranges,
    diagnostics: ctx.diagnostics,
  };
}
