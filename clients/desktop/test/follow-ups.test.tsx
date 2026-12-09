import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES,
  HostClient,
  HostController,
  type QueuedFollowUp,
  type SessionSnapshot,
  type SessionSummary,
} from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { rememberFollowUpMode } from "@/lib/prefs";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, hostHello, tick } from "./fakes";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

/** Mod+Shift+Enter on any platform. */
const OTHER_SEND = { key: "Enter", shiftKey: true, metaKey: true, ctrlKey: true };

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

const WORKSPACE = {
  workspace_id: "w1",
  name: "a9b70af5",
  alias: null,
  kind: "worktree",
  parent_workspace_id: "root",
  is_git_repo: true,
  branch: "zwiim/a9b70af5",
  base_branch: "main",
  base_commit: null,
  removed: false,
  display_path: null,
};

const summary = (follow_ups: QueuedFollowUp[]): SessionSummary => ({
  session_id: "s1",
  workspace_id: "w1",
  title: "task",
  agent: "claude_code",
  status: "in_progress",
  live: true,
  created_at: "2026-10-29T00:00:00Z",
  updated_at: "2026-10-29T00:00:00Z",
  ...(follow_ups.length > 0 ? { follow_ups } : {}),
});

const queued = (follow_up_id: string, text: string, attachments = 0): QueuedFollowUp => ({ follow_up_id, text, attachments });

/** A Host keeping session s1's follow-ups as `queue`. */
function host(queue: QueuedFollowUp[] = []) {
  const t = new FakeTransport();
  t.handlers["workspace.list"] = () => [WORKSPACE];
  t.handlers["session.list"] = () => [summary(queue)];
  t.handlers["session.follow_up"] = () => ({ outcome: "queued" });
  t.handlers["session.follow_up_edit"] = () => ({});
  t.handlers["session.follow_up_remove"] = () => ({});
  t.handlers["session.follow_up_send"] = () => ({ outcome: "queued" });
  t.handlers["session.send"] = (p) => ({ session_id: p.session_id });
  return t;
}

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
  const status = (s: SessionSnapshot["status"]) =>
    act(async () =>
      t.frame({ subscription_id: "sub-1", session_id: "s1", type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot({ status: s }) } as never),
    );
  return { controller, status };
}

const calls = (t: FakeTransport, op: string) => t.calls.filter((c) => c.op === op).map((c) => c.params);

