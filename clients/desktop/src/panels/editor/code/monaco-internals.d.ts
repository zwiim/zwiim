// The parts of Monaco the Editor uses that it does not publish types for. The package is pinned to one version for them.

declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  export const StandaloneServices: { initialize(overrides: Record<string, unknown>): unknown };
}
declare module "monaco-editor/editor/common/core/ranges/lineRange.js" {
  export class LineRange {
    /** 1-based; the end is not in it. */
    constructor(start: number, end: number);
  }
}
declare module "monaco-editor/editor/common/diff/rangeMapping.js" {
  import type { IRange } from "monaco-editor/editor/editor.api.js";
  import type { LineRange } from "monaco-editor/editor/common/core/ranges/lineRange.js";
  export class RangeMapping {
    constructor(original: IRange, modified: IRange);
  }
  export class DetailedLineRangeMapping {
    constructor(original: LineRange, modified: LineRange, inner: RangeMapping[] | undefined);
  }
}
