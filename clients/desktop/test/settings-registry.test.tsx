import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { NativeBridge } from "@/lib/bridge";
import {
  landingTab,
  registryProblems,
  SETTINGS,
  TABS,
  visibleSettings,
  visibleTabs,
  type SettingDef,
  type SettingsContext,
  type TabDef,
} from "@/settings/registry";
import { searchSettings } from "@/settings/search";
import { FoldFinishedTurnsToggle } from "@/settings/general";
import { foldFinishedTurns } from "@/lib/prefs";
import { on } from "./ui";
import { spokenLeft } from "@/panels/Devices";

function bridge(extra: Partial<NativeBridge> = {}): NativeBridge {
  return {
    discover: vi.fn(async () => null),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: true, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u", email: null })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    ...extra,
  };
}

function ctx(over: Partial<SettingsContext> = {}): SettingsContext {
  return {
    bridge: bridge(),
    remote: false,
    account: { phase: "loading" } as unknown as SettingsContext["account"],
    updateHint: false,
    githubOffered: false,
    hostSettings: false,
    instructions: false,
    gitSettings: false,
    keepFolder: false,
    promptSettings: false,
    repositorySettings: false,
    advancedSettings: false,
    browser: false,
    extensions: false,
    steer: false,
    attachments: false,
    autoMerge: false,
    delegationSettings: false,
    explainChanges: false,
    ...over,
  };
}

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("settings registry", () => {
  it("declares every tab and setting once, each setting in a declared tab", () => {
    expect(registryProblems()).toEqual([]);
  });

  it("names an id used twice and a setting in an unknown tab", () => {
    const tab: TabDef = { ...TABS[0]! };
    const row: SettingDef = { ...SETTINGS.find((s) => s.tab === tab.id)! };
    const stray = { ...row, id: "stray", tab: "nowhere" } as unknown as SettingDef;
    expect(registryProblems([tab, tab], [row, row, stray])).toEqual([
      `tab "${tab.id}" is declared twice`,
      `setting "${row.id}" is declared twice`,
      `setting "stray" is in unknown tab "nowhere"`,
    ]);
  });

  it("lists 13 pages in two groups, This app first", () => {
    const all = ctx({
      bridge: bridge({ voice: {} as NativeBridge["voice"] }),
      githubOffered: true,
      hostSettings: true,
      instructions: true,
      gitSettings: true,
      promptSettings: true,
      repositorySettings: true,
      advancedSettings: true,
      browser: true,
      extensions: true,
    });
    const tabs = visibleTabs(all);
    expect(tabs.map((t) => [t.group, t.label])).toEqual([
      ["This app", "General"],
      ["This app", "Appearance"],
      ["This app", "Voice"],
      ["This app", "Account"],
      ["This Mac", "Agents & models"],
      ["This Mac", "Instructions"],
      ["This Mac", "Git & GitHub"],
      ["This Mac", "Repository"],
      ["This Mac", "Devices"],
      ["This Mac", "Browser"],
      ["This Mac", "Extensions"],
      ["This Mac", "Advanced"],
      ["This Mac", "About"],
    ]);
  });

  it("offers devices for this computer's host, and only the connection for a remote one", () => {
    expect(ids(visibleTabs(ctx()))).toEqual(["general", "appearance", "account", "agents", "devices", "advanced", "about"]);
    const link = {} as SettingsContext["link"];
    const remote = ctx({ remote: true, link, githubOffered: true });
    expect(ids(visibleTabs(remote))).toEqual(["general", "appearance", "account", "agents", "git", "devices", "advanced", "about"]);
    expect(ids(visibleSettings("devices", remote))).toEqual(["connection-mode"]);
    expect(ids(visibleSettings("devices", ctx()))).not.toContain("connection-mode");
    expect(ids(visibleTabs(ctx({ remote: true })))).not.toContain("devices");
  });

  it("keeps the models' defaults on Agents & models where the host keeps shared settings", () => {
    expect(searchSettings("thinking", ctx({ hostSettings: true })).map((h) => h.target)).toContainEqual({
      tab: "agents",
      settingId: "codex-effort",
    });
    expect(ids(visibleSettings("agents", ctx()))).toEqual(["agents-summary", "agent-sign-in"]);
  });

  it("offers Git & GitHub for any of GitHub, branches, pushing or auto-merge", () => {
    expect(ids(visibleTabs(ctx()))).not.toContain("git");
    for (const over of [{ githubOffered: true }, { gitSettings: true }, { advancedSettings: true }, { autoMerge: true }]) {
      expect(ids(visibleTabs(ctx(over)))).toContain("git");
    }
    expect(searchSettings("prefix", ctx({ gitSettings: true })).map((h) => h.target)).toContainEqual({
      tab: "git",
      settingId: "branch-prefix",
    });
    expect(searchSettings("upstream", ctx({ advancedSettings: true })).map((h) => h.target)).toContainEqual({
      tab: "git",
      settingId: "push-sets-upstream",
    });
  });

  it("finds the delegation switch on Agents & models where the host has it", () => {
    for (const q of ["delegate", "delegation", "subagent"]) {
      expect(searchSettings(q, ctx({ delegationSettings: true })).map((h) => h.target)).toContainEqual({
        tab: "agents",
        settingId: "delegation",
      });
    }
    expect(searchSettings("delegate", ctx()).map((h) => h.target)).not.toContainEqual({
      tab: "agents",
      settingId: "delegation",
    });
  });

  it("folds the pull request and branch prompts into Instructions", () => {
    expect(ids(visibleTabs(ctx({ promptSettings: true })))).toContain("instructions");
    expect(ids(visibleSettings("instructions", ctx({ promptSettings: true })))).toEqual([
      "prompt-pull-request",
      "prompt-branch-name",
    ]);
    expect(ids(visibleSettings("instructions", ctx({ instructions: true, promptSettings: true })))).toEqual([
      "instructions-general",
      "instructions-conflicts",
      "prompt-pull-request",
      "prompt-branch-name",
      "instructions-repo-general",
      "instructions-repo-conflicts",
    ]);
  });

  it("moves diagnostics to Advanced, offered on any host", () => {
    expect(ids(visibleSettings("advanced", ctx()))).toEqual(["diagnostics"]);
    expect(ids(visibleSettings("advanced", ctx({ advancedSettings: true })))).toEqual([
      "terminal-scrollback",
      "host-folders",
      "diagnostics",
    ]);
  });

  it("offers a setting only where this window can do it", () => {
    expect(ids(visibleSettings("general", ctx()))).toEqual([
      "send-key",
      "fold-finished-turns",
      "always-show-context",
      "turn-sound",
    ]);
    const login = { status: vi.fn(), set: vi.fn() };
    const notifier = { notify: vi.fn() };
    expect(ids(visibleSettings("general", ctx({ bridge: bridge({ hostLogin: login, notifier }) })))).toEqual([
      "send-key",
      "fold-finished-turns",
      "always-show-context",
      "turn-notify",
      "turn-sound",
    ]);
    expect(ids(visibleSettings("devices", ctx({ bridge: bridge({ hostLogin: login }) })))).toEqual(
      expect.arrayContaining(["host-login", "keep-reachable"]),
    );
    expect(ids(visibleSettings("devices", ctx({ remote: true, bridge: bridge({ hostLogin: login }) })))).not.toContain(
      "keep-reachable",
    );
    expect(ids(visibleSettings("general", ctx({ remote: true, bridge: bridge({ hostLogin: login }) })))).toEqual([
      "send-key",
      "fold-finished-turns",
      "always-show-context",
      "turn-sound",
    ]);
    expect(ids(visibleSettings("appearance", ctx()))).toEqual([
      "palette",
      "theme",
      "soft-dark",
      "color-vision",
      "reduce-motion",
      "code-font",
      "code-ligatures",
      "code-theme",
      "editor-theme",
      "terminal-font",
      "terminal-size",
      "markdown-style",
    ]);
    const zoom = { set: vi.fn() };
    expect(ids(visibleSettings("appearance", ctx({ bridge: bridge({ zoom }) })))).toContain("zoom");
  });

  it("tags the rows that break their page's scope", () => {
    const tag = (id: string) => SETTINGS.find((s) => s.id === id)?.scope;
    expect(tag("host-login")).toBe("This Mac only");
    expect(tag("keep-reachable")).toBe("This Mac only");
    expect(tag("browser-downloads")).toBe("This Mac only");
    expect(tag("auto-merge")).toBe("This computer");
    expect(tag("browser-auto-open")).toBe("This computer");
    expect(tag("send-key")).toBeUndefined();
  });

  it("lands old links where their settings went", () => {
    expect(landingTab("models")).toBe("agents");
    expect(landingTab("prompts")).toBe("instructions");
    expect(landingTab("github")).toBe("git");
    expect(landingTab("connection")).toBe("devices");
    expect(landingTab("advanced", "push-sets-upstream")).toBe("git");
    expect(landingTab("prompts", "prompt-pull-request")).toBe("instructions");
    expect(landingTab("about", "diagnostics")).toBe("advanced");
    expect(landingTab("repository", "preview-urls")).toBe("repository");
    expect(landingTab("general")).toBe("general");
  });

  it("offers the archive folder switch in Git where the host can keep a folder", () => {
    expect(ids(visibleSettings("git", ctx({ gitSettings: true })))).not.toContain("archive-deletes-checkout");
    expect(ids(visibleSettings("git", ctx({ gitSettings: true, keepFolder: true })))).toContain("archive-deletes-checkout");
  });

  it("offers the Auto-merge toggle in Git where the host can turn auto-merge on", () => {
    expect(ids(visibleSettings("git", ctx({ gitSettings: true })))).not.toContain("auto-merge");
    expect(ids(visibleSettings("git", ctx({ gitSettings: true, autoMerge: true })))).toContain("auto-merge");
    expect(searchSettings("automerge", ctx({ gitSettings: true, autoMerge: true })).map((h) => h.target)).toContainEqual({
      tab: "git",
      settingId: "auto-merge",
    });
  });

  it("points at an update from About only while one is waiting", () => {
    const about = TABS.find((t) => t.id === "about")!;
    expect(about.hint?.(ctx())).toBeNull();
    expect(about.hint?.(ctx({ updateHint: true }))).toBe("Update available");
  });
});