describe("follow-ups", () => {
  it("a queued mention shows as its name", async () => {
    const t = host([queued("f1", "[@Codex](zwiim://agent/codex) later")]);
    const { controller } = await open(t);
    await tick();
    const chip = screen.getByTestId("queued-chip");
    expect(chip.textContent).toContain("@Codex later");
    expect(chip.textContent).not.toContain("zwiim://");
    expect(within(chip).getByLabelText("Edit queued message: @Codex later")).toBeTruthy();
    controller.dispose();
  });

  it("queues a message sent while the agent works, beside the stop button", async () => {
    const t = host();
    const { controller, status } = await open(t);
    await status("prompting");
    expect(screen.getByLabelText("Stop agent")).toBeTruthy();
    const box = screen.getByPlaceholderText(/^Add a follow-up/);
    fireEvent.change(box, { target: { value: "then add tests" } });
    fireEvent.click(screen.getByLabelText("Queue message"));
    await tick();
    const [sent] = calls(t, "session.follow_up");
    expect(sent.blocks).toEqual([{ type: "text", text: "then add tests" }]);
    expect(sent.client_message_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls(t, "session.send")).toEqual([]);
    expect((box as HTMLTextAreaElement).value).toBe("");
    controller.dispose();
  });

  it("goes through the host's queue when idle too, so it never jumps the queue", async () => {
    const t = host();
    t.handlers["session.follow_up"] = () => ({ outcome: "sent" });
    const { controller, status } = await open(t);
    await status("connected");
    const box = screen.getByPlaceholderText(/^Send a message/);
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    expect(calls(t, "session.follow_up")).toHaveLength(1);
    expect(calls(t, "session.send")).toEqual([]);
    controller.dispose();
  });

  it("shows queued messages as chips inside the composer, above the text", async () => {
    const t = host([queued("f1", "first"), queued("f2", "", 2)]);
    const { controller, status } = await open(t);
    await status("prompting");
    // While the turn runs the queue is not paused.
    expect(screen.queryByTestId("queue-paused")).toBeNull();
    expect(screen.getByRole("list", { name: "Sends when the agent finishes" })).toBeTruthy();
    const composer = screen.getByTestId("composer");
    const chips = within(composer).getAllByTestId("queued-chip");
    expect(chips).toHaveLength(2);
    expect(chips[0]!.textContent).toContain("first");
    expect(chips[1]!.textContent).toContain("Attachments only");
    expect(chips[1]!.textContent).toContain("2");
    const box = within(composer).getByRole("textbox");
    expect(chips[0]!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The full text shows in the tooltip.
    const text = screen.getByRole("button", { name: "Edit queued message: first" });
    fireEvent.pointerEnter(text.parentElement!);
    await act(() => new Promise((r) => setTimeout(r, 550)));
    expect(screen.getByRole("tooltip").textContent).toBe("first");
    controller.dispose();
  });

  it("deletes a chip with ×, named by the start of its text", async () => {
    const long = "Then open a PR against master with a short summary of the lock and why it lives there";
    const t = host([queued("f1", long)]);
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Remove queued message: Then open a PR against master with a…" }));
    await tick();
    expect(calls(t, "session.follow_up_remove")).toEqual([{ session_id: "s1", follow_up_id: "f1" }]);
    controller.dispose();
  });

  it("pulls a queued mention back as the name it reads as", async () => {
    const t = host([queued("f1", "[@Codex](zwiim://agent/codex) later")]);
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: @Codex later" }));
    await tick();
    const box = screen.getByPlaceholderText(/^Add a follow-up/) as HTMLTextAreaElement;
    expect(box.value).toBe("@Codex later");
    controller.dispose();
  });

  it("pulls a chip's message back into the box to edit, out of the queue", async () => {
    const t = host([queued("f1", "first"), queued("f2", "second")]);
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: second" }));
    await tick();
    expect(calls(t, "session.follow_up_remove")).toEqual([{ session_id: "s1", follow_up_id: "f2" }]);
    const box = screen.getByPlaceholderText(/^Add a follow-up/) as HTMLTextAreaElement;
    expect(box.value).toBe("second");
    expect(document.activeElement).toBe(box);
    controller.dispose();
  });

  it("still says why a pull failed once the queue is empty", async () => {
    const t = host([queued("f1", "first")]);
    t.handlers["session.follow_up_remove"] = () => {
      throw new Error("that one was already sent");
    };
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: first" }));
    await tick();
    await t.feedEvent("session.changed", { session: summary([]) });
    expect(screen.queryAllByTestId("queued-chip")).toHaveLength(0);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("that one was already sent");
    expect(screen.getByTestId("composer").contains(alert)).toBe(true);
    controller.dispose();
  });

  it("edits a chip with files in place, so its files stay queued", async () => {
    const t = host([queued("f1", "see these", 2)]);
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: see these" }));
    const input = screen.getByLabelText("Queued message text");
    fireEvent.change(input, { target: { value: "  see these, but better " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await tick();
    expect(calls(t, "session.follow_up_edit")).toEqual([{ session_id: "s1", follow_up_id: "f1", text: "see these, but better" }]);
    expect(calls(t, "session.follow_up_remove")).toEqual([]);
    expect(screen.queryByLabelText("Queued message text")).toBeNull();
    controller.dispose();
  });

  it("hands focus back to the chip after an edit in place, saved or dropped", async () => {
    const t = host([queued("f1", "see these", 2)]);
    const { controller, status } = await open(t);
    await status("prompting");
    const text = () => screen.getByRole("button", { name: "Edit queued message: see these" });
    fireEvent.click(text());
    fireEvent.keyDown(screen.getByLabelText("Queued message text"), { key: "Escape" });
    expect(screen.queryByLabelText("Queued message text")).toBeNull();
    expect(document.activeElement).toBe(text());
    fireEvent.click(text());
    fireEvent.change(screen.getByLabelText("Queued message text"), { target: { value: "see these now" } });
    fireEvent.keyDown(screen.getByLabelText("Queued message text"), { key: "Enter" });
    await tick();
    expect(calls(t, "session.follow_up_edit")).toHaveLength(1);
    expect(document.activeElement).toBe(text());
    controller.dispose();
  });

  it("keeps the editor open with its error when a save fails", async () => {
    const t = host([queued("f1", "see these", 2)]);
    t.handlers["session.follow_up_edit"] = () => {
      throw new Error("the Host is busy");
    };
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: see these" }));
    const input = screen.getByLabelText("Queued message text") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "see these too" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await tick();
    expect(screen.getByRole("alert").textContent).toContain("the Host is busy");
    expect((screen.getByLabelText("Queued message text") as HTMLInputElement).value).toBe("see these too");
    controller.dispose();
  });

  it("saves an edit in place when focus leaves it", async () => {
    const t = host([queued("f1", "see these", 2)]);
    const { controller, status } = await open(t);
    await status("prompting");
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: see these" }));
    const input = screen.getByLabelText("Queued message text");
    fireEvent.blur(input);
    // Nothing changed: nothing to save.
    expect(calls(t, "session.follow_up_edit")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message: see these" }));
    fireEvent.change(screen.getByLabelText("Queued message text"), { target: { value: "see these, all" } });
    fireEvent.blur(screen.getByLabelText("Queued message text"));
    await tick();
    expect(calls(t, "session.follow_up_edit")).toEqual([{ session_id: "s1", follow_up_id: "f1", text: "see these, all" }]);
    controller.dispose();
  });

  it("sends one next from the chip's context menu", async () => {
    const t = host([queued("f1", "first"), queued("f2", "second")]);
    const { controller, status } = await open(t);
    await status("prompting");
    // The first already goes next.
    fireEvent.contextMenu(screen.getByRole("button", { name: "Edit queued message: first" }));
    expect((screen.getByRole("menuitem", { name: "Sends next" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.contextMenu(screen.getByRole("button", { name: "Edit queued message: second" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Send this one next" }));
    await tick();
    expect(calls(t, "session.follow_up_send")).toEqual([{ session_id: "s1", follow_up_id: "f2" }]);
    controller.dispose();
  });

  it("opens a chip's menu from the keyboard, with focus in it", async () => {
    const t = host([queued("f1", "first"), queued("f2", "second")]);
    const { controller, status } = await open(t);
    await status("prompting");
    const text = screen.getByRole("button", { name: "Edit queued message: second" });
    fireEvent.keyDown(text, { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu", { name: "Queued message" });
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(text);
    fireEvent.keyDown(text, { key: "ContextMenu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Send this one next" }));
    await tick();
    expect(calls(t, "session.follow_up_send")).toEqual([{ session_id: "s1", follow_up_id: "f2" }]);
    controller.dispose();
  });

  it("shows a held queue as paused, each one sendable now", async () => {
    const t = host([queued("f1", "first"), queued("f2", "second")]);
    const { controller, status } = await open(t);
    await status("connected");
    // Said as the chat's last line.
    const paused = screen.getByTestId("queue-paused");
    expect(paused.textContent).toBe("Paused · Send one to carry on");
    expect(paused.getAttribute("role")).toBe("status");
    expect(screen.getByRole("list", { name: "Held until you send one" })).toBeTruthy();
    expect(screen.getByTestId("transcript").contains(paused)).toBe(true);
    // A new message joins the held queue rather than going ahead of it.
    expect(screen.getByLabelText("Queue message")).toBeTruthy();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Edit queued message: first" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Send this one now" }));
    await tick();
    expect(calls(t, "session.follow_up_send")).toEqual([{ session_id: "s1", follow_up_id: "f1" }]);
    controller.dispose();
  });

  it("follows the queue as the host changes it, with no chips when nothing waits", async () => {
    const t = host();
    const { controller, status } = await open(t);
    await status("prompting");
    expect(screen.queryByTestId("queued")).toBeNull();
    await t.feedEvent("session.changed", { session: summary([queued("f1", "first")]) });
    expect(screen.getAllByTestId("queued-chip")).toHaveLength(1);
    await t.feedEvent("session.changed", { session: summary([]) });
    expect(screen.queryByTestId("queued")).toBeNull();
    controller.dispose();
  });

  it("only drafts while the agent works with a host that keeps no queue", async () => {
    const t = host([queued("f1", "first")]);
    t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "session.follow_ups") });
    const { controller, status } = await open(t);
    await status("prompting");
    expect(screen.getByPlaceholderText(/^Draft your next message/)).toBeTruthy();
    expect(screen.queryByLabelText("Queue message")).toBeNull();
    expect(screen.queryByTestId("queued")).toBeNull();
    controller.dispose();
  });

  it("steers the running turn when chosen, and Mod+Shift+Enter queues instead", async () => {
    rememberFollowUpMode("steer");
    const t = host();
    t.handlers["session.follow_up"] = (p) => ({ outcome: p.steer ? "steered" : "queued" });
    const { controller, status } = await open(t);
    await status("prompting");
    const box = screen.getByPlaceholderText(/^Add a follow-up/);
    fireEvent.change(box, { target: { value: "use the cache" } });
    fireEvent.click(screen.getByLabelText("Steer"));
    await tick();
    fireEvent.change(box, { target: { value: "then tests" } });
    fireEvent.keyDown(box, OTHER_SEND);
    await tick();
    const [steered, queuedOne] = calls(t, "session.follow_up");
    expect(steered.steer).toBe(true);
    expect(steered.blocks).toEqual([{ type: "text", text: "use the cache" }]);
    expect(queuedOne.steer).toBeUndefined();
    expect(screen.queryByTestId("steer-queued")).toBeNull();

    // Idle, there is no turn to steer: send just sends.
    await status("connected");
    expect(screen.getByLabelText("Send")).toBeTruthy();
    controller.dispose();
  });

  it("says when a steer had to wait, and steers on Mod+Shift+Enter by default", async () => {
    const t = host();
    const { controller, status } = await open(t);
    await status("prompting");
    expect(screen.getByLabelText("Queue message").getAttribute("title")).toMatch(/· Steer \(/);
    const box = screen.getByPlaceholderText(/^Add a follow-up/);
    fireEvent.change(box, { target: { value: "use the cache" } });
    fireEvent.keyDown(box, OTHER_SEND);
    await tick();
    expect(calls(t, "session.follow_up")[0]!.steer).toBe(true);
    expect(screen.getByTestId("steer-queued").textContent).toMatch(/waits in the queue/);
    // The turn ending clears it.
    await status("connected");
    expect(screen.queryByTestId("steer-queued")).toBeNull();
    controller.dispose();
  });

  it("only queues with a host that cannot steer", async () => {
    rememberFollowUpMode("steer");
    const t = host();
    t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "session.steer") });
    const { controller, status } = await open(t);
    await status("prompting");
    const box = screen.getByPlaceholderText(/^Add a follow-up/);
    fireEvent.change(box, { target: { value: "x" } });
    fireEvent.keyDown(box, OTHER_SEND);
    await tick();
    expect(calls(t, "session.follow_up")).toEqual([]);
    fireEvent.click(screen.getByLabelText("Queue message"));
    await tick();
    expect(calls(t, "session.follow_up")[0]!.steer).toBeUndefined();
    controller.dispose();
  });
});
