import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient, HostController, type SessionSnapshot, type SessionSummary } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

afterEach(() => {
  cleanup();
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
  it("starts without a workspace_id, and takes no files before its first send", async () => {
    const t = new FakeTransport();
    t.handlers["session.start"] = () => ({ session_id: "f1" });
    const { controller, started } = await mount(t, null);
    expect(screen.getByTestId("new-session-hint").textContent).toBe("Ask Claude Code anything");
    expect(attachButton().disabled).toBe(true);
    expect(attachButton().title).toBe("Files can be attached after the first message");
    expect(screen.queryByLabelText(/^Connectors/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
    fireEvent.click(screen.getByLabelText("Send"));
    await waitFor(() => expect(started).toEqual(["f1"]));
    expect(t.calls.find((c) => c.op === "session.start")!.params).not.toHaveProperty("workspace_id");
    controller.dispose();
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
    expect(screen.queryByLabelText(/^Connectors/)).toBeNull();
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
