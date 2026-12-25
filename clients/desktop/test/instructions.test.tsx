import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CAPABILITIES,
  HostClient,
  HostController,
  ZwiimClientError,
  type UserInstructions,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberSelection, rememberWelcomed } from "@/lib/prefs";
import { DRAFT_SAVE_MS } from "@/settings/rows";
import { FakeTransport, hostHello, tick } from "./fakes";
import { openMenu, settingRow } from "./ui";

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.clear();
  rememberWelcomed();
});

function bridge(): NativeBridge {
  return {
    discover: vi.fn(async () => null),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: true, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u-me", email: "me@example.com" })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
  };
}

const workspace = (extra: Partial<WorkspaceInfo>): WorkspaceInfo => ({
  workspace_id: "root",
  name: "repo",
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
  ...extra,
});

const root = workspace({});
const worktree = workspace({
  workspace_id: "a",
  name: "repo-a",
  kind: "worktree",
  parent_workspace_id: "root",
  branch: "zwiim/a",
  base_branch: "main",
  base_commit: "0123456",
});

/** A Host with one repository and its worktree "a", and these instructions saved. */
function instructionsHost(saved: UserInstructions) {
  const t = new FakeTransport();
  t.handlers["workspace.list"] = () => [root, worktree];
  t.handlers["host.instructions"] = () => saved;
  t.handlers["host.instructions.set"] = () => saved;
  return t;
}

