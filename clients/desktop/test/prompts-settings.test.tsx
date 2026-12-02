import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, MAX_PROMPT_BYTES } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberWelcomed } from "@/lib/prefs";
import { FakeTransport, hostHello, tick } from "./fakes";
import { openMenu, openSettings, settingRow } from "./ui";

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
    signIn: vi.fn(async () => ({ user_id: "u", email: null })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
  };
}

type Value = string | boolean | null;

/** A Host keeping `values`; `settings.update` merges into them. */
function host(values: Record<string, Value> = {}) {
  const t = new FakeTransport();
  const kept = { ...values };
  t.handlers["settings.get"] = () => ({ values: { ...kept } });
  t.handlers["settings.update"] = (p: { values: Record<string, Value> }) => {
    Object.assign(kept, p.values);
    return { values: { ...kept } };
  };
  return t;
}

async function mount(t: FakeTransport) {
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

const updates = (t: FakeTransport) => t.calls.filter((c) => c.op === "settings.update").map((c) => c.params.values);

describe("prompt settings", () => {
  it("shows what the host keeps and saves the user's words when leaving a field", async () => {
    const t = host({ "prompts.branch_name": "Start with the ticket number." });
    const c = await mount(t);
    const dialog = openSettings("Instructions");
    await tick();
    expect((dialog.getByLabelText("When naming a branch") as HTMLTextAreaElement).value).toBe("Start with the ticket number.");

    const pr = dialog.getByLabelText("When opening a pull request");
    fireEvent.change(pr, { target: { value: "  Open drafts.\nStart the title with the area.  " } });
    fireEvent.blur(pr);
    await tick();
    // Leaving again with nothing new saves nothing again.
    fireEvent.blur(pr);
    await tick();
    expect(updates(t)).toEqual([{ "prompts.pull_request": "Open drafts.\nStart the title with the area." }]);
    c.dispose();
  });

  it("clears a prompt the user empties", async () => {
    const t = host({ "prompts.branch_name": "Start with the ticket number." });
    const c = await mount(t);
    const dialog = openSettings("Instructions");
    await tick();
    const field = dialog.getByLabelText("When naming a branch");
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.blur(field);
    await tick();
    expect(updates(t)).toEqual([{ "prompts.branch_name": null }]);
    c.dispose();
  });

  it("keeps a prompt too long for the host from being sent", async () => {
    const t = host();
    const c = await mount(t);
    const dialog = openSettings("Instructions");
    await tick();
    const field = dialog.getByLabelText("When opening a pull request");
    fireEvent.change(field, { target: { value: "é".repeat(MAX_PROMPT_BYTES / 2 + 1) } });
    fireEvent.blur(field);
    await tick();
    expect(settingRow("prompt-pull-request").getByRole("alert").textContent).toContain("Too long");
    expect(updates(t)).toEqual([]);
    c.dispose();
  });

  it("stays open once when a refused draft would be dropped, then closes on a second Escape", async () => {
    const t = host();
    const c = await mount(t);
    const dialog = openSettings("Instructions");
    await tick();
    const field = dialog.getByLabelText("When opening a pull request");
    fireEvent.change(field, { target: { value: "é".repeat(MAX_PROMPT_BYTES / 2 + 1) } });
    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(screen.getByTestId("settings-unsaved").textContent).toContain("isn't saved");
    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(updates(t)).toEqual([]);
    c.dispose();
  });

  it("holds a page switch once for a refused draft", async () => {
    const t = host();
    const c = await mount(t);
    const dialog = openSettings("Instructions");
    await tick();
    fireEvent.change(dialog.getByLabelText("When naming a branch"), {
      target: { value: "é".repeat(MAX_PROMPT_BYTES / 2 + 1) },
    });
    const nav = within(dialog.getByRole("navigation", { name: "Settings sections" }));
    fireEvent.click(nav.getByText("General"));
    expect(screen.getByRole("dialog", { name: "Settings" }).querySelector("h2")!.textContent).toBe("Instructions");
    expect(screen.getByTestId("settings-unsaved")).toBeTruthy();
    fireEvent.click(nav.getByText("General"));
    expect(screen.getByRole("dialog", { name: "Settings" }).querySelector("h2")!.textContent).toBe("General");
    c.dispose();
  });

  it("is not offered by a host without prompt settings", async () => {
    const t = host();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "settings.prompts") });
    const c = await mount(t);
    fireEvent.click(openMenu().getByRole("menuitem", { name: /^Settings/ }));
    const nav = within(screen.getByRole("navigation", { name: "Settings sections" }));
    fireEvent.click(nav.getByText("Instructions"));
    await tick();
    expect(screen.queryByLabelText("When opening a pull request")).toBeNull();
    c.dispose();
  });
});
