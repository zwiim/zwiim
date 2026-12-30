// The app's keys with the caret in the code, on a Mac: Monaco has keys there that it has nowhere else.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" }));

import { platform } from "@/lib/platform";
import { SHORTCUTS } from "@/lib/shortcuts";
import { CodeText } from "@/panels/editor/code/CodeText";
import { codeInput, codeText, focusCode } from "./code";
import { KEY_CODES } from "./key-codes";

afterEach(cleanup);
const NAME = "Code of a.ts";
const show = (typed: boolean) => {
  render(<CodeText text={"one\ntwo\n"} path="a.ts" label={NAME} wrap={false} place={{ current: null }} epoch={0} mine={false} onChange={typed ? () => {} : undefined} />);
  focusCode(NAME);
};
function press(combo: string) {
  const parts = combo.split("+");
  const last = combo.endsWith("++") ? "+" : parts.pop()!;
  const has = (m: string) => parts.includes(m);
  const e = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: last.length === 1 ? last.toLowerCase() : last,
    keyCode: KEY_CODES[last] ?? last.toUpperCase().charCodeAt(0),
    metaKey: has("Mod") || has("Meta"),
    ctrlKey: has("Ctrl"),
    altKey: has("Alt"),
    shiftKey: has("Shift"),
  });
  act(() => void codeInput(NAME).dispatchEvent(e));
  return e.defaultPrevented;
}

describe.each([true, false])("the code, typed in: %s", (typed) => {
  it("leaves the app's keys, its find's and ⌘E to the app", () => {
    expect(platform()).toBe("macos");
    show(typed);
    const combos = SHORTCUTS.filter((s) => s.scope === "app").flatMap((s) => [s.combo, ...(s.aliases ?? [])]);
    const taken = [...combos, "Mod+E", "Mod+F", "Mod+Alt+F", "Mod+G", "Mod+Shift+G", "F1", "F3", "Shift+F3"].filter((c) => !(typed && c === "Mod+/") && press(c));
    expect(taken).toEqual([]);
    expect(codeText(NAME)).toBe("one\ntwo\n");
    expect(document.querySelector(".find-widget.visible")).toBeNull();
  });
});
