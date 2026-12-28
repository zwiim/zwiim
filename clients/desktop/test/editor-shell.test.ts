import { describe, expect, it } from "vitest";
import { editorLayout, inEditor, rememberEditorLayout, rememberInEditor } from "@/lib/prefs";
import { editorMode } from "@/lib/shell";

const at = (window: number, p: Partial<Parameters<typeof editorMode>[0]> = {}) =>
  editorMode({ window, explorer: 252, chat: 372, explorerHidden: false, chatHidden: false, ...p });

describe("the Editor's widths", () => {
  it("folds the Explorer before the conversation as the window narrows", () => {
    expect(at(1440)).toEqual({ explorer: "docked", chat: "side", chatWidth: 372, explorerWidth: 252 });
    expect(at(1200)).toEqual({ explorer: "docked", chat: "side", chatWidth: 372, explorerWidth: 252 });
    expect(at(1199)).toMatchObject({ explorer: "drawer", chat: "side", chatWidth: 372 });
    // 860 − 44 − 480.
    expect(at(860)).toMatchObject({ explorer: "drawer", chat: "side", chatWidth: 336 });
    expect(at(859)).toMatchObject({ explorer: "drawer", chat: "dock" });
  });

  it("keeps 480 for the code beside whatever is docked", () => {
    for (let window = 860; window <= 1720; window += 20)
      for (const explorer of [200, 252, 420])
        for (const chat of [320, 372, 560]) {
          const m = at(window, { explorer, chat });
          const code = window - 44 - (m.explorer === "docked" ? m.explorerWidth : 0) - (m.chat === "side" ? m.chatWidth : 0);
          expect(code, `${window} ${explorer} ${chat}`).toBeGreaterThanOrEqual(480);
          expect(m.chatWidth).toBeGreaterThanOrEqual(320);
        }
  });

  it("docks the Explorer from 900 while the conversation is hidden", () => {
    expect(at(900, { chatHidden: true })).toMatchObject({ explorer: "docked", chat: "dock" });
    expect(at(899, { chatHidden: true })).toMatchObject({ explorer: "drawer", chat: "dock" });
    expect(at(930, { explorer: 420, chatHidden: true })).toMatchObject({ explorer: "docked", explorerWidth: 406 });
  });

  it("narrows a wide Explorer before the code, never the width it is remembered at", () => {
    expect(at(1200, { explorer: 420 }).explorerWidth).toBe(356);
    expect(at(1440, { explorer: 420 }).explorerWidth).toBe(420);
    // As a drawer it covers the code: nothing to keep.
    expect(at(800, { explorer: 420 }).explorerWidth).toBe(420);
  });

  it("gives a folded Explorer's room to the conversation", () => {
    expect(at(1240, { chat: 560 }).chatWidth).toBe(464);
    expect(at(1240, { chat: 560, explorerHidden: true }).chatWidth).toBe(560);
  });
});

describe("the Editor's memory", () => {
  it("clamps a stored layout", () => {
    localStorage.setItem("zwiim.desktop.editor", JSON.stringify({ explorer: 9999, chat: 1 }));
    expect(editorLayout()).toEqual({ explorer: 420, chat: 320, explorerHidden: false, chatHidden: false, folded: { files: false, changes: false } });
    const layout = { explorer: 300, chat: 500, explorerHidden: true, chatHidden: true, folded: { files: false, changes: true } };
    rememberEditorLayout(layout);
    expect(editorLayout()).toEqual(layout);
  });

  it("keeps the worktrees in the Editor per host, dropping what is not an id", () => {
    localStorage.setItem("zwiim.desktop.in-editor.h1", JSON.stringify(["w1", 4]));
    expect(inEditor("h1")).toEqual(["w1"]);
    rememberInEditor("h2", ["w2"]);
    expect(inEditor("h2")).toEqual(["w2"]);
    expect(inEditor("h1")).toEqual(["w1"]);
  });
});
