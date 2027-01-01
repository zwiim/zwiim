// The parts of Monaco the Editor uses that it does not publish types for. The package is pinned to one version for them.

declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  export const StandaloneServices: { initialize(overrides: Record<string, unknown>): unknown };
}
declare module "monaco-editor/platform/actions/common/actions.js" {
  import type { ContextKeyExpression } from "monaco-editor/platform/contextkey/common/contextkey.js";
  export const MenuId: { EditorContext: object };
  /** The items themselves, not copies; a submenu has no command. */
  export const MenuRegistry: { getMenuItems(id: object): { command?: { id: string }; when?: ContextKeyExpression }[] };
}
declare module "monaco-editor/platform/contextkey/common/contextkey.js" {
  export type ContextKeyExpression = object;
  export const ContextKeyExpr: { false(): ContextKeyExpression };
}
declare module "monaco-editor/editor/common/core/ranges/lineRange.js" {
  export class LineRange {
    /** 1-based; the end is not in it. */
    constructor(start: number, end: number);
  }
}
declare module "monaco-editor/editor/common/diff/rangeMapping.js" {
  import type { Range } from "monaco-editor/editor/editor.api.js";
  import type { LineRange } from "monaco-editor/editor/common/core/ranges/lineRange.js";
  export class RangeMapping {
    constructor(original: Range, modified: Range);
  }
  export class DetailedLineRangeMapping {
    constructor(original: LineRange, modified: LineRange, inner: RangeMapping[] | undefined);
  }
}
