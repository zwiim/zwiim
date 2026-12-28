import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, ZwiimClientError, type SessionSnapshot, type SessionSummary } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { rememberReduceMotion } from "@/lib/prefs";
import { LANDING_OUT_MS } from "@/constants";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

const free = (extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: "f1",
  workspace_id: null,
  title: "A chat",
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "2026-12-24T00:00:00Z",
  updated_at: "2026-12-24T00:00:00Z",
  ...extra,
});

const snapshot = (extra: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  status: "connected",
  live_message: null,
  tool_calls: [],
  pending_request: null,
  pending_user_message: null,
  last_error: null,
  usage: null,
  options: null,
  commands: [],
  ...extra,
});

async function mount(t: FakeTransport, sessionId: string | null) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  const started: string[] = [];
  render(
    <HostProvider value={controller}>
      <SessionPanel workspaceId={null} sessionId={sessionId} onSessionStarted={(id) => started.push(id)} />
    </HostProvider>,
  );
  await tick();
  return { controller, started };
}

const attachButton = () => screen.getByLabelText("Attach files") as HTMLButtonElement;

describe("a session with no workspace", () => {
  it("starts without a workspace_id", async () => {
    const t = new FakeTransport();
    t.handlers["session.start"] = () => ({ session_id: "f1" });
    const { controller, started } = await mount(t, null);
    expect(screen.getByRole("heading", { name: "What do you want to work on?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Connectors/ })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
    fireEvent.click(screen.getByLabelText("Send"));
    await waitFor(() => expect(started).toEqual(["f1"]));
    expect(t.calls.find((c) => c.op === "session.start")!.params).not.toHaveProperty("workspace_id");
    expect(t.calls.find((c) => c.op === "session.start")!.params).not.toHaveProperty("draft_id");
    controller.dispose();
  });

  it("uploads its first message's files into one draft, which the start names", async () => {
    const t = new FakeTransport();
    let drafts = 0;
    t.handlers["attachments.upload"] = (p) => ({
      attachment_id: `a${++drafts}`,
      name: p.name,
      size: 4,
      mime_type: "x",
      draft_id: "2026-12-24/0123456789abcdef0123456789abcdef",
    });
    t.handlers["session.start"] = () => ({ session_id: "f1" });
    const { controller, started } = await mount(t, null);
    expect(attachButton().disabled).toBe(false);
    expect(attachButton().title).toMatch(/^Attach files/);
    const pdf = (name: string) => new File([new Uint8Array([37, 80, 68, 70])], name, { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("attachment-input"), { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "read these" } });
    fireEvent.click(screen.getByLabelText("Send"));
    await waitFor(() => expect(started).toEqual(["f1"]));
    const uploads = t.calls.filter((c) => c.op === "attachments.upload").map((c) => c.params);
    expect(uploads).toEqual([
      { draft: true, name: "a.pdf", data: "JVBERg==" },
      { draft_id: "2026-12-24/0123456789abcdef0123456789abcdef", name: "b.pdf", data: "JVBERg==" },
    ]);
    expect(t.calls.find((c) => c.op === "session.start")!.params).toMatchObject({
      draft_id: "2026-12-24/0123456789abcdef0123456789abcdef",
      blocks: [
        { type: "text", text: "read these" },
        { type: "attachment", attachment_id: "a1" },
        { type: "attachment", attachment_id: "a2" },
      ],
    });
    controller.dispose();
  });

  describe("when the first start fails after its files went up", () => {
    const pdf = (name: string) => new File([new Uint8Array([37, 80, 68, 70])], name, { type: "application/pdf" });
    const attach = (...names: string[]) =>
      fireEvent.change(screen.getByTestId("attachment-input"), { target: { files: names.map(pdf) } });
    const send = () => {
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "read this" } });
      fireEvent.click(screen.getByLabelText("Send"));
    };

    /** A Host whose uploads make drafts d1, d2, ... and whose first start fails with `failure`. */
    function host(failure: ZwiimClientError) {
      const t = new FakeTransport();
      let made = 0;
      let files = 0;
      t.handlers["attachments.upload"] = (p) => ({
        attachment_id: `a${++files}`,
        name: p.name,
        size: 4,
        mime_type: "x",
        draft_id: p.draft_id ?? `2026-12-24/d${++made}`,
      });
      let starts = 0;
      t.handlers["session.start"] = () => {
        if (++starts === 1) throw failure;
        return { session_id: "f1" };
      };
      const ops = (op: string) => t.calls.filter((c) => c.op === op).map((c) => c.params);
      return { t, ops };
    }

    it("sends again into the same draft, without uploading again", async () => {
      const { t, ops } = host(new ZwiimClientError("internal", "no agent", 500));
      const { controller, started } = await mount(t, null);
      attach("a.pdf");
      send();
      await waitFor(() => expect(ops("session.start")).toHaveLength(1));
      await screen.findByText(/no agent/);
      fireEvent.click(screen.getByLabelText("Send"));
      await waitFor(() => expect(started).toEqual(["f1"]));
      expect(ops("attachments.upload")).toHaveLength(1);
      expect(ops("session.start").map((p) => p.draft_id)).toEqual(["2026-12-24/d1", "2026-12-24/d1"]);
      controller.dispose();
    });

    it.each(["not_found", "invalid_input"] as const)(
      "uploads to a new draft when the Host says %s of the one it named",
      async (code) => {
        const { t, ops } = host(new ZwiimClientError(code, "gone", 400));
        const { controller, started } = await mount(t, null);
        attach("a.pdf");
        send();
        await waitFor(() => expect(ops("session.start")).toHaveLength(1));
        await screen.findByText(/gone/);
        fireEvent.click(screen.getByLabelText("Send"));
        await waitFor(() => expect(started).toEqual(["f1"]));
        expect(ops("attachments.upload")).toEqual([
          { draft: true, name: "a.pdf", data: "JVBERg==" },
          { draft: true, name: "a.pdf", data: "JVBERg==" },
        ]);
        expect(ops("session.start").map((p) => p.draft_id)).toEqual(["2026-12-24/d1", "2026-12-24/d2"]);
        controller.dispose();
      },
    );

    it("starts a new draft once the last file uploaded to the old one is removed", async () => {
      const { t, ops } = host(new ZwiimClientError("internal", "no agent", 500));
      const { controller, started } = await mount(t, null);
      attach("a.pdf");
      send();
      await screen.findByText(/no agent/);
      fireEvent.click(screen.getByLabelText("Remove a.pdf"));
      attach("b.pdf");
      fireEvent.click(screen.getByLabelText("Send"));
      await waitFor(() => expect(started).toEqual(["f1"]));
      expect(ops("attachments.upload").map((p) => p.draft ?? p.draft_id)).toEqual([true, true]);
      expect(ops("session.start").map((p) => p.draft_id)).toEqual(["2026-12-24/d1", "2026-12-24/d2"]);
      controller.dispose();
    });
  });

  it("uploads later files into the session, which the Host stores in its folder", async () => {
    const t = new FakeTransport();
    t.handlers["attachments.upload"] = (p) => ({ attachment_id: "a1", name: p.name, size: 4, mime_type: "x" });
    t.handlers["session.follow_up"] = () => ({ outcome: "sent" });
    const { controller } = await mount(t, "f1");
    await t.feedEvent("session.changed", { session: free() });
    await act(async () =>
      t.frame({
        subscription_id: "sub-1",
        session_id: "f1",
        type: "snapshot",
        epoch: "e",
        event_seq: 1,
        snapshot: snapshot(),
      } as never),
    );
    expect(attachButton().disabled).toBe(false);
    expect(screen.getByRole("button", { name: /^Connectors/ })).toBeTruthy();
    fireEvent.change(screen.getByTestId("attachment-input"), {
      target: { files: [new File([new Uint8Array([37, 80, 68, 70])], "spec.pdf", { type: "application/pdf" })] },
    });
    fireEvent.change(screen.getByPlaceholderText(/^Send a message/), { target: { value: "read this" } });
    fireEvent.click(screen.getByLabelText("Send"));
    await waitFor(() => expect(t.calls.some((c) => c.op === "session.follow_up")).toBe(true));
    expect(t.calls.find((c) => c.op === "attachments.upload")!.params).toEqual({
      session_id: "f1",
      name: "spec.pdf",
      data: "JVBERg==",
    });
    controller.dispose();
  });

  it("hands a plan off or retries a failed turn only in a workspace, where the Host can", async () => {
    for (const workspaceId of ["w1", null]) {
      const t = new FakeTransport();
      const client = new HostClient({ transport: t });
      const controller = new HostController(client);
      client.start();
      await tick();
      render(
        <HostProvider value={controller}>
          <SessionPanel workspaceId={workspaceId} sessionId="s1" onSessionStarted={() => {}} />
        </HostProvider>,
      );
      await tick();
      await t.feedEvent("session.changed", { session: free({ session_id: "s1", workspace_id: workspaceId }) });
      const show = (extra: Partial<SessionSnapshot>, event_seq: number) =>
        act(async () =>
          t.frame({
            subscription_id: "sub-1",
            session_id: "s1",
            type: "snapshot",
            epoch: "e1",
            event_seq,
            snapshot: snapshot(extra),
          } as never),
        );
      await show({ pending_request: { kind: "plan_approval", request_id: "p1", plan_markdown: "1. do it" } as never }, 1);
      expect(screen.queryByText("Hand off") !== null).toBe(workspaceId !== null);
      await show({ last_error: { code: "agent_unreachable", message: "provider unreachable" } as never }, 2);
      expect(screen.queryByTestId("unreachable-card") !== null).toBe(workspaceId !== null);
      expect(screen.getByText(/provider unreachable/)).toBeTruthy();
      controller.dispose();
      cleanup();
    }
  });
});

