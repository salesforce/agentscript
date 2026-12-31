/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Skill validation.
 *
 * A skill is either *inline* (defines `instructions`) or *stored* (references a
 * `target` URI). This pass enforces:
 *
 * 1. Exactly one of `instructions` / `target` is present (mutually exclusive,
 *    and at least one required).                → diagnostic: invalid-skill-shape
 * 2. Inline skills (with `instructions`) must declare a `description`.
 *                                               → diagnostic: invalid-skill-shape
 * 3. A `target`, when present, uses the `skill://` scheme.
 *                                               → diagnostic: invalid-skill-target
 * 4. An orchestrator doesn't declare `reasoning.skills`. Under
 *    `config.isolation` the compiler attaches every skill definition to it, so
 *    this is an error. Otherwise the compiler ignores them, so this is a
 *    warning.                                   → diagnostic: skills-not-supported-on-orchestrator
 */

import type {
  AstNodeLike,
  AstRoot,
  LintPass,
  PassStore,
} from '@agentscript/language';
import {
  attachDiagnostic,
  isAstNodeLike,
  isNamedMap,
  lintDiagnostic,
  storeKey,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import { isIsolated } from './isolation.js';
import {
  extractStringValue,
  getBlockRange,
  getFieldLineRange,
} from '../utils.js';

/**
 * URI pattern that reasoner uses to recognize that it's a SkillStore skill
 * example: skill://skillStoreSkillName
 **/
const SKILL_SCHEME = 'skill';

class SkillTargetSchemePass implements LintPass {
  readonly id = storeKey('invalid-skill-target');
  readonly description =
    'A skill must define exactly one of `instructions` (inline) or ' +
    `\`target\` (stored, ${SKILL_SCHEME}:// scheme); inline skills require a description. ` +
    'An orchestrator must not declare reasoning.skills: an isolated one gets ' +
    'every skill, and any other ignores them.';

  run(_store: PassStore, root: AstRoot): void {
    // Skill definitions live at the top level (`skill_definitions:`); subagents
    // reference them by name via `reasoning.skills`. Validate the definitions
    // once, where they are declared.
    const skills = root['skill_definitions'];
    if (isNamedMap(skills)) {
      for (const [skillName, skillBlock] of skills) {
        if (!skillBlock || typeof skillBlock !== 'object') continue;
        checkSkillDefinition(skillName, skillBlock as AstNodeLike);
      }
    }

    checkOrchestratorSkills(root['orchestrator'], isIsolated(root));
  }
}

/**
 * Report `reasoning.skills` on an orchestrator. An isolated orchestrator gets
 * every skill definition, so it takes no skill references (error). Any other
 * orchestrator gets no skills, and the compiler drops them (warning).
 */
function checkOrchestratorSkills(
  orchestrators: unknown,
  isolated: boolean
): void {
  if (!isNamedMap(orchestrators)) return;
  for (const [name, block] of orchestrators) {
    if (!isAstNodeLike(block)) continue;
    const reasoning = (block as Record<string, unknown>)['reasoning'];
    if (!isAstNodeLike(reasoning)) continue;
    const skills = (reasoning as Record<string, unknown>)['skills'];
    if (!isAstNodeLike(skills)) continue;

    attachDiagnostic(
      skills,
      lintDiagnostic(
        getFieldLineRange(skills),
        isolated
          ? `Orchestrator '${name}' declares reasoning.skills, but every skill ` +
              `definition is attached to the orchestrator. Remove reasoning.skills.`
          : `Orchestrator '${name}' declares reasoning.skills, which is ignored. ` +
              `Only an orchestrator in an agent that sets config.isolation gets ` +
              `skills. Remove reasoning.skills.`,
        isolated ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
        'skills-not-supported-on-orchestrator'
      )
    );
  }
}

/**
 * Validate a single skill block's shape: the instructions/target either-or, the
 * inline-description requirement, and the target URI scheme.
 */
function checkSkillDefinition(
  skillName: string,
  skillBlock: AstNodeLike
): void {
  const record = skillBlock as unknown as Record<string, unknown>;
  const instructionsNode = record['instructions'];
  const targetNode = record['target'];
  const hasInstructions = instructionsNode != null;
  const hasTarget = targetNode != null;

  // R1: exactly one of instructions / target.
  if (!hasInstructions && !hasTarget) {
    attachDiagnostic(
      skillBlock,
      lintDiagnostic(
        getBlockRange(skillBlock),
        `Skill '${skillName}' must define either ` +
          `'instructions' (inline skill) or 'target' (stored skill).`,
        DiagnosticSeverity.Error,
        'invalid-skill-shape'
      )
    );
    return;
  }

  if (hasInstructions && hasTarget) {
    attachDiagnostic(
      skillBlock,
      lintDiagnostic(
        getBlockRange(targetNode),
        `Skill '${skillName}' defines both 'instructions' ` +
          `and 'target'. A skill is either inline ('instructions') or stored ` +
          `('target'), not both.`,
        DiagnosticSeverity.Error,
        'invalid-skill-shape'
      )
    );
    return;
  }

  // R2: inline skills must declare a description.
  if (hasInstructions && record['description'] == null) {
    attachDiagnostic(
      skillBlock,
      lintDiagnostic(
        getBlockRange(skillBlock),
        `Inline skill '${skillName}' must declare a 'description'.`,
        DiagnosticSeverity.Error,
        'invalid-skill-shape'
      )
    );
  }

  // R3: a stored skill's target must use the skill:// scheme.
  if (hasTarget) {
    const targetValue = extractStringValue(targetNode);
    if (targetValue != null) {
      checkScheme(skillName, targetValue, targetNode, skillBlock);
    }
  }
}

function checkScheme(
  skillName: string,
  value: string,
  targetNode: unknown,
  diagnosticHost: AstNodeLike
): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    attachDiagnostic(
      diagnosticHost,
      lintDiagnostic(
        getBlockRange(targetNode),
        `Skill '${skillName}' has an invalid target "${value}". ` +
          `Expected a URI with the ${SKILL_SCHEME}:// scheme.`,
        DiagnosticSeverity.Error,
        'invalid-skill-target'
      )
    );
    return;
  }

  const scheme = parsed.protocol.slice(0, -1).toLowerCase();
  if (scheme !== SKILL_SCHEME) {
    attachDiagnostic(
      diagnosticHost,
      lintDiagnostic(
        getBlockRange(targetNode),
        `Skill '${skillName}' uses unsupported target scheme "${scheme}://". ` +
          `Expected ${SKILL_SCHEME}://.`,
        DiagnosticSeverity.Error,
        'invalid-skill-target'
      )
    );
  }
}

export function skillTargetSchemeRule(): LintPass {
  return new SkillTargetSchemePass();
}
