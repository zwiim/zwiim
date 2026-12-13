import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient, HostController, type PairRequest } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { LocalPairRequests, PairRequestPrompt } from "@/panels/PairRequestPrompt";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);

const request = (over: Partial<PairRequest> = {}): PairRequest => ({
  request_id: "r1",
  device_id: "phone-1",
  device_name: "Pixel 8",
  match_code: "4821",
  requested_at: "2026-12-14T10:00:00Z",
  reused: false,
  ...over,
});

/** The Host's waiting requests; a test changes them, then sends the feed's id-only event. */
async function shown(initial: PairRequest[] = []) {
  const waiting = [...initial];
  const t = new FakeTransport();
  t.handlers["device.pair_requests"] = () => ({ requests: [...waiting] });
  t.handlers["device.pair_answer"] = () => ({});
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <PairRequestPrompt />
    </HostProvider>,
  );
  await act(tick);
  const ask = async (r: PairRequest) => {
    const i = waiting.findIndex((w) => w.request_id === r.request_id);
    if (i >= 0) waiting[i] = r;
    else waiting.push(r);
    await act(() => t.feedEvent("device.pair_requested", { request_id: r.request_id }));
    await act(tick);
  };
  return { t, ask };
}

describe("a device asking to pair", () => {
  it("shows the device, its four digits, and Allow or Deny", async () => {
    const { ask } = await shown();
    expect(screen.queryByRole("dialog")).toBeNull();
    await ask(request());
    const dialog = screen.getByRole("dialog", { name: "Pixel 8 wants to connect to this Mac" });
    expect(dialog.textContent).toContain("Allow only if your phone shows 4821.");
    expect(dialog.textContent).not.toContain("Another phone");
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deny" })).toBeTruthy();
  });

  it("warns when another phone scanned the same code", async () => {
    const { ask } = await shown();
    await ask(request());
    await ask(request({ reused: true }));
    expect(screen.getByRole("alert").textContent).toBe("⚠ Another phone also scanned this code. Deny unless you're sure.");
  });

  it("says what to check when the pairing has no digits", async () => {
    const { ask } = await shown();
    await ask(request({ match_code: null }));
    expect(screen.getByRole("dialog").textContent).toContain("Allow only if you just scanned this Mac's code.");
  });

  it("answers Allow, and Deny on Escape", async () => {
    const { t } = await shown([request(), request({ request_id: "r2", device_name: "iPad" })]);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await act(tick);
    expect(t.calls.filter((c) => c.op === "device.pair_answer").map((c) => c.params)).toEqual([
      { request_id: "r1", allow: true },
    ]);
    // The next one waiting shows after it.
    const next = screen.getByRole("dialog", { name: "iPad wants to connect to this Mac" });
    fireEvent.keyDown(next, { key: "Escape" });
    await act(tick);
    expect(t.calls.filter((c) => c.op === "device.pair_answer").at(-1)!.params).toEqual({ request_id: "r2", allow: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows requests raised before it subscribed", async () => {
    await shown([request()]);
    expect(screen.getByRole("dialog", { name: "Pixel 8 wants to connect to this Mac" })).toBeTruthy();
  });

  it("goes away once the Host resolves the request", async () => {
    const { t } = await shown([request()]);
    await act(() => t.feedEvent("device.pair_resolved", { request_id: "r1", allowed: false }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("while the window shows another Mac", () => {
  it("asks this Mac's own Host, and lets it go when it closes", async () => {
    const t = new FakeTransport();
    t.handlers["device.pair_requests"] = () => ({ requests: [request()] });
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    let disposed = 0;
    const dispose = controller.dispose.bind(controller);
    controller.dispose = () => {
      disposed++;
      dispose();
    };
    const { unmount } = render(<LocalPairRequests connect={async () => controller} />);
    await act(tick);
    await act(tick);
    expect(screen.getByRole("dialog", { name: "Pixel 8 wants to connect to this Mac" })).toBeTruthy();
    unmount();
    expect(disposed).toBe(1);
  });
});
