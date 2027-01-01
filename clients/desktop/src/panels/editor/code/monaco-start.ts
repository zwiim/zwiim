// Starts Monaco: its features, what it knows of each language, its worker, and Zwiim's comparison in place of its own.
// Only `monaco.ts` imports this, when the Editor first shows code: a window that never does pays nothing for it.

import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/features/register.all.js";
import "monaco-editor/languages/definitions/register.all.js";
import { LineRange } from "monaco-editor/editor/common/core/ranges/lineRange.js";
import { DetailedLineRangeMapping, RangeMapping } from "monaco-editor/editor/common/diff/rangeMapping.js";
import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions.js";
import { ContextKeyExpr } from "monaco-editor/platform/contextkey/common/contextkey.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import type { LineChange } from "./monaco";

type Model = monaco.editor.ITextModel;

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

/** The changes of each text shown as a file now. */
const comparisons = new WeakMap<Model, readonly LineChange[]>();
const changed = new monaco.Emitter<void>();

const comparer = {
  onDidChange: changed.event,
  dispose() {},
  async computeDiff(_before: Model, now: Model) {
    const changes = comparisons.get(now) ?? [];
    return {
      identical: !changes.length,
      quitEarly: false,
      moves: [],
      changes: changes.map(
        ({ before, now, words }) =>
          new DetailedLineRangeMapping(new LineRange(...before), new LineRange(...now), words?.map((w) => new RangeMapping(monaco.Range.lift(w.before), monaco.Range.lift(w.now)))),
      ),
    };
  },
};
// Before any other call: the first one starts its services as they are then.
StandaloneServices.initialize({ diffProviderFactoryService: { createDiffProvider: () => comparer } });

// Monaco's own command palette is not in its right-click menu: the app has one (⌘K). F1 still opens it.
for (const item of MenuRegistry.getMenuItems(MenuId.EditorContext)) if (item.command?.id === "editor.action.quickCommand") item.when = ContextKeyExpr.false();

export function setComparison(now: Model, changes: readonly LineChange[]): void {
  comparisons.set(now, changes);
  changed.fire();
}

export { monaco };
