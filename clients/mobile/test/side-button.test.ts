import type { SessionView } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import {
  canDragSideButton,
  clampBottom,
  fanDirection,
  invertedListInset,
  offeredTool,
  SIDE_EDGE_GAP,
  SideButtonStore,
} from "../src/sessions/side-button";
import { SIDE_BUTTON_DEFAULT_BOTTOM } from "../src/constants";

describe("clampBottom", () => {
  it("keeps a stored spot inside the track", () => {
    expect(clampBottom(88, 600, 120)).toBe(88);
    expect(clampBottom(900, 600, 120)).toBe(600 - 120 - SIDE_EDGE_GAP);
    expect(clampBottom(-40, 600, 120)).toBe(SIDE_EDGE_GAP);
  });

  it("clamps into a track too short for the stored spot", () => {
    expect(clampBottom(300, 100, 120)).toBe(SIDE_EDGE_GAP);
  });
});

describe("fanDirection", () => {
  it("opens up from the lower half and down from the upper half", () => {
    expect(fanDirection(40, 600, 120)).toBe("up");
    expect(fanDirection(450, 600, 120)).toBe("down");
  });
});

describe("canDragSideButton", () => {
  it("locks the drag while the agent works", () => {
    expect(canDragSideButton({ attach: "live", agentStatus: "prompting" } as SessionView)).toBe(false);
    expect(canDragSideButton({ attach: "live", agentStatus: "connected" } as SessionView)).toBe(true);
    expect(canDragSideButton(undefined)).toBe(true);
  });
});

describe("SideButtonStore", () => {
  function fakePrefs(kept: number | null) {
    const writes: number[] = [];
    return {
      writes,
      prefs: { sideButton: async () => kept, setSideButton: async (b: number) => void writes.push(b) },
    };
  }

  it("starts at the default, loads the kept spot, keeps a new one rounded", async () => {
    const { prefs, writes } = fakePrefs(140);
    const store = new SideButtonStore(prefs);
    expect(store.bottom).toBe(SIDE_BUTTON_DEFAULT_BOTTOM);
    await store.load();
    expect(store.bottom).toBe(140);
    store.set(201.6);
    expect(store.bottom).toBe(202);
    expect(writes).toEqual([202]);
  });

  it("keeps the default when nothing is kept, and the new spot when the write fails", async () => {
    const store = new SideButtonStore({
      sideButton: async () => null,
      setSideButton: async () => {
        throw new Error("vault");
      },
    });
    await store.load();
    expect(store.bottom).toBe(SIDE_BUTTON_DEFAULT_BOTTOM);
    store.set(50);
    expect(store.bottom).toBe(50);
  });
});

describe("offeredTool", () => {
  it("closes the drawer when its tool is no longer offered", () => {
    // The PR panel after Continue: the PR tool is gone.
    expect(offeredTool("pr", ["changes", "files", "terminal"])).toBeNull();
    expect(offeredTool("files", ["changes", "files", "terminal"])).toBe("files");
    expect(offeredTool(null, ["changes"])).toBeNull();
  });
});

describe("invertedListInset", () => {
  it("pads the right edge on iOS, which inverts the list vertically only", () => {
    expect(invertedListInset("ios", 48)).toEqual({ paddingRight: 48 });
  });

  it("pads the left side of the content on Android, whose inverted list is mirrored on both axes", () => {
    expect(invertedListInset("android", 48)).toEqual({ paddingLeft: 48 });
  });
});
