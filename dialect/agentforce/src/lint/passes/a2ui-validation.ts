/*
 * Copyright (c) 2026, Salesforce, Inc.
 * All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 * For full license text, see the LICENSE file in the repo root or https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Validates the data bindings in every response format's `a2ui:` layout.
 *
 * `components:` holds the A2UI layout as an inline JSON array. That it is
 * JSON is enforced at parse time (see `json-value.ts`). This pass checks the
 * one thing beyond that AgentScript owns: `{ "path": ... }` data bindings
 * resolve against the format's `inputs:`. Inside a template, relative paths
 * resolve against the list element, and the template `path` itself must name a
 * list.
 *
 * A2UI component grammar (shape, ids, root, references, tree structure) is the
 * composer's responsibility and is not checked here. The binding walk starts at
 * the component with id `root` and tolerates malformed or dangling structure,
 * skipping whatever it can't follow.
 *
 * The layout is plain JSON without source positions, so every diagnostic spans
 * the whole `components:` value and names the offending component in its
 * message.
 *
 * Required `catalog_id`/`components` and the `catalog_id` URL shape are
 * enforced by the schema (see `a2ui.ts`).
 *
 * Diagnostics: a2ui-unknown-binding, a2ui-template-path-not-list.
 */

import type { AstRoot, LintPass, PassStore } from '@agentscript/language';
import {
  storeKey,
  lintDiagnostic,
  isAstNodeLike,
  isNamedMap,
} from '@agentscript/language';
import { DiagnosticSeverity } from '@agentscript/types';
import { JsonLiteral } from '../../json-value.js';
import { getBlockRange } from '../utils.js';
import { responseFormatShapeIndexKey } from './response-format-shape.js';
import type { RenderInputInfo } from './response-format-shape.js';

const ROOT_ID = 'root';

/** Component properties that hold structure rather than data bindings. */
const STRUCTURAL_KEYS = new Set(['id', 'component', 'child', 'children']);

type JsonObject = Record<string, unknown>;

/** One component-id reference. */
interface ComponentRef {
  readonly id: string;
  /** Template `componentId` refs instantiate once per item of `children.path`. */
  readonly template: boolean;
}

/** A component read out of the JSON layout. */
interface A2UIComponent {
  readonly id: string;
  readonly value: JsonObject;
  readonly refs: ComponentRef[];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Collects the string component ids a component references. */
function readRefs(element: JsonObject): ComponentRef[] {
  const refs: ComponentRef[] = [];
  const { child, children } = element;
  if (typeof child === 'string') refs.push({ id: child, template: false });
  if (Array.isArray(children)) {
    for (const entry of children) {
      if (typeof entry === 'string') refs.push({ id: entry, template: false });
    }
  } else if (isObject(children) && typeof children.componentId === 'string') {
    refs.push({ id: children.componentId, template: true });
  }
  return refs;
}

/** Indexes components by id, skipping entries without a string id (first wins). */
function readComponents(json: unknown): Map<string, A2UIComponent> {
  const components = new Map<string, A2UIComponent>();
  if (!Array.isArray(json)) return components;
  for (const element of json) {
    if (!isObject(element) || typeof element.id !== 'string') continue;
    if (components.has(element.id)) continue;
    components.set(element.id, {
      id: element.id,
      value: element,
      refs: readRefs(element),
    });
  }
  return components;
}

/** Validates one `components:` value, attaching diagnostics to it. */
class LayoutValidator {
  constructor(
    private readonly layout: JsonLiteral,
    /** The format's declared inputs, or undefined to skip binding checks. */
    private readonly inputs: Map<string, RenderInputInfo> | undefined
  ) {}

  validate(): void {
    if (this.inputs) {
      this.validateBindings(readComponents(this.layout.value), this.inputs);
    }
  }

  // -------------------------------------------------------------------------
  // Data bindings
  // -------------------------------------------------------------------------

