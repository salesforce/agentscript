/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Code Actions Provider - provides quick fixes for AgentScript documents.
 */

import type { CodeAction, Diagnostic, Range } from 'vscode-languageserver';
import { CodeActionKind } from 'vscode-languageserver';
import type { DocumentState } from '../document-store.js';
import {
  findSuggestion,
  isNamedMap,
  walkAstExpressions,
} from '@agentscript/language';
import type { AstNodeLike, AstRoot } from '@agentscript/language';
import type { CstMeta } from '@agentscript/types';

import type { TextEdit } from 'vscode-languageserver';

/**
 * Decompose an `@namespace.property` text from CST into its parts.
 * Returns null if the expression is not an AtIdentifier→MemberExpression.
 */
function decomposeAtRef(
  expr: AstNodeLike
): { namespace: string; property: string; nameNode: AstNodeLike } | null {
  if (expr.__kind !== 'MemberExpression') return null;
  const object = (expr as Record<string, unknown>).object as
    AstNodeLike | undefined;
  if (!object || object.__kind !== 'AtIdentifier') return null;
  const namespace = (object as unknown as { name: string }).name;
  const property = (expr as unknown as { property: string }).property;
  if (!namespace || !property) return null;
  return { namespace, property, nameNode: object };
}

/**
 * Build text edits to convert a `topic` block to `subagent`:
 * 1. Rename `topic` → `subagent` keyword
 * 2. Rename `@topic.NAME` → `@subagent.NAME` references across the entire document
 *
 * Field names (actions, reasoning.actions) are the same for both block types.
 */
function buildTopicToSubagentEdits(
  _source: string,
  topicKeywordRange: Range,
  ast: AstRoot | null
): TextEdit[] {
  const edits: TextEdit[] = [];

  // 1. Replace 'topic' keyword
  edits.push({ range: topicKeywordRange, newText: 'subagent' });

  // 2. Rename @topic.NAME → @subagent.NAME across the entire document
  if (ast) {
    const result = findTopicBlockAtLine(ast, topicKeywordRange.start.line);
    if (result) {
      collectTopicRefRenameEdits(ast, result.name, edits);
    }
  }

  return edits;
}

/**
 * Find the topic block entry in the AST that starts on the given line.
 * Returns both the block and its name.
 */
function findTopicBlockAtLine(
  ast: AstRoot,
  line: number
): { block: AstNodeLike; name: string } | null {
  const topicMap = (ast as Record<string, unknown>).topic;
  if (!topicMap || !isNamedMap(topicMap)) return null;

  for (const [name, entry] of topicMap) {
    const block = entry as AstNodeLike;
    const cst = block.__cst as CstMeta | undefined;
    if (!cst) continue;
    // The deprecated diagnostic is on the keyword line. The block's CST range
    // starts at the body (after the keyword), so check the parent mapping_element
    // which covers the full `topic Name: ...` including the keyword.
    const node = cst.node;
    const mappingElement = node?.parent;
    if (mappingElement && mappingElement.startRow === line) {
      return { block, name };
    }
    // Fallback: check if the block range itself starts on the line
    if (cst.range.start.line === line) {
      return { block, name };
    }
  }
  return null;
}

/**
 * Walk the entire document AST, finding `@topic.NAME` references
 * and renaming them to `@subagent.NAME`.
 */
function collectTopicRefRenameEdits(
  ast: AstRoot,
  topicName: string,
  edits: TextEdit[]
): void {
  walkAstExpressions(ast, expr => {
    const ref = decomposeAtRef(expr);
    if (!ref) return;
    if (ref.namespace !== 'topic' || ref.property !== topicName) return;

    const cst = ref.nameNode.__cst as CstMeta | undefined;
    if (!cst) return;

    // Replace 'topic' → 'subagent' in the AtIdentifier (after '@')
    const range = cst.range;
    edits.push({
      range: {
        start: { line: range.start.line, character: range.start.character + 1 },
        end: range.end,
      },
      newText: 'subagent',
    });
  });
}

/**
 * Build text edits to move `config.default_agent_user` → `access.default_agent_user`:
 *  - delete the line from the config block
 *  - append `default_agent_user: <value>` under the existing access block, or
 *    insert a new `access:` block immediately after `config:` if none exists
 *
 * Returns null when the source can't be safely transformed (no config block
 * matching the diagnostic, can't find a clean line, etc).
 */