async function mount(t: FakeTransport) {
  // Desktop reopens worktree "a", as it would after a launch there.
  rememberSelection("h1", { workspaceId: "a", sessionId: null });
  const client = new HostClient({ transport: t, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <Workbench bridge={bridge()} />
    </HostProvider>,
  );
  await tick();
  return controller;
}

function openInstructions() {
  fireEvent.click(openMenu().getByRole("menuitem", { name: /^Settings/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Settings" }));
  fireEvent.click(within(dialog.getByRole("navigation", { name: "Settings sections" })).getByText("Instructions"));
  return dialog;
}

const field = (id: string) => settingRow(id).getByRole("textbox") as HTMLTextAreaElement;
const sets = (t: FakeTransport) => t.calls.filter((c) => c.op === "host.instructions.set").map((c) => c.params);

const empty: UserInstructions = { host: { general: null, resolve_conflicts: null }, workspaces: {} };

describe("instructions settings", () => {
  it("offers Instructions only when the Host serves them", async () => {
    const older = instructionsHost(empty);
    older.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "host.instructions") });
    const c = await mount(older);
    fireEvent.click(openMenu().getByRole("menuitem", { name: /^Settings/ }));
    const nav = within(screen.getByRole("navigation", { name: "Settings sections" }));
    // The page stays for the pull request and branch prompts.
    fireEvent.click(nav.getByText("Instructions"));
    await tick();
    expect(document.querySelector('[data-setting-id="instructions-general"]')).toBeNull();
    expect(older.calls.some((x) => x.op === "host.instructions")).toBe(false);
    c.dispose();
  });

  it("saves the Host-wide texts as they are typed, sending both, with a byte counter", async () => {
    const t = instructionsHost({ ...empty, host: { general: "Be brief.", resolve_conflicts: null } });
    const c = await mount(t);
    const dialog = openInstructions();
    await tick();
    expect(field("instructions-general").value).toBe("Be brief.");
    expect(settingRow("instructions-general").getByText("9 / 8192 bytes")).toBeTruthy();
    expect(dialog.getByText(/New chats use changes right away; open ones after a few idle minutes/)).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.change(field("instructions-conflicts"), { target: { value: "Keep our lockfile." } });
    fireEvent.blur(field("instructions-conflicts"));
    await tick();
    expect(sets(t)).toEqual([{ scope: "host", general: "Be brief.", resolve_conflicts: "Keep our lockfile." }]);
    expect(screen.getByTestId("settings-saved").textContent).toBe("Saved");
    c.dispose();
  });

  it("refuses to send over 8 KiB, and shows the Host's too_large under the field, keeping the text", async () => {
    const t = instructionsHost(empty);
    t.handlers["host.instructions.set"] = () => {
      throw new ZwiimClientError("too_large", "An instruction text is larger than 8 KiB", 413);
    };
    const c = await mount(t);
    openInstructions();
    await tick();
    fireEvent.change(field("instructions-general"), { target: { value: "é".repeat(4097) } });
    expect(settingRow("instructions-general").getByText("8194 / 8192 bytes").className).toContain("text-destructive");
    expect(settingRow("instructions-general").getByText("Too long to save. Shorten it to 8 KiB.")).toBeTruthy();
    fireEvent.blur(field("instructions-general"));
    await tick();
    expect(sets(t)).toEqual([]);
    fireEvent.change(field("instructions-general"), { target: { value: "Fine." } });
    fireEvent.blur(field("instructions-general"));
    await tick();
    expect(settingRow("instructions-general").getByRole("alert").textContent).toBe("Each text can be at most 8 KiB.");
    expect(field("instructions-general").value).toBe("Fine.");
    expect(screen.getByTestId("settings-saved").textContent).toBe("");
    c.dispose();
  });

  it("edits the selected worktree's repository, which its worktrees share", async () => {
    const t = instructionsHost({ ...empty, workspaces: { root: { general: null, resolve_conflicts: "Prefer main's schema." } } });
    const c = await mount(t);
    const dialog = openInstructions();
    await tick();
    expect(dialog.getByText("repo only")).toBeTruthy();
    expect(dialog.getByText(/Its worktrees use these too\./)).toBeTruthy();
    expect(field("instructions-repo-conflicts").value).toBe("Prefer main's schema.");
    fireEvent.change(field("instructions-repo-general"), { target: { value: "Run cargo test." } });
    fireEvent.blur(field("instructions-repo-general"));
    await tick();
    expect(sets(t)).toEqual([
      { scope: "workspace", workspace_id: "root", general: "Run cargo test.", resolve_conflicts: "Prefer main's schema." },
    ]);
    c.dispose();
  });

  it("lets go of focus when the field is disabled, showing what the host kept", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const t = instructionsHost(empty);
      // The Host keeps the text trimmed.
      t.handlers["host.instructions.set"] = (p: { general: string }) => ({
        ...empty,
        host: { general: p.general.trim(), resolve_conflicts: null },
      });
      const c = await mount(t);
      openInstructions();
      await tick();
      const general = field("instructions-general");
      fireEvent.focus(general);
      fireEvent.change(general, { target: { value: "Be brief.  " } });
      await act(async () => {
        vi.advanceTimersByTime(DRAFT_SAVE_MS);
      });
      await tick();
      // Still focused: what was typed stays.
      expect(field("instructions-general").value).toBe("Be brief.  ");
      // The Host drops away: the field is disabled and gets no blur.
      await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
      await tick();
      expect(field("instructions-general").disabled).toBe(true);
      expect(field("instructions-general").value).toBe("Be brief.");
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a draft when Escape closes settings before it saved", async () => {
    const t = instructionsHost(empty);
    const c = await mount(t);
    openInstructions();
    await tick();
    fireEvent.change(field("instructions-general"), { target: { value: "Write tests first." } });
    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(sets(t)).toEqual([{ scope: "host", general: "Write tests first.", resolve_conflicts: "" }]);
    c.dispose();
  });

  it("saves a draft a moment after typing stops, and when another page opens", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const t = instructionsHost(empty);
      const c = await mount(t);
      const dialog = openInstructions();
      await tick();
      fireEvent.change(field("instructions-general"), { target: { value: "Be brief." } });
      expect(sets(t)).toEqual([]);
      await act(async () => {
        vi.advanceTimersByTime(DRAFT_SAVE_MS);
      });
      expect(sets(t)).toEqual([{ scope: "host", general: "Be brief.", resolve_conflicts: "" }]);
      fireEvent.change(field("instructions-conflicts"), { target: { value: "Keep ours." } });
      fireEvent.click(within(dialog.getByRole("navigation", { name: "Settings sections" })).getByText("General"));
      await tick();
      expect(sets(t).at(-1)).toEqual({ scope: "host", general: "Be brief.", resolve_conflicts: "Keep ours." });
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