  /**
   * Walks the tree from `root`, checking every `{ "path": ... }` binding. An
   * absolute path resolves against the format inputs; a relative path against
   * the current scope, which a template narrows to its list's element.
   */
  private validateBindings(
    components: Map<string, A2UIComponent>,
    inputs: Map<string, RenderInputInfo>
  ): void {
    const top: RenderInputInfo = {
      kind: 'object',
      typeName: 'object',
      hasDefault: false,
      fields: inputs,
    };
    // Each component is checked once per scope it's reached in. This stops
    // cycles and keeps shared templates from being re-walked (and re-reported)
    // once per incoming path.
    const seen = new Map<string, Set<RenderInputInfo | undefined>>();

    // `scope` is undefined when the item shape is unknown; relative paths
    // are then left unchecked.
    const visit = (
      component: A2UIComponent,
      scope: RenderInputInfo | undefined
    ): void => {
      let scopes = seen.get(component.id);
      if (!scopes) seen.set(component.id, (scopes = new Set()));
      if (scopes.has(scope)) return;
      scopes.add(scope);

      for (const [key, value] of Object.entries(component.value)) {
        if (STRUCTURAL_KEYS.has(key)) continue;
        this.checkBindingsIn(component.id, value, top, scope);
      }

      const children = component.value.children;
      for (const ref of component.refs) {
        const target = components.get(ref.id);
        if (!target) continue;
        if (!ref.template) {
          visit(target, scope);
          continue;
        }
        const path = isObject(children) ? children.path : undefined;
        const resolved =
          typeof path === 'string'
            ? this.resolveBinding(component.id, path, top, scope)
            : undefined;
        if (resolved?.info && resolved.info.kind !== 'list') {
          this.report(
            `A2UI component '${component.id}' template path '${path}' must refer to a list input, but it is a ${resolved.info.typeName}.`,
            'a2ui-template-path-not-list'
          );
        }
        visit(target, resolved?.info?.element);
      }
    };

    const root = components.get(ROOT_ID);
    if (root) visit(root, top);
  }

  /** Recursively checks `{ "path": ... }` objects within a property value. */
  private checkBindingsIn(
    owner: string,
    value: unknown,
    top: RenderInputInfo,
    scope: RenderInputInfo | undefined
  ): void {
    if (isObject(value)) {
      if (typeof value.path === 'string') {
        this.resolveBinding(owner, value.path, top, scope);
        return;
      }
      for (const entry of Object.values(value)) {
        this.checkBindingsIn(owner, entry, top, scope);
      }
    } else if (Array.isArray(value)) {
      for (const entry of value) {
        this.checkBindingsIn(owner, entry, top, scope);
      }
    }
  }

  /**
   * Resolves a binding path, reporting it when it names no declared input.
   * Returns undefined when unresolved or unchecked; `info` is undefined when
   * the path resolves into a shape that isn't declared (e.g. an untyped list
   * element).
   */
  private resolveBinding(
    owner: string,
    path: string,
    top: RenderInputInfo,
    scope: RenderInputInfo | undefined
  ): { info: RenderInputInfo | undefined } | undefined {
    const absolute = path.startsWith('/');
    const base = absolute ? top : scope;
    if (!base) return undefined;

    const segments = (absolute ? path.slice(1) : path)
      .split('/')
      .filter(segment => segment !== '')
      .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'));

    let info: RenderInputInfo | undefined = base;
    for (const segment of segments) {
      if (!info) return { info: undefined };
      if (info.kind === 'list' && /^\d+$/.test(segment)) {
        info = info.element;
      } else if (info.kind === 'object' && info.fields?.has(segment)) {
        info = info.fields.get(segment);
      } else {
        this.report(
          absolute
            ? `A2UI component '${owner}' binding '${path}' does not match any declared input.`
            : `A2UI component '${owner}' binding '${path}' does not match any field of the list item.`,
          'a2ui-unknown-binding'
        );
        return undefined;
      }
    }
    return { info };
  }

  private report(message: string, code: string): void {
    this.layout.__diagnostics.push(
      lintDiagnostic(
        getBlockRange(this.layout),
        message,
        DiagnosticSeverity.Warning,
        code
      )
    );
  }
}

class A2UIValidationPass implements LintPass {
  readonly id = storeKey('a2ui-validation');
  readonly description =
    "Validates that each a2ui layout's data bindings match declared inputs";

  run(store: PassStore, root: AstRoot): void {
    const connections = root.connection;
    if (!isNamedMap(connections)) return;
    const shapeIndex = store.get(responseFormatShapeIndexKey);

    for (const [connectionName, connection] of connections) {
      if (!isAstNodeLike(connection)) continue;
      const formats = connection.response_formats;
      if (!isNamedMap(formats)) continue;

      for (const [formatName, format] of formats) {
        if (!isAstNodeLike(format) || !isAstNodeLike(format.a2ui)) continue;
        const components = format.a2ui.components;
        if (!(components instanceof JsonLiteral)) continue;
        const inputs = shapeIndex?.get(connectionName)?.get(formatName)?.inputs;
        new LayoutValidator(components, inputs).validate();
      }
    }
  }
}

export function a2uiValidationRule(): LintPass {
  return new A2UIValidationPass();
}