describe("the first send from a landing (Swap)", () => {
  const send = (text = "hello") => {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
    fireEvent.click(screen.getByLabelText("Send"));
  };
  const landing = () => screen.getByTestId("landing");

  it("fades the landing where it stands, and shows the thread once the session started and the fade is done", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = new FakeTransport();
    t.handlers["session.start"] = () => ({ session_id: "f1" });
    const { controller, started } = await mount(t, null);
    expect(landing().className).not.toContain("animate-landing-out");
    send();
    await tick();
    // The session has started; the fade has not run its length.
    expect(t.calls.some((c) => c.op === "session.start")).toBe(true);
    expect(landing().className).toContain("animate-landing-out");
    expect(started).toEqual([]);
    await act(async () => void vi.advanceTimersByTime(LANDING_OUT_MS - 1));
    expect(started).toEqual([]);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(started).toEqual(["f1"]);
    controller.dispose();
  });

  it("waits for a slow start past the fade, and brings the landing back when it fails", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = new FakeTransport();
    t.handlers["session.start"] = () => {
      throw new Error("The Host refused");
    };
    const { controller, started } = await mount(t, null);
    send();
    await tick();
    await act(async () => void vi.advanceTimersByTime(LANDING_OUT_MS));
    expect(started).toEqual([]);
    expect(landing().className).not.toContain("animate-landing-out");
    expect(screen.getByRole("alert").textContent).toContain("The Host refused");
    controller.dispose();
  });

  it("does not wait, or fade, under reduced motion", async () => {
    rememberReduceMotion(true);
    const t = new FakeTransport();
    t.handlers["session.start"] = () => ({ session_id: "f1" });
    const { controller, started } = await mount(t, null);
    send();
    await waitFor(() => expect(started).toEqual(["f1"]));
    expect(landing().className).not.toContain("animate-landing-out");
    controller.dispose();
  });

  it("docks the thread's composer with a fade and focus, once, when the session arrives from a landing", async () => {
    const t = new FakeTransport();
    t.handlers["session.start"] = () => ({ session_id: "f1" });
    rememberReduceMotion(true);
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    function Shown() {
      const [id, setId] = useState<string | null>(null);
      const [arrived, setArrived] = useState<string | null>(null);
      return <SessionPanel workspaceId={null} sessionId={id} onSessionStarted={setId} arrived={arrived} onArrive={setArrived} />;
    }
    render(
      <HostProvider value={controller}>
        <Shown />
      </HostProvider>,
    );
    await tick();
    send();
    await waitFor(() => expect(screen.queryByTestId("landing")).toBeNull());
    const box = screen.getByTestId("composer");
    expect(box.parentElement!.parentElement!.parentElement!.className).toContain("animate-dock-in");
    expect(document.activeElement).toBe(box.querySelector("textarea"));
    controller.dispose();
  });

  it("does not dock a thread opened any other way", async () => {
    const t = new FakeTransport();
    const { controller } = await mount(t, "f1");
    expect(screen.getByTestId("composer").parentElement!.parentElement!.parentElement!.className).not.toContain("animate-dock-in");
    controller.dispose();
  });
});
