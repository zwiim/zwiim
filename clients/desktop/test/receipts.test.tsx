// An answered approval leaves a one-line receipt in the live chat, and only
// there: it is never saved, so the chat reopened shows none.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient, HostController, type AgentRequest, type SessionSnapshot } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { receiptOf } from "@/panels/activity/Receipt";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const permission: AgentRequest = {
  kind: "permission",
  request_id: "r1",
  title: "Run cargo test",
  tool: { tool_call_id: null, kind: "execute", text: null, diffs: [], command: "cargo test -p host" },
  plan_markdown: null,
  options: [
    { option_id: "once", name: "Allow", kind: "allow_once" },
    { option_id: "always", name: "Always Allow", kind: "allow_always" },
    { option_id: "no", name: "Reject", kind: "reject_once" },
  ],
};

describe("receiptOf", () => {
  const at = "2026-11-30T08:21:00Z";
  it("says what was allowed or denied, and on what", () => {
    const answer = (option_id: string) => ({ kind: "permission" as const, answer: { option_id } });
    expect(receiptOf(permission, answer("once"), at)).toMatchObject({ ok: true, said: "Allowed", about: "cargo test -p host", code: true });
    expect(receiptOf(permission, answer("always"), at)).toMatchObject({ ok: true, said: "Always allowed" });
    expect(receiptOf(permission, answer("no"), at)).toMatchObject({ ok: false, said: "Denied", about: "cargo test -p host" });
  });

  it("words a question, a plan and a connector call", () => {
    const question: AgentRequest = { kind: "question", request_id: "q", questions: [] };
    expect(
      receiptOf(question, { kind: "question", answer: { answers: [{ question_id: "a", labels: ["Run them one at a time"] }] } }, at),
    ).toMatchObject({ ok: true, said: "Answered", about: "Run them one at a time" });
    expect(receiptOf(question, { kind: "question", answer: { answers: [], declined: true } }, at)).toMatchObject({
      ok: false,
      said: "Skipped the question",
    });
    const plan: AgentRequest = { kind: "plan_approval", request_id: "p", plan_markdown: "# Plan" };
    expect(receiptOf(plan, { kind: "plan_approval", answer: { decision: "approve" } }, at)?.said).toBe("Approved the plan");
    expect(receiptOf(plan, { kind: "plan_approval", answer: { decision: "abandon" } }, at)?.ok).toBe(false);
    const connector: AgentRequest = {
      kind: "connector_approval",
      request_id: "c",
      binding_hash: "h",
      connector: { label: "DeepWiki", slug: "deepwiki" },
      tool: { name: "ask_question", title: null },
      risk: "read",
      preview: "{}",
      expires_at: at,
      answers: ["once", "deny"],
    };
    expect(receiptOf(connector, { kind: "connector_approval", answer: { decision: "deny", binding_hash: "h" } }, at)).toMatchObject({
      ok: false,
      said: "Denied",
      about: "DeepWiki · ask_question",
    });
  });
});

const snapshot = (extra: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  status: "prompting",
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

async function open(t: FakeTransport) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <SessionPanel workspaceId="w1" sessionId="s1" onSessionStarted={() => {}} />
    </HostProvider>,
  );
  await tick();
  const frame = (f: object) => act(async () => t.frame({ subscription_id: "sub-1", session_id: "s1", ...f } as never));
  return { controller, frame };
}

describe("approval receipts", () => {
  it("leaves a receipt in the live chat once answered, and none after a reload", async () => {
    const t = new FakeTransport();
    t.handlers["session.respond"] = () => ({});
    const first = await open(t);
    await first.frame({
      type: "snapshot",
      epoch: "e",
      event_seq: 1,
      snapshot: snapshot({ pending_user_message: { message_id: "u1", blocks: [{ type: "text", text: "test it" }] } }),
    });
    await first.frame({ type: "event", event: { session_id: "s1", seq: 2, type: "agent.request", payload: permission } });
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await act(() => tick());
    const receipt = screen.getByTestId("approval-receipt");
    expect(receipt.textContent).toContain("Allowed:");
    expect(receipt.textContent).toContain("cargo test -p host");
    expect(receipt.querySelector(".lucide-check")).toBeTruthy();
    expect(receipt.getAttribute("role")).toBe("status");
    // Nothing of it goes to the Host but the answer.
    expect(t.calls.filter((c) => c.op === "session.respond")).toHaveLength(1);
    first.controller.dispose();
    cleanup();

    // Reopened: the history has no receipts.
    const again = await open(new FakeTransport());
    await again.frame({ type: "snapshot", epoch: "e", event_seq: 3, snapshot: snapshot() });
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    again.controller.dispose();
  });

  it("clears a turn's receipts when the next message starts a turn", async () => {
    const t = new FakeTransport();
    t.handlers["session.respond"] = () => ({});
    const { controller, frame } = await open(t);
    await frame({
      type: "snapshot",
      epoch: "e",
      event_seq: 1,
      snapshot: snapshot({ pending_user_message: { message_id: "u1", blocks: [{ type: "text", text: "test it" }] } }),
    });
    await frame({ type: "event", event: { session_id: "s1", seq: 2, type: "agent.request", payload: permission } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await act(() => tick());
    expect(screen.getByTestId("approval-receipt").textContent).toContain("Denied:");
    expect(screen.getByTestId("approval-receipt").querySelector(".lucide-x")).toBeTruthy();
    await frame({ type: "event", event: { session_id: "s1", seq: 3, type: "agent.turn_complete", payload: { stop_reason: "end_turn" } } });
    expect(screen.getByTestId("approval-receipt")).toBeTruthy();
    await frame({
      type: "event",
      event: { session_id: "s1", seq: 4, type: "agent.user_message", payload: { message_id: "u2", blocks: [{ type: "text", text: "more" }] } },
    });
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    controller.dispose();
  });
});
