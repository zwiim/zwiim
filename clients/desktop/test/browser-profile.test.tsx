// The Browser's ⋯ menu clears the profile the shown tab uses, after a
// confirm that names it: the one every workspace shares, or this
// workspace's own.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type BrowserTab } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { BrowserAddressRow, type AddressMenu } from "@/panels/BrowserChrome";
import { ClearProfileDialog } from "@/panels/BrowserProfile";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);

const tab = (more: Partial<BrowserTab> = {}): BrowserTab => ({
  tab_id: "a",
  owner: { kind: "session", session_id: "s1" },
  url: "https://mail.google.com/",
  title: "Gmail",
  position: 0,
  loading: false,
  discarded: false,
  crashed: false,
  ...more,
});

const menu = (more: Partial<AddressMenu> = {}): AddressMenu => ({
  find() {},
  zoom: { value: 1, set() {} },
  reloadOnSave: null,
  preview() {},
  record: null,
  print() {},
  downloads() {},
  clearProfile: null,
  signIn: null,
  ...more,
});

function row(m: AddressMenu) {
  const t = new FakeTransport();
  t.handlers["settings.get"] = () => ({ values: {} });
  render(
    <HostProvider value={new HostController(new HostClient({ transport: t }))}>
      <BrowserAddressRow tab={tab()} inputRef={{ current: null }} disabled={false} shield={null} onGo={async () => {}} onStep={async () => {}} onPick={null} picking={false} menu={m} />
    </HostProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "More browser actions" }));
}

async function confirm(profile: "own" | null, owner: BrowserTab["owner"] = tab().owner) {
  const t = new FakeTransport();
  t.handlers["repository.settings.get"] = () => ({ values: { "browser.profile": profile } });
  t.handlers["browser.profile.clear"] = () => ({ cookies: 3, shared: profile !== "own" });
  const onClose = vi.fn();
  render(
    <HostProvider value={new HostController(new HostClient({ transport: t }))}>
      <ClearProfileDialog tab={tab({ owner })} scope="google" workspaceId="w1" onClose={onClose} />
    </HostProvider>,
  );
  await act(() => tick());
  return { t, onClose };
}

describe("clearing the browser profile", () => {
  it("offers Google's cookies or all of them, where the Mac allows it", () => {
    const clearProfile = vi.fn();
    row(menu({ clearProfile }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear Google cookies…" }));
    expect(clearProfile).toHaveBeenCalledWith("google");
    cleanup();
    row(menu({ clearProfile }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear cookies…" }));
    expect(clearProfile).toHaveBeenLastCalledWith("all");
    cleanup();
    row(menu());
    expect(screen.queryByRole("menuitem", { name: "Clear cookies…" })).toBeNull();
  });

  it("names the shared profile and clears it", async () => {
    const { t, onClose } = await confirm(null);
    expect(t.calls.find((c) => c.op === "repository.settings.get")!.params).toEqual({ workspace_id: "w1" });
    expect(screen.getByText(/shared by all workspaces/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear Google cookies" }));
    await act(() => tick());
    expect(t.calls.find((c) => c.op === "browser.profile.clear")!.params).toEqual({ tab_id: "a", scope: "google" });
    expect(onClose).toHaveBeenCalled();
  });

  it("names a workspace's own profile", async () => {
    await confirm("own");
    expect(screen.getByText(/this workspace's own browser profile/)).toBeTruthy();
  });

  it("knows the person's own tabs are in the shared profile without asking", async () => {
    const { t } = await confirm("own", { kind: "personal" });
    expect(screen.getByText(/shared by all workspaces/)).toBeTruthy();
    expect(t.calls.some((c) => c.op === "repository.settings.get")).toBe(false);
  });
});
