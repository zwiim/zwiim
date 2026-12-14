// The Browser's ⋯ menu lists what the shown tab downloaded: name, size and
// when, with Open, Show in Finder and Copy path for a Host on this
// computer, and only Copy name for one elsewhere.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type BrowserTab } from "@zwiim/sdk";
import { HostProvider, RemoteHostContext } from "@/lib/host-context";
import { BrowserAddressRow, type AddressMenu } from "@/panels/BrowserChrome";
import { BrowserDownloadsDialog } from "@/panels/BrowserDownloads";
import { FakeTransport, tick } from "./fakes";

const native = vi.hoisted(() => ({ tauri: true, open: vi.fn(async (_path: string) => {}), reveal: vi.fn(async (_path: string) => {}) }));
vi.mock("@/lib/bridge", async (o) => ({
  ...(await o<typeof import("@/lib/bridge")>()),
  isTauri: () => native.tauri,
  openDownload: native.open,
  revealPath: native.reveal,
}));

const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  native.tauri = true;
});

const tab = (more: Partial<BrowserTab> = {}): BrowserTab => ({
  tab_id: "a",
  owner: { kind: "session", session_id: "s1" },
  url: "https://example.com/",
  title: "Example",
  position: 0,
  loading: false,
  discarded: false,
  crashed: false,
  ...more,
});

const FOLDER = "/w/.zwiim/browser/ab12cd34";
const now = Date.now();
const files = [
  { name: "report.pdf", size: 23_000_000, modified_ms: now - 3 * 60_000 },
  { name: "setup.pkg", size: 512, modified_ms: now - 3 * 3_600_000 },
  { name: "site.webloc", size: 200, modified_ms: now - 4 * 3_600_000 },
  { name: "run.vbs", size: 100, modified_ms: now - 5 * 3_600_000 },
];

async function show(listed: { folder: string; files: typeof files }, { remote = false, owner = tab().owner } = {}) {
  const t = new FakeTransport();
  t.handlers["browser.downloads.list"] = () => listed;
  const controller = new HostController(new HostClient({ transport: t }));
  const onClose = vi.fn();
  render(
    <HostProvider value={controller}>
      <RemoteHostContext.Provider value={remote}>
        <BrowserDownloadsDialog tab={tab({ owner })} onClose={onClose} />
      </RemoteHostContext.Provider>
    </HostProvider>,
  );
  await act(() => tick());
  return { t, onClose };
}

const row = (name: string) => within(screen.getByRole("listitem", { name }));

describe("browser downloads", () => {
  it("opens from the ⋯ menu", async () => {
    const downloads = vi.fn();
    const menu: AddressMenu = {
      find() {},
      zoom: { value: 1, set() {} },
      reloadOnSave: null,
      preview() {},
      record: null,
      print() {},
      downloads,
      clearProfile: null,
      signIn: null,
    };
    const t = new FakeTransport();
    t.handlers["settings.get"] = () => ({ values: {} });
    const controller = new HostController(new HostClient({ transport: t }));
    render(
      <HostProvider value={controller}>
        <BrowserAddressRow tab={tab()} inputRef={{ current: null }} disabled={false} shield={null} onGo={async () => {}} onStep={async () => {}} onPick={null} picking={false} menu={menu} />
      </HostProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More browser actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Downloads…" }));
    expect(downloads).toHaveBeenCalledTimes(1);
  });

  it("lists the tab's files with their size and time, and says when there are none", async () => {
    const { t } = await show({ folder: FOLDER, files });
    expect(t.calls.find((c) => c.op === "browser.downloads.list")!.params).toEqual({ tab_id: "a" });
    expect(screen.getByRole("dialog", { name: "This chat's downloads" })).toBeTruthy();
    expect(row("report.pdf").getByText("23 MB · 3 min ago")).toBeTruthy();
    expect(row("setup.pkg").getByText("512 B · 3 h ago")).toBeTruthy();
    cleanup();

    await show({ folder: "/Users/me/Downloads", files: [] }, { owner: { kind: "personal" } });
    expect(screen.getByRole("dialog", { name: "Downloads" })).toBeTruthy();
    expect(screen.getByText("Nothing downloaded yet.")).toBeTruthy();
  });

  it("opens, shows and copies a file on this computer, but never opens a program", async () => {
    await show({ folder: FOLDER, files });
    fireEvent.click(row("report.pdf").getByRole("button", { name: "Open" }));
    expect(native.open).toHaveBeenCalledWith(`${FOLDER}/report.pdf`);
    fireEvent.click(row("report.pdf").getByRole("button", { name: "Show in Finder" }));
    expect(native.reveal).toHaveBeenCalledWith(`${FOLDER}/report.pdf`);
    fireEvent.click(row("report.pdf").getByRole("button", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith(`${FOLDER}/report.pdf`);
    // An installer, a link file or a script is shown in Finder, not opened.
    for (const name of ["setup.pkg", "site.webloc", "run.vbs"]) {
      expect(row(name).queryByRole("button", { name: "Open" })).toBeNull();
      expect(row(name).getByRole("button", { name: "Show in Finder" })).toBeTruthy();
    }
  });

  it("drops a list that arrives after a newer one", async () => {
    const t = new FakeTransport();
    let late: (l: unknown) => void = () => {};
    t.handlers["browser.downloads.list"] = (p: { tab_id: string }) =>
      p.tab_id === "a" ? new Promise((r) => (late = r)) : { folder: FOLDER, files: [files[1]!] };
    const controller = new HostController(new HostClient({ transport: t }));
    const at = (tab_id: string) => (
      <HostProvider value={controller}>
        <BrowserDownloadsDialog tab={tab({ tab_id })} onClose={() => {}} />
      </HostProvider>
    );
    const view = render(at("a"));
    await act(() => tick());
    view.rerender(at("b"));
    await act(() => tick());
    await act(async () => late({ folder: FOLDER, files }));
    expect(screen.getByText("setup.pkg")).toBeTruthy();
    expect(screen.queryByText("report.pdf")).toBeNull();
  });

  it("for a Host elsewhere, copies only the name", async () => {
    await show({ folder: "", files }, { remote: true });
    expect(row("report.pdf").queryByRole("button", { name: "Open" })).toBeNull();
    expect(row("report.pdf").queryByRole("button", { name: "Show in Finder" })).toBeNull();
    expect(row("report.pdf").queryByRole("button", { name: "Copy path" })).toBeNull();
    fireEvent.click(row("report.pdf").getByRole("button", { name: "Copy name" }));
    expect(writeText).toHaveBeenCalledWith("report.pdf");
    expect(screen.queryByText(/\/w\//)).toBeNull();
  });
});
