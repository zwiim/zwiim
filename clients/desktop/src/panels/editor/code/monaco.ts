// Monaco, the editor VS Code is made of, for the Editor's code and changes. It loads when the Editor first shows code.

import { useCallback, useEffect, useState } from "react";
import type * as MonacoApi from "monaco-editor/editor/editor.api.js";

export type Monaco = typeof MonacoApi;
export type Model = MonacoApi.editor.ITextModel;
export type CodeEditor = MonacoApi.editor.ICodeEditor;

/** A stretch of lines that differs, 1-based, the end not in it: one with nothing on a side starts and ends there. */
export interface LineChange {
  before: [from: number, to: number];
  now: [from: number, to: number];
  /** What differs within its lines; without it, all of them do. */
  words?: readonly { before: MonacoApi.IRange; now: MonacoApi.IRange }[];
}

type Started = typeof import("./monaco-start");
let loading: Promise<Started> | null = null;
let started: Started | null = null;

function start(): Promise<Started> {
  loading ??= import("./monaco-start").then(
    (s) => (started = s),
    (e) => {
      // A later try may succeed.
      loading = null;
      throw e;
    },
  );
  return loading;
}

export const loadMonaco = (): Promise<Monaco> => start().then((s) => s.monaco);

/** The changes a diff editor draws where `now` is its file as it is now. */
export function compareAs(now: Model, changes: readonly LineChange[]): void {
  started?.setComparison(now, changes);
}

/** Monaco once it has loaded; `retry` after it failed to. */
export function useMonaco(): { monaco: Monaco | null; failed: boolean; retry(): void } {
  const [monaco, setMonaco] = useState<Monaco | null>(() => started?.monaco ?? null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (monaco) return;
    let live = true;
    loadMonaco().then(
      (m) => live && setMonaco(m),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [monaco, tries]);
  const retry = useCallback(() => {
    setFailed(false);
    setTries((n) => n + 1);
  }, []);
  return { monaco, failed, retry };
}
