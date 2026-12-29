import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberWelcomed } from "@/lib/prefs";
import { FakeTransport, hostHello, tick } from "./fakes";
import { on, openMenu, openSettings } from "./ui";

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

/** A Host keeping `values`; `settings.update` merges into them. */
function host(values: Record<string, boolean | null> = {}) {
  const t = new FakeTransport();
  const kept = { ...values };
  t.handlers["settings.get"] = () => ({ values: { ...kept } });
  t.handlers["settings.update"] = (p: { values: Record<string, boolean | null> }) => {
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

describe("delegation setting", () => {
  it("shows the delegation switch off when the host has it", async () => {
    const t = host({ "delegation.enabled": false });
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    expect(dialog.getByText("Let agents delegate")).toBeTruthy();
    expect(on(dialog.getByTestId("delegation") as HTMLInputElement)).toBe(false);
    c.dispose();
  });

  it("turning delegation on asks the host", async () => {
    const t = host({ "delegation.enabled": false });
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    fireEvent.click(dialog.getByTestId("delegation"));
    await tick();
    expect(updates(t)).toEqual([{ "delegation.enabled": true }]);
    expect(on(dialog.getByTestId("delegation") as HTMLInputElement)).toBe(true);
    c.dispose();
  });

  it("hides the delegation switch on an older host", async () => {
    const t = host();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "settings.delegation") });
    const c = await mount(t);
    fireEvent.click(openMenu().getByRole("menuitem", { name: /^Settings/ }));
    const nav = within(screen.getByRole("navigation", { name: "Settings sections" }));
    fireEvent.click(nav.getByText("Agents & models"));
    await tick();
    expect(screen.queryByTestId("delegation")).toBeNull();
    c.dispose();
  });
});

describe("explain changes setting", () => {
  it("is off until turned on", async () => {
    const t = host();
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    const toggle = () => dialog.getByTestId("explain-changes") as HTMLInputElement;
    expect(on(toggle())).toBe(false);
    fireEvent.click(toggle());
    await tick();
    expect(updates(t)).toEqual([{ "review.explain_changes": true }]);
    expect(on(toggle())).toBe(true);
    c.dispose();
  });

  it("is not there on an older host", async () => {
    const t = host();
    t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "workspace.review_reasons") });
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    expect(dialog.queryByTestId("explain-changes")).toBeNull();
    c.dispose();
  });
});
