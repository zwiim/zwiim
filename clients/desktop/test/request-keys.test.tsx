// The approval card's answers are numbered: 1–4 pick one, ↑↓ move between
// them, Enter picks, Esc denies (or declines, or backs out); typing in a box
// is never taken. The card docks above the composer.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type AgentRequest, type SessionSnapshot } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { RequestCard } from "@/panels/RequestCard";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);

const permission: AgentRequest = {
  kind: "permission",
  request_id: "r1",
  title: "Run cargo test",
  tool: { tool_call_id: null, kind: "execute", text: null, diffs: [], command: "cargo test" },
  plan_markdown: null,
  options: [
    { option_id: "once", name: "Allow", kind: "allow_once" },
    { option_id: "always", name: "Always Allow", kind: "allow_always" },
    { option_id: "no", name: "Reject", kind: "reject_once" },
  ],
};

const connector: AgentRequest = {
  kind: "connector_approval",
  request_id: "c1",
  binding_hash: "h",
  connector: { label: "DeepWiki", slug: "deepwiki" },
  tool: { name: "ask_question", title: null },
  risk: "read",
  preview: "{}",
  expires_at: "2026-11-30T09:00:00Z",
  answers: ["once", "session", "always", "deny"],
};

function card(request: AgentRequest) {
  const onAnswer = vi.fn(async () => {});
  render(
    <>
      <textarea aria-label="Composer" />
      <RequestCard request={request} onAnswer={onAnswer} />
    </>,
  );
  return onAnswer;
}
const press = (key: string, target: Element = document.body) => act(() => void fireEvent.keyDown(target, { key }));

describe("approval card keys", () => {
  it("numbers the answers and picks one by its number", async () => {
    const onAnswer = card(permission);
    const buttons = within(screen.getByTestId("request-card")).getAllByRole("button");
    expect(buttons.map((b) => b.querySelector("kbd")?.textContent)).toEqual(["1", "2", "3"]);
    await press("2");
    expect(onAnswer).toHaveBeenCalledWith({ kind: "permission", answer: { option_id: "always" } });
  });

  it("moves with the arrows and picks with Enter", async () => {
    const onAnswer = card(permission);
    const buttons = within(screen.getByTestId("request-card")).getAllByRole("button");
    await press("ArrowDown");
    expect(document.activeElement).toBe(buttons[1]);
    await press("ArrowDown", buttons[1]!);
    await press("ArrowUp", buttons[2]!);
    expect(document.activeElement).toBe(buttons[1]);
    await press("Enter", buttons[1]!);
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith({ kind: "permission", answer: { option_id: "always" } });
  });

  it("denies with Esc", async () => {
    const onAnswer = card(permission);
    await press("Escape");
    expect(onAnswer).toHaveBeenCalledWith({ kind: "permission", answer: { option_id: "no" } });
  });

  it("leaves keys typed in a box alone, so the composer can steer", async () => {
    const onAnswer = card(permission);
    const box = screen.getByLabelText("Composer");
    for (const key of ["1", "ArrowDown", "Enter", "Escape"]) await press(key, box);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("takes no keys from outside its session", async () => {
    const onAnswer = card(permission);
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    for (const key of ["1", "Enter", "Escape"]) await press(key, elsewhere);
    expect(onAnswer).not.toHaveBeenCalled();
    elsewhere.remove();
  });

  it("numbers a connector call's answers, 1 to 4, and Esc denies it", async () => {
    const onAnswer = card(connector);
    await press("4");
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "connector_approval", answer: { decision: "deny", binding_hash: "h" } });
    await press("3");
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "connector_approval", answer: { decision: "always", binding_hash: "h" } });
    await press("Escape");
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "connector_approval", answer: { decision: "deny", binding_hash: "h" } });
  });

  it("picks a question's option by its number, answers with Enter and declines with Esc", async () => {
    const onAnswer = card({
      kind: "question",
      request_id: "q1",
      questions: [
        {
          question_id: "a",
          header: "",
          question: "How should I fix it?",
          multi_select: false,
          options: [
            { label: "One at a time", description: "" },
            { label: "Own PTY each", description: "" },
          ],
        },
      ],
    } as AgentRequest);
    await press("2");
    expect(screen.getByRole("button", { name: /Own PTY each/ }).getAttribute("aria-pressed")).toBe("true");
    await press("Enter");
    expect(onAnswer).toHaveBeenLastCalledWith({
      kind: "question",
      answer: { answers: [{ question_id: "a", labels: ["Own PTY each"] }] },
    });
    await press("Escape");
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "question", answer: { answers: [], declined: true } });
  });

  it("approves a plan with 1, and Esc backs out of abandoning it", async () => {
    const onAnswer = card({ kind: "plan_approval", request_id: "p1", plan_markdown: "# Plan" });
    await press("2");
    expect(screen.getByTestId("confirm-abandon")).toBeTruthy();
    await press("Escape");
    expect(screen.queryByTestId("confirm-abandon")).toBeNull();
    await press("1");
    expect(onAnswer).toHaveBeenCalledWith({ kind: "plan_approval", answer: { decision: "approve" } });
  });
});

describe("approval card place", () => {
  it("docks above the composer, not at the end of the transcript", async () => {
    const t = new FakeTransport();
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
    const snapshot: SessionSnapshot = {
      status: "prompting",
      live_message: null,
      tool_calls: [],
      pending_request: permission,
      pending_user_message: null,
      last_error: null,
      usage: null,
      options: null,
      commands: [],
    };
    await act(async () =>
      t.frame({ subscription_id: "sub-1", session_id: "s1", type: "snapshot", epoch: "e", event_seq: 1, snapshot } as never),
    );
    const request = screen.getByTestId("request-card");
    expect(screen.getByTestId("transcript").contains(request)).toBe(false);
    // In the composer's column, right above the box.
    const composer = screen.getByTestId("composer");
    expect(composer.parentElement!.parentElement!.contains(request)).toBe(true);
    expect(request.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    controller.dispose();
  });
});