function buildMoveDefaultAgentUserEdits(
  source: string,
  diagnosticRange: Range,
  ast: AstRoot | null
): TextEdit[] | null {
  if (!ast) return null;

  const config = (ast as Record<string, unknown>).config as
    AstNodeLike | undefined;
  if (!config) return null;

  // Find the mapping_element CST node for the deprecated key. The diagnostic
  // range covers just the key id; its parent is the mapping_element holding
  // both key and value.
  const dauNode = (config as Record<string, unknown>).default_agent_user as
    AstNodeLike | undefined;
  const dauCst = dauNode?.__cst as CstMeta | undefined;
  if (!dauCst) return null;

  // Walk up to the mapping_element so we capture the key + value range.
  let cstNode = dauCst.node;
  while (cstNode && cstNode.type !== 'mapping_element') {
    if (!cstNode.parent) return null;
    cstNode = cstNode.parent;
  }
  if (!cstNode) return null;

  const startRow = cstNode.startPosition.row;
  if (startRow !== diagnosticRange.start.line) return null;

  const lines = source.split('\n');
  const lineText = lines[startRow];
  if (lineText === undefined) return null;

  // Extract `default_agent_user: <value>` from the line, preserving the value.
  const keyMatch = lineText.match(/^(\s*)default_agent_user\s*:\s*(.*)$/);
  if (!keyMatch) return null;
  const valuePart = keyMatch[2];
  // Reuse the deprecated line's own indentation. `config` and `access` are both
  // top-level blocks, so their child fields share the same indent level — this
  // preserves the document's style (e.g. 2-space vs 4-space).
  const indent = keyMatch[1] || '    ';

  const edits: TextEdit[] = [];

  // Delete the entire line (and its trailing newline if not the last line).
  const deleteRange: Range =
    startRow + 1 < lines.length
      ? {
          start: { line: startRow, character: 0 },
          end: { line: startRow + 1, character: 0 },
        }
      : {
          start: { line: startRow, character: 0 },
          end: { line: startRow, character: lineText.length },
        };
  edits.push({ range: deleteRange, newText: '' });

  const access = (ast as Record<string, unknown>).access as
    AstNodeLike | undefined;
  const insertedField = `default_agent_user: ${valuePart}`;

  if (access) {
    // Append inside the existing access block. Insert at the first column of
    // the line after the block's last line so we don't disturb its body.
    const accessCst = access.__cst as CstMeta | undefined;
    if (!accessCst) return null;
    const accessEndRow = accessCst.node.endPosition.row;
    const insertLine = accessEndRow + 1;
    edits.push({
      range: {
        start: { line: insertLine, character: 0 },
        end: { line: insertLine, character: 0 },
      },
      newText: `${indent}${insertedField}\n`,
    });
  } else {
    // Insert a new top-level `access:` block immediately after the config block.
    const configCst = config.__cst as CstMeta | undefined;
    if (!configCst) return null;
    const configEndRow = configCst.node.endPosition.row;
    const insertLine = configEndRow + 1;
    edits.push({
      range: {
        start: { line: insertLine, character: 0 },
        end: { line: insertLine, character: 0 },
      },
      newText: `\naccess:\n${indent}${insertedField}\n`,
    });
  }

  return edits;
}

/**
 * Build the edits that replace a `run @actions.X` line with its deterministic
 * equivalent. Only a bare `run` directly under `before_reasoning` or
 * `after_reasoning` qualifies: a nested `with`/`set` body would be dropped, and
 * the statement forms are not valid elsewhere (e.g. inside a reasoning action).
 */
function buildRunReplacementEdits(
  source: string,
  line: number,
  replacement: string[]
): TextEdit[] | null {
  const lines = source.split('\n');
  const text = lines[line];
  const run = text?.match(/^(\s*)run\s+@actions\.\S+\s*$/);
  if (!text || !run) return null;
  const indent = run[1].length;
  const indentOf = (l: string) => l.length - l.trimStart().length;

  const next = lines.slice(line + 1).find(l => l.trim() !== '');
  if (next !== undefined && indentOf(next) > indent) return null;

  let parent: string | undefined;
  let parentLine = line;
  for (let i = line - 1; i >= 0 && parent === undefined; i--) {
    if (lines[i].trim() !== '' && indentOf(lines[i]) < indent) {
      parent = lines[i];
      parentLine = i;
    }
  }
  if (
    !parent ||
    !/^\s*(?:before|after)_reasoning:\s*(?:->)?\s*$/.test(parent)
  ) {
    return null;
  }

  // Bare keywords (`escalate`, `end_session`) only parse in a `->` procedure.
  const needsArrow =
    replacement.some(r => r === 'escalate' || r === 'end_session') &&
    !parent.trimEnd().endsWith('->');
  const edits: TextEdit[] = [
    {
      range: {
        start: { line, character: indent },
        end: { line, character: text.length },
      },
      newText: replacement.join(`\n${run[1]}`),
    },
  ];
  if (needsArrow) {
    const end = { line: parentLine, character: parent.trimEnd().length };
    edits.push({ range: { start: end, end }, newText: ' ->' });
  }
  return edits;
}