describe("searching settings", () => {
  const targets = (q: string, c = ctx()) => searchSettings(q, c).map((h) => h.target);

  it("finds a setting by a keyword, naming its tab", () => {
    const [hit] = searchSettings("light", ctx());
    expect(hit?.target).toEqual({ tab: "appearance", settingId: "theme" });
    expect(hit?.tabLabel).toBe("Appearance");
  });

  it("finds Palette and Reduce motion by their keywords", () => {
    expect(targets("warm")).toContainEqual({ tab: "appearance", settingId: "palette" });
    expect(targets("animation")).toContainEqual({ tab: "appearance", settingId: "reduce-motion" });
  });

  it("finds Finished turns start folded in General, by its title or by tool calls", () => {
    const fold = { tab: "general", settingId: "fold-finished-turns" };
    expect(targets("finished turns")[0]).toEqual(fold);
    expect(targets("tool calls")).toContainEqual(fold);
  });

  it("finds a tab by its label or keywords", () => {
    expect(targets("about")[0]).toEqual({ tab: "about" });
    expect(targets("codex")).toContainEqual({ tab: "agents" });
  });

  it("marks what matched in the title", () => {
    const [hit] = searchSettings("them", ctx());
    const { container } = render(<span>{hit!.title}</span>);
    expect(container.querySelector("mark")?.textContent).toBe("Them");
  });

  it("finds only what this window offers", () => {
    expect(targets("devices")).toContainEqual({ tab: "devices" });
    expect(targets("devices", ctx({ remote: true }))).not.toContainEqual({ tab: "devices" });
    expect(targets("startup")).toEqual([]);
  });

  it("finds nothing for an empty query", () => {
    expect(searchSettings("  ", ctx())).toEqual([]);
  });
});

describe("pairing countdown", () => {
  it("is said in minutes, then the last half minute", () => {
    expect(spokenLeft(292)).toBe("5 minutes");
    expect(spokenLeft(61)).toBe("2 minutes");
    expect(spokenLeft(60)).toBe("1 minute");
    expect(spokenLeft(31)).toBe("1 minute");
    expect(spokenLeft(30)).toBe("less than 30 seconds");
  });
});

describe("Finished turns start folded", () => {
  const meta = { id: "fold-finished-turns", tab: "general" as const, title: "Finished turns start folded" };
  it("is on by default and turns off from its row", () => {
    window.localStorage.clear();
    expect(foldFinishedTurns()).toBe(true);
    render(<FoldFinishedTurnsToggle setting={meta} />);
    const box = screen.getByTestId<HTMLInputElement>("fold-finished-turns");
    expect(on(box)).toBe(true);
    fireEvent.click(box);
    expect(foldFinishedTurns()).toBe(false);
    cleanup();
    window.localStorage.clear();
  });

  it("starts off for someone who had every tool call shown", () => {
    window.localStorage.setItem("zwiim.desktop.expand_tool_calls", "true");
    expect(foldFinishedTurns()).toBe(false);
    window.localStorage.clear();
  });
});
