import { describe, expect, it } from "vitest";
import { editorLayout, inEditor, rememberEditorLayout, rememberInEditor } from "@/lib/prefs";
import { editorMode } from "@/lib/shell";

const at = (window: number, p: Partial<Parameters<typeof editorMode>[0]> = {}) =>
  editorMode({ window, explorer: 264, chat: 400, explorerHidden: false, chatHidden: false, ...p });

describe("the Editor's widths", () => {
  it("keeps 480 for the code before the chat sits beside it", () => {
    expect(at(1440)).toEqual({ explorer: "docked", chat: "side", chatWidth: 400, explorerWidth: 264 });
    expect(at(1128)).toEqual({ explorer: "docked", chat: "side", chatWidth: 320, explorerWidth: 264 });
    expect(at(1127).chat).toBe("dock");
    expect(at(1127, { explorerHidden: true })).toMatchObject({ chat: "side", chatWidth: 400 });
    expect(at(1440, { chatHidden: true }).chat).toBe("dock");
  });

  it("narrows a wide Explorer before the code, never the width it is remembered at", () => {
    expect(at(950, { explorer: 420 })).toMatchObject({ explorer: "docked", explorerWidth: 406 });
    expect(at(1440, { explorer: 420 }).explorerWidth).toBe(420);
    // As a drawer it covers the code: nothing to keep.
    expect(at(800, { explorer: 420 }).explorerWidth).toBe(420);
  });

  it("opens the Explorer as a drawer under 900", () => {
    expect(at(900).explorer).toBe("docked");
    expect(at(899).explorer).toBe("drawer");
    // Its column going does not bring the conversation back beside the code: narrower never shows more.
    for (const window of [899, 864, 720]) expect(at(window).chat).toBe("dock");
  });
});

describe("the Editor's memory", () => {
  it("clamps a stored layout", () => {
    localStorage.setItem("zwiim.desktop.editor", JSON.stringify({ explorer: 9999, chat: 1 }));
    expect(editorLayout()).toEqual({ explorer: 420, chat: 320, explorerHidden: false, chatHidden: false });
    rememberEditorLayout({ explorer: 300, chat: 500, explorerHidden: true, chatHidden: true });
    expect(editorLayout()).toEqual({ explorer: 300, chat: 500, explorerHidden: true, chatHidden: true });
  });

  it("keeps the worktrees in the Editor per host, dropping what is not an id", () => {
    localStorage.setItem("zwiim.desktop.in-editor.h1", JSON.stringify(["w1", 4]));
    expect(inEditor("h1")).toEqual(["w1"]);
    rememberInEditor("h2", ["w2"]);
    expect(inEditor("h2")).toEqual(["w2"]);
    expect(inEditor("h1")).toEqual(["w1"]);
  });
});