/**
 * Provide code actions for diagnostics in a range.
 */
export function provideCodeActions(
  state: DocumentState,
  _range: Range,
  diagnostics: Diagnostic[]
): CodeAction[] {
  const actions: CodeAction[] = [];

  try {
    const { uri, source } = state;

    for (const diagnostic of diagnostics) {
      // Quick fix for invalid-modifier and unknown-type diagnostics
      if (
        diagnostic.code === 'invalid-modifier' ||
        diagnostic.code === 'unknown-type'
      ) {
        const found = diagnostic.data?.found as string | undefined;
        const expected = diagnostic.data?.expected as string[] | undefined;
        if (!found || !expected) continue;

        const suggestion = findSuggestion(found, expected);
        if (!suggestion) continue;

        // Find the exact position of the typo text
        const lines = source.split('\n');
        const line = lines[diagnostic.range.start.line];
        if (!line) continue;

        const foundIndex = line.indexOf(found);
        if (foundIndex === -1) continue;

        actions.push({
          title: `Change to '${suggestion}'`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          isPreferred: true,
          edit: {
            changes: {
              [uri]: [
                {
                  range: {
                    start: {
                      line: diagnostic.range.start.line,
                      character: foundIndex,
                    },
                    end: {
                      line: diagnostic.range.start.line,
                      character: foundIndex + found.length,
                    },
                  },
                  newText: suggestion,
                },
              ],
            },
          },
        });
      }

      // Quick fix for a misspelled `@namespace.member` reference. The range
      // covers the whole reference, so only the misspelled segment is replaced:
      // the namespace (right after the `@`) or the last member.
      if (diagnostic.code === 'undefined-reference') {
        const found = diagnostic.data?.found as string | undefined;
        const suggestion = diagnostic.data?.suggestion as string | undefined;
        const referenceName = diagnostic.data?.referenceName as
          string | undefined;
        if (!found || !suggestion || !referenceName) continue;

        const { start, end } = diagnostic.range;
        if (start.line !== end.line) continue;

        // `@foo.foo` can't tell the namespace from the member; offer nothing.
        if (referenceName === `@${found}.${found}`) continue;
        const isNamespace = referenceName.startsWith(`@${found}.`);
        const foundStart = isNamespace
          ? start.character + 1
          : end.character - found.length;
        const line = source.split('\n')[start.line];
        if (
          line === undefined ||
          line.slice(foundStart, foundStart + found.length) !== found
        ) {
          continue;
        }

        actions.push({
          title: `Change to '${suggestion}'`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          isPreferred: true,
          edit: {
            changes: {
              [uri]: [
                {
                  range: {
                    start: { line: start.line, character: foundStart },
                    end: {
                      line: start.line,
                      character: foundStart + found.length,
                    },
                  },
                  newText: suggestion,
                },
              ],
            },
          },
        });
      }

      // Quick fix for a template reference without `{! }`. The range covers
      // the whole incorrect reference.
      if (diagnostic.code === 'instruction-template-syntax') {
        const replacement = diagnostic.data?.replacement;
        if (typeof replacement !== 'string' || !replacement) continue;

        actions.push({
          title: `Change to '${replacement}'`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          isPreferred: true,
          edit: {
            changes: {
              [uri]: [{ range: diagnostic.range, newText: replacement }],
            },
          },
        });
      }

      // Quick fix for `run` on a reasoning action: replace it with the
      // deterministic statement(s) the lint pass computed.
      if (diagnostic.code === 'subagent-unknown-action') {
        const replacement: unknown = diagnostic.data?.replacement;
        if (
          !Array.isArray(replacement) ||
          replacement.length === 0 ||
          !replacement.every(r => typeof r === 'string')
        ) {
          continue;
        }
        const edits = buildRunReplacementEdits(
          source,
          diagnostic.range.start.line,
          replacement
        );
        if (!edits) continue;
        actions.push({
          title:
            replacement.length === 1
              ? `Replace with '${replacement[0]}'`
              : 'Replace with equivalent statements',
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          isPreferred: true,
          edit: { changes: { [uri]: edits } },
        });
      }

      // Quick fix for unknown dialect — offer each available dialect
      if (diagnostic.code === 'unknown-dialect') {
        const availableNames = diagnostic.data?.availableNames as
          string[] | undefined;
        if (!availableNames) continue;

        for (const name of availableNames) {
          actions.push({
            title: `Change to '${name}'`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [diagnostic],
            isPreferred: availableNames.length === 1,
            edit: {
              changes: {
                [uri]: [
                  {
                    range: diagnostic.range,
                    newText: name,
                  },
                ],
              },
            },
          });
        }
      }

      // Quick fix for deprecated fields — offer replacement
      if (diagnostic.code === 'deprecated-field') {
        const replacement = diagnostic.data?.replacement as string | undefined;
        if (!replacement) continue;

        // For topic→subagent conversion, rename keyword and @topic references
        if (replacement === 'subagent') {
          const edits = buildTopicToSubagentEdits(
            source,
            diagnostic.range,
            state.ast
          );
          if (edits.length > 0) {
            actions.push({
              title: 'Convert to subagent',
              kind: CodeActionKind.QuickFix,
              diagnostics: [diagnostic],
              isPreferred: true,
              edit: { changes: { [uri]: edits } },
            });
          }
        } else if (replacement === 'access.default_agent_user') {
          const edits = buildMoveDefaultAgentUserEdits(
            source,
            diagnostic.range,
            state.ast
          );
          if (edits) {
            actions.push({
              title:
                'Move config.default_agent_user → access.default_agent_user',
              kind: CodeActionKind.QuickFix,
              diagnostics: [diagnostic],
              isPreferred: true,
              edit: { changes: { [uri]: edits } },
            });
          }
        } else {
          actions.push({
            title: `Replace with '${replacement}'`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [diagnostic],
            isPreferred: true,
            edit: {
              changes: {
                [uri]: [
                  {
                    range: diagnostic.range,
                    newText: replacement,
                  },
                ],
              },
            },
          });
        }
      }

      // Quick fix for unused variable — remove the declaration
      if (diagnostic.code === 'unused-variable') {
        const removalRange = diagnostic.data?.removalRange as Range | undefined;
        if (!removalRange) continue;

        // Delete the full line(s) of the variable declaration
        const lines = source.split('\n');
        const startLine = removalRange.start.line;
        const endLine = removalRange.end.line;

        // Include the trailing newline so we don't leave a blank line
        const deleteRange =
          endLine + 1 < lines.length
            ? {
                start: { line: startLine, character: 0 },
                end: { line: endLine + 1, character: 0 },
              }
            : ({
                start: { line: startLine, character: 0 },
                end: {
                  line: endLine,
                  character: lines[endLine]?.length ?? 0,
                },
              } satisfies Range);

        actions.push({
          title: `Remove unused variable`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          isPreferred: true,
          edit: {
            changes: {
              [uri]: [{ range: deleteRange, newText: '' }],
            },
          },
        });
      }

      // Quick fix for `set` in @utils.setVariables — rewrite as a `with` clause
      if (
        diagnostic.code === 'set-variables-set-ellipsis' ||
        diagnostic.code === 'set-variables-prefer-with'
      ) {
        const replacement = diagnostic.data?.replacement as
          string[] | undefined;
        const { start, end } = diagnostic.range;
        if (!replacement?.length || start.line !== end.line) continue;

        actions.push({
          title: `Replace with '${replacement.join(' ')}'`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          isPreferred: true,
          edit: {
            changes: {
              [uri]: [
                { range: diagnostic.range, newText: replacement.join('\n') },
              ],
            },
          },
        });
      }

      // Quick fix for version mismatch — offer each suggested version
      if (diagnostic.code === 'invalid-version') {
        const suggestedVersions = diagnostic.data?.suggestedVersions as
          string[] | undefined;
        if (!suggestedVersions || suggestedVersions.length === 0) continue;

        for (let i = 0; i < suggestedVersions.length; i++) {
          const version = suggestedVersions[i];
          const detail = version.includes('.')
            ? `min v${version}`
            : `latest v${version}`;
          actions.push({
            title: `Set version to '${version}' (${detail})`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [diagnostic],
            isPreferred: i === 0,
            edit: {
              changes: {
                [uri]: [
                  {
                    range: diagnostic.range,
                    newText: version,
                  },
                ],
              },
            },
          });
        }
      }
    }
  } catch (error) {
    console.error('[CodeActions] Error providing code actions:', error);
  }

  return actions;
}
