import { describe, expect, it } from "vitest";
import {
  historyCovers,
  historyReply,
  initialSessionView,
  reduceSession,
  type SessionFrame,
  type SessionView,
} from "../src/state/session";
import { initialHostState, reduceHost } from "../src/state/store";
import {
  applyTerminalEvent,
  applyTerminalSnapshot,
  initialTerminalCursor,
  MAX_PENDING_EVENTS,
} from "../src/state/terminal";
import type { HistoryTurn, Progress, SessionEvent, SessionSnapshot, TerminalEvent } from "../src/types/protocol";

const ev = (seq: number, type: SessionEvent["type"], payload: unknown): SessionEvent =>
  ({ session_id: "s1", seq, type, payload }) as SessionEvent;

const baseSnapshot: SessionSnapshot = {
  status: "prompting",
  live_message: { message_id: "m1", role: "assistant", content: [{ type: "text", text: "Hel" }] },
  tool_calls: [{ tool_call_id: "tc1", title: "Run ls", kind: "execute", status: "in_progress", content: null }],
  pending_request: null,
  pending_user_message: { message_id: "u1", blocks: [{ type: "text", text: "hi" }] },
  last_error: null,
  usage: { used: 10, size: 100 },
  options: null,
  commands: [],
};

const run = (frames: SessionFrame[], view: SessionView = initialSessionView("s1")) =>
  frames.reduce(reduceSession, view);

describe("session view", () => {
  it("adds up what the agent writes, until its call or turn is over", () => {
    const start = (seq: number, id = "w1") => ev(seq, "agent.writing", { tool_call_id: id, path: "a.ts", start: true, old_text: "x", append: "one" });
    const more = (seq: number, append: string, id = "w1") => ev(seq, "agent.writing", { tool_call_id: id, path: "a.ts", start: false, old_text: null, append });
    const status = (seq: number, status: string) => ev(seq, "agent.tool_call_update", { tool_call_id: "w1", title: null, status, content: null });
    const at = (...events: SessionEvent[]) =>
      run([{ type: "attaching" }, { type: "snapshot", epoch: "e1", seq: 5, snapshot: baseSnapshot }, ...events.map((event) => ({ type: "event" as const, event }))]).writing;
    expect(at()).toBeNull();
    // Joined halfway, the start is not known.
    expect(at(more(6, "two"))).toBeNull();
    const all = { tool_call_id: "w1", path: "a.ts", old_text: "x", text: "one two", done: false };
    expect(at(start(6), more(7, " two"), more(8, "?", "other"))).toEqual(all);
    expect(at(start(6), more(7, " two"), status(8, "in_progress"))).toEqual(all);
    expect(at(start(6), more(7, " two"), status(8, "completed"))).toEqual({ ...all, done: true });
    expect(at(start(6), status(7, "failed"))).toBeNull();
    expect(at(start(6), ev(7, "agent.turn_complete", { stop_reason: "cancelled" }))).toBeNull();
    expect(at(start(6), start(7, "w2"))?.tool_call_id).toBe("w2");
  });

  it("rebuilds the live turn from a snapshot plus later events", () => {
    const v = run([
      { type: "attaching" },
      { type: "snapshot", epoch: "e1", seq: 5, snapshot: baseSnapshot },
      { type: "event", event: ev(6, "agent.message_delta", { text: "lo" }) },
      { type: "event", event: ev(7, "agent.tool_call_update", { tool_call_id: "tc1", title: null, status: "completed", content: "ok" }) },
      { type: "event", event: ev(9, "agent.thought_delta", { text: "hmm" }) },
    ]);
    expect(v.attach).toBe("live");
    expect(v.epoch).toBe("e1");
    expect(v.seq).toBe(9);
    expect(v.live.userMessage?.message_id).toBe("u1");
    expect(v.live.message?.content).toEqual([
      { type: "text", text: "Hello" },
      { type: "tool_call", tool_call_id: "tc1" },
      { type: "thought", text: "hmm" },
    ]);
    expect(v.live.toolCalls.tc1).toEqual({
      tool_call_id: "tc1",
      title: "Run ls",
      kind: "execute",
      status: "completed",
      content: "ok",
    });
  });

  it("ignores events at or below the cursor", () => {
    const v1 = run([{ type: "snapshot", epoch: "e1", seq: 5, snapshot: baseSnapshot }]);
    const v2 = reduceSession(v1, { type: "event", event: ev(5, "agent.message_delta", { text: "X" }) });
    expect(v2).toBe(v1);
  });

  it("applies a replay and advances to its high-water mark", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 5, snapshot: baseSnapshot },
      {
        type: "replay",
        epoch: "e1",
        events: [ev(6, "agent.message_delta", { text: "lo" }), ev(8, "agent.message_delta", { text: "!" })],
        high_water_seq: 11,
      },
    ]);
    expect(v.live.message?.content[0]).toEqual({ type: "text", text: "Hello!" });
    expect(v.seq).toBe(11);
  });

  it("a new epoch's snapshot replaces the live turn", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 50, snapshot: baseSnapshot },
      {
        type: "snapshot",
        epoch: "e2",
        seq: 2,
        snapshot: { ...baseSnapshot, live_message: null, tool_calls: [], pending_user_message: null, status: "connected" },
      },
      { type: "event", event: ev(3, "agent.message_delta", { text: "new" }) },
    ]);
    expect(v.epoch).toBe("e2");
    expect(v.live.message?.content).toEqual([{ type: "text", text: "new" }]);
    expect(v.live.toolCalls).toEqual({});
    expect(v.agentStatus).toBe("connected");
  });

  it("tracks requests until resolved", () => {
    const req = { kind: "permission", request_id: "r1", title: "Run rm", options: [{ option_id: "allow", name: "Allow", kind: "allow_once" }] };
    let v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.request", req) },
    ]);
    expect(v.pendingRequest).toEqual(req);
    v = reduceSession(v, { type: "event", event: ev(3, "agent.request_resolved", { kind: "permission", request_id: "other" }) });
    expect(v.pendingRequest).toEqual(req);
    v = reduceSession(v, { type: "event", event: ev(4, "agent.request_resolved", { kind: "permission", request_id: "r1" }) });
    expect(v.pendingRequest).toBeNull();
  });

  it("keeps a completed turn on screen until history includes it", () => {
    let v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "history", turns: [] },
      { type: "event", event: ev(2, "agent.turn_complete", { stop_reason: "end_turn" }) },
    ]);
    expect(v.live.message).toBeNull();
    expect(v.settled?.message?.content[0]).toEqual({ type: "text", text: "Hel" });
    expect(v.historyStale).toBe(true);
    expect(v.lastStopReason).toBe("end_turn");
    const turns = [{ turn_id: "t1", role: "user", blocks: [], timestamp: "", completed_at: null, duration_ms: null, model: null, usage: null }];
    v = reduceSession(v, { type: "history", turns });
    expect(v.settled).toBeNull();
    expect(v.historyStale).toBe(false);
    expect(v.history).toEqual(turns);
  });

  it("agent.progress sets the steps, a snapshot carries them, and the turn ending clears them", () => {
    const progress: Progress = {
      steps: [
        { title: "Read", status: "completed" },
        { title: "Fix", status: "in_progress" },
      ],
      total: 2,
      completed: 1,
    };
    let v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.progress", progress) },
    ]);
    expect(v.progress).toEqual(progress);
    // A client that attaches mid-turn gets them from the snapshot.
    expect(run([{ type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, progress } }]).progress).toEqual(progress);
    expect(run([{ type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot }]).progress).toBeNull();
    v = reduceSession(v, { type: "event", event: ev(3, "agent.turn_complete", { stop_reason: "end_turn" }) });
    expect(v.progress).toBeNull();
    // So does the agent going away.
    const live = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, progress } },
      { type: "detached", reason: "session_not_live" },
    ]);
    expect(live.progress).toBeNull();
  });

  it("a new prompt drops the last turn's steps, but a steer keeps them", () => {
    const progress: Progress = { steps: [{ title: "Read", status: "in_progress" }], total: 1, completed: 0 };
    const prompt = { message_id: "u2", blocks: [{ type: "text", text: "next" }] };
    let v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, progress } },
      { type: "event", event: ev(2, "agent.turn_complete", { stop_reason: "end_turn" }) },
      // A stray late report after the turn ended.
      { type: "event", event: ev(3, "agent.progress", progress) },
    ]);
    expect(v.progress).toEqual(progress);
    v = reduceSession(v, { type: "event", event: ev(4, "agent.user_message", prompt) });
    expect(v.progress).toBeNull();
    v = run(
      [
        { type: "event", event: ev(5, "agent.progress", progress) },
        { type: "event", event: ev(6, "agent.steered", prompt) },
      ],
      v,
    );
    expect(v.progress).toEqual(progress);
  });

  it("a history frame sets the saved plan and its links, and clears them when absent", () => {
    const savedPlan = {
      steps: [{ title: "Read", status: "completed" as const }, { title: "Fix", status: "pending" as const }],
      total: 2,
      completed: 1,
      plan_id: "p1",
      agent: "claude_code",
      state: "interrupted" as const,
      resumable: true,
    };
    const continues = { session_id: "s0", plan_id: "p0", agent: null, completed: 1, total: 3, title: "Old" };
    let v = run([{ type: "history", turns: [], savedPlan, continues, continuedIn: "s2" }]);
    expect(v.savedPlan).toEqual(savedPlan);
    expect(v.continues).toEqual(continues);
    expect(v.continuedIn).toBe("s2");
    v = reduceSession(v, { type: "history", turns: [] });
    expect(v).toMatchObject({ savedPlan: null, continues: null, continuedIn: null });
  });

  it("a user message starts a fresh live turn", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, live_message: null, tool_calls: [], pending_user_message: null } },
      { type: "event", event: ev(2, "agent.user_message", { message_id: "u2", blocks: [{ type: "text", text: "next" }] }) },
      { type: "event", event: ev(3, "agent.message_delta", { text: "ok" }) },
    ]);
    expect(v.live.userMessage?.message_id).toBe("u2");
    expect(v.live.message?.content).toEqual([{ type: "text", text: "ok" }]);
  });

  it("a steer splits the running turn there, still running", () => {
    const steered = { message_id: "f1", blocks: [{ type: "text" as const, text: "use the cache" }] };
    let v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "history", turns: [] },
      { type: "event", event: ev(2, "agent.steered", steered) },
      { type: "event", event: ev(3, "agent.message_delta", { text: "ok" }) },
    ]);
    expect(v.settled?.userMessage?.message_id).toBe("u1");
    expect(v.settled?.message?.content[0]).toEqual({ type: "text", text: "Hel" });
    expect(v.live.userMessage).toEqual(steered);
    expect(v.live.message?.content).toEqual([{ type: "text", text: "ok" }]);
    expect(v.agentStatus).toBe("prompting");
    expect(v.historyStale).toBe(false);

    // Taken after the turn ended, it is in the transcript, not the live turn.
    v = reduceSession(v, { type: "event", event: ev(4, "agent.turn_complete", { stop_reason: "end_turn" }) });
    v = reduceSession(v, { type: "history", turns: [] });
    const late = reduceSession(v, { type: "event", event: ev(5, "agent.steered", steered) });
    expect(late.live).toBe(v.live);
    expect(late.agentStatus).toBe("connected");
    expect(late.historyStale).toBe(true);
  });

  it("tracks the agent's working state across turns without a new snapshot", () => {
    const idle = { ...baseSnapshot, status: "connected" as const, live_message: null, tool_calls: [], pending_user_message: null };
    let v = run([{ type: "snapshot", epoch: "e1", seq: 1, snapshot: idle }]);
    expect(v.agentStatus).toBe("connected");
    v = reduceSession(v, { type: "event", event: ev(2, "agent.user_message", { message_id: "u2", blocks: [] }) });
    expect(v.agentStatus).toBe("prompting");
    v = reduceSession(v, { type: "event", event: ev(3, "agent.turn_complete", { stop_reason: "end_turn" }) });
    expect(v.agentStatus).toBe("connected");
    // A request only arrives mid-turn.
    v = reduceSession(v, {
      type: "event",
      event: ev(4, "agent.request", { kind: "plan_approval", request_id: "p", plan_markdown: "" }),
    });
    expect(v.agentStatus).toBe("prompting");
  });

  it("detached (agent gone) clears live state and forgets the cursor", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 5, snapshot: baseSnapshot },
      { type: "detached", reason: "session_not_live" },
    ]);
    expect(v).toMatchObject({ attach: "detached", epoch: null, seq: null, pendingRequest: null, historyStale: true });
    expect(v.live.message).toBeNull();
    expect(v.settled?.userMessage?.message_id).toBe("u1");
  });

  it("records attach errors and session status", () => {
    let v = run([{ type: "error", error: { code: "not_found", message: "Session not found" } }]);
    expect(v.attach).toBe("error");
    v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "session.status", { status: "pending_review" }) },
      { type: "event", event: ev(3, "agent.error", { message: "boom", code: null }) },
    ]);
    expect(v.sessionStatus).toBe("pending_review");
    expect(v.lastError).toEqual({ message: "boom", code: null });
  });
});

describe("agent_unreachable and reconnecting", () => {
  it("agent.error with agent_unreachable sets lastError", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.error", { message: "Can't reach the server", code: "agent_unreachable" }) },
    ]);
    expect(v.lastError).toEqual({ message: "Can't reach the server", code: "agent_unreachable" });
  });

  it("a new turn clears the error, as the Host does", () => {
    for (const code of ["agent_unreachable", null]) {
      const v = run([
        { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
        { type: "event", event: ev(2, "agent.error", { message: "boom", code }) },
        { type: "event", event: ev(3, "agent.user_message", { message_id: "u2", blocks: [{ type: "text", text: "again" }] }) },
      ]);
      expect(v.lastError).toBeNull();
    }
  });

  it("counts each new error, but not the same one seen again", () => {
    const err = { message: "Can't reach the server", code: "agent_unreachable" };
    expect(initialSessionView("s1").errorSerial).toBe(0);
    // One error replaced by an identical one, with no clear observed between.
    const twice = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.error", err) },
      { type: "event", event: ev(3, "agent.error", err) },
    ]);
    expect(twice.errorSerial).toBe(2);
    // A snapshot or history read that reports the error already shown is the same error.
    const same = reduceSession(twice, { type: "snapshot", epoch: "e1", seq: 3, snapshot: { ...baseSnapshot, last_error: { ...err } } });
    expect(same.errorSerial).toBe(2);
    const detached = reduceSession(twice, { type: "detached", reason: "session_not_live" });
    expect(reduceSession(detached, { type: "history", turns: [], lastError: { ...err } }).errorSerial).toBe(2);
    // A different error, or one after a clear, is a new one.
    const other = reduceSession(twice, { type: "event", event: ev(4, "agent.error", { message: "boom", code: null }) });
    expect(other.errorSerial).toBe(3);
    const cleared = reduceSession(twice, { type: "event", event: ev(4, "agent.user_message", { message_id: "u2", blocks: [] }) });
    expect(cleared.lastError).toBeNull();
    expect(reduceSession(cleared, { type: "snapshot", epoch: "e1", seq: 4, snapshot: { ...baseSnapshot, last_error: err } }).errorSerial).toBe(3);
  });

  it("session.reconnecting toggles reconnecting", () => {
    let v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "session.reconnecting", { reconnecting: true }) },
    ]);
    expect(v.reconnecting).toBe(true);
    v = reduceSession(v, { type: "event", event: ev(3, "session.reconnecting", { reconnecting: false }) });
    expect(v.reconnecting).toBe(false);
  });

  it("snapshot reconnecting is read", () => {
    expect(initialSessionView("s1").reconnecting).toBe(false);
    let v = run([{ type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, reconnecting: true } }]);
    expect(v.reconnecting).toBe(true);
    // An older Host omits the field.
    v = run([{ type: "snapshot", epoch: "e2", seq: 1, snapshot: baseSnapshot }], v);
    expect(v.reconnecting).toBe(false);
  });

  it("turn_complete clears reconnecting", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, reconnecting: true } },
      { type: "event", event: ev(2, "agent.turn_complete", { stop_reason: "end_turn" }) },
    ]);
    expect(v.reconnecting).toBe(false);
  });

  it("a null history error keeps a detached view's other errors", () => {
    const detached = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.error", { message: "Sign in again", code: "auth_required" }) },
      { type: "detached", reason: "session_not_live" },
    ]);
    expect(detached.lastError).toEqual({ message: "Sign in again", code: "auth_required" });
    const kept = { message: "Sign in again", code: "auth_required" };
    expect(reduceSession(detached, { type: "history", turns: [], lastError: null }).lastError).toEqual(kept);
    expect(reduceSession(detached, { type: "history", turns: [] }).lastError).toEqual(kept);
  });

  it("the first history read after a teardown keeps the can't-reach card the Host has not saved yet", () => {
    const detached = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.error", { message: "Can't reach the server", code: "agent_unreachable" }) },
      { type: "detached", reason: "session_not_live" },
    ]);
    expect(detached.lastError?.code).toBe("agent_unreachable");
    // The read beat the Host's write: nothing saved yet, so the card stays.
    const kept = { message: "Can't reach the server", code: "agent_unreachable" };
    expect(reduceSession(detached, { type: "history", turns: [], lastError: null }).lastError).toEqual(kept);
    expect(reduceSession(detached, { type: "history", turns: [] }).lastError).toEqual(kept);
  });

  it("a later history read with nothing saved clears a stale agent_unreachable error", () => {
    const saved = { message: "Can't reach the server", code: "agent_unreachable" };
    const detached = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "event", event: ev(2, "agent.error", saved) },
      { type: "detached", reason: "session_not_live" },
    ]);
    const first = reduceSession(detached, { type: "history", turns: [], lastError: null });
    expect(reduceSession(first, { type: "history", turns: [], lastError: null }).lastError).toBeNull();
    // A cold view whose card came from a saved turn: a retry elsewhere clears it.
    const cold = reduceSession(initialSessionView("s1"), { type: "history", turns: [], lastError: saved });
    expect(reduceSession(cold, { type: "history", turns: [], lastError: null }).lastError).toBeNull();
  });

  it("a detach that ends the agent clears reconnecting", () => {
    const reconnecting = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, reconnecting: true } },
    ]);
    expect(reconnecting.reconnecting).toBe(true);
    expect(reduceSession(reconnecting, { type: "detached", reason: "session_not_live" }).reconnecting).toBe(false);
  });

  it("a transient detach keeps reconnecting; the re-attach replays from the cursor", () => {
    const reconnecting = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, reconnecting: true } },
    ]);
    for (const reason of ["lagged", "server_shutdown"] as const) {
      expect(reduceSession(reconnecting, { type: "detached", reason }).reconnecting).toBe(true);
    }
  });

  it("history_last_error_shows_when_detached", () => {
    const saved = { message: "Can't reach the server", code: "agent_unreachable" };
    const detached = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: baseSnapshot },
      { type: "detached", reason: "session_not_live" },
    ]);
    expect(detached.lastError).toBeNull();
    expect(reduceSession(detached, { type: "history", turns: [], lastError: saved }).lastError).toEqual(saved);
    // A history read that carries none clears it.
    const withSaved = reduceSession(detached, { type: "history", turns: [], lastError: saved });
    expect(reduceSession(withSaved, { type: "history", turns: [], lastError: null }).lastError).toBeNull();
    // A live view keeps its snapshot's error.
    const live = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, last_error: { message: "boom", code: null } } },
      { type: "history", turns: [], lastError: saved },
    ]);
    expect(live.lastError).toEqual({ message: "boom", code: null });
  });
});

describe("tool call images", () => {
  it("appends a message image to the live message", () => {
    const shot = { name: "ab.png", mime_type: "image/png", path: ".zwiim/images/ab.png" };
    let v = run([{ type: "snapshot", epoch: "e1", seq: 0, snapshot: { ...baseSnapshot, live_message: null, tool_calls: [] } }]);
    v = reduceSession(v, { type: "event", event: ev(1, "agent.message_delta", { text: "look:" }) });
    v = reduceSession(v, { type: "event", event: ev(2, "agent.message_image", shot) });
    v = reduceSession(v, { type: "event", event: ev(3, "agent.message_delta", { text: " done" }) });
    expect(v.live.message!.content).toEqual([
      { type: "text", text: "look:" },
      { type: "agent_image", ...shot },
      { type: "text", text: " done" },
    ]);
  });

  it("keeps a tool call's images across updates that carry none", () => {
    const shot = { name: "ab.png", mime_type: "image/png", path: ".zwiim/images/ab.png" };
    let v = run([{ type: "snapshot", epoch: "e1", seq: 0, snapshot: { ...baseSnapshot, tool_calls: [] } }]);
    v = reduceSession(v, { type: "event", event: ev(1, "agent.tool_call", { tool_call_id: "t1", title: "Read", kind: "read", status: "in_progress", content: null }) });
    v = reduceSession(v, { type: "event", event: ev(2, "agent.tool_call_update", { tool_call_id: "t1", title: null, status: "in_progress", content: null, images: [shot] }) });
    v = reduceSession(v, { type: "event", event: ev(3, "agent.tool_call_update", { tool_call_id: "t1", title: null, status: "completed", content: null }) });
    expect(v.live.toolCalls.t1!.images).toEqual([shot]);
  });
});

describe("historyCovers", () => {
  const turn = (role: string, text: string): HistoryTurn =>
    ({ turn_id: role + text, role, blocks: [{ type: "text", text }], timestamp: "", completed_at: null, duration_ms: null, model: null, usage: null });
  const settled = (text: string, reply: boolean) => ({
    userMessage: { message_id: "m", blocks: [{ type: "text" as const, text }] },
    message: reply ? { message_id: null, role: "assistant", content: [{ type: "text" as const, text: "ok" }] } : null,
    toolCalls: {},
  });

  it("needs the user turn and, when the agent replied, a reply after it", () => {
    expect(historyCovers([], settled("hi", true))).toBe(false);
    expect(historyCovers([turn("user", "hi")], settled("hi", true))).toBe(false);
    expect(historyCovers([turn("user", "hi"), turn("assistant", "ok")], settled("hi", true))).toBe(true);
    expect(historyCovers([turn("user", "hi")], settled("hi", false))).toBe(true);
  });

  it("matches the latest occurrence of a repeated prompt", () => {
    const turns = [turn("user", "again"), turn("assistant", "1"), turn("user", "again")];
    expect(historyCovers(turns, settled("again", true))).toBe(false);
  });

  it("finds the reply to the latest occurrence, and none past the next message", () => {
    const sent = settled("again", true).userMessage;
    expect(historyReply([turn("user", "again"), turn("assistant", "1")], sent)?.turn_id).toBe("assistant1");
    const turns = [turn("user", "again"), turn("assistant", "1"), turn("user", "again"), turn("assistant", "2")];
    expect(historyReply(turns, sent)?.turn_id).toBe("assistant2");
    expect(historyReply([turn("user", "again"), turn("user", "other"), turn("assistant", "1")], sent)).toBeUndefined();
    expect(historyReply([turn("assistant", "1")], sent)).toBeUndefined();
  });
});

describe("terminal cursor", () => {
  const out = (seq: number, data: string): TerminalEvent => ({
    terminal_id: "t1",
    seq,
    type: "terminal.output",
    payload: { data },
  });

  it("buffers until the snapshot then drops what it already covers", () => {
    let c = initialTerminalCursor();
    c = applyTerminalEvent(c, out(3, "c")).cursor;
    c = applyTerminalEvent(c, out(4, "d")).cursor;
    const step = applyTerminalSnapshot(c, { terminal_id: "t1", alive: true, data: "abc", seq: 3 });
    expect(step.outputs).toEqual([{ kind: "reset", data: "abc" }, { kind: "append", data: "d" }]);
    expect(step.cursor.seq).toBe(4);
  });

  it("detects a gap in buffered output", () => {
    let c = initialTerminalCursor();
    c = applyTerminalEvent(c, out(7, "x")).cursor;
    const step = applyTerminalSnapshot(c, { terminal_id: "t1", alive: true, data: "abc", seq: 3 });
    expect(step.outputs).toEqual([{ kind: "reset", data: "abc" }, { kind: "resync" }]);
    expect(step.cursor.synced).toBe(false);
  });

  it("resyncs after the pending buffer overflows", () => {
    let c = initialTerminalCursor();
    for (let i = 1; i <= MAX_PENDING_EVENTS + 1; i++) c = applyTerminalEvent(c, out(i, ".")).cursor;
    expect(c.overflowed).toBe(true);
    const step = applyTerminalSnapshot(c, { terminal_id: "t1", alive: true, data: "", seq: 1 });
    expect(step.outputs).toEqual([{ kind: "resync" }]);
  });

  it("applies unnumbered chunks and marks a dead terminal", () => {
    let c = applyTerminalSnapshot(initialTerminalCursor(), { terminal_id: "t1", alive: true, data: "", seq: 0 }).cursor;
    expect(applyTerminalEvent(c, out(0, "?")).outputs).toEqual([{ kind: "append", data: "?" }]);
    c = applyTerminalEvent(c, out(1, "a")).cursor;
    const gone = applyTerminalSnapshot(c, { terminal_id: "t1", alive: false, data: "", seq: 0 });
    expect(gone.outputs).toEqual([{ kind: "exit", exitCode: null }]);
    expect(gone.cursor.alive).toBe(false);
  });

  it("carries the exit code once: 0, non-zero, a signal's null, and an older Host's none", () => {
    const live = () => applyTerminalSnapshot(initialTerminalCursor(), { terminal_id: "t1", alive: true, data: "", seq: 0 }).cursor;
    const exit = (payload: { exit_code?: number | null }): TerminalEvent => ({ terminal_id: "t1", seq: 0, type: "terminal.exit", payload });
    expect(applyTerminalEvent(live(), exit({ exit_code: 0 })).outputs).toEqual([{ kind: "exit", exitCode: 0 }]);
    expect(applyTerminalEvent(live(), exit({ exit_code: 3 })).outputs).toEqual([{ kind: "exit", exitCode: 3 }]);
    expect(applyTerminalEvent(live(), exit({ exit_code: null })).outputs).toEqual([{ kind: "exit", exitCode: null }]);
    expect(applyTerminalEvent(live(), exit({})).outputs).toEqual([{ kind: "exit", exitCode: null }]);
    // A replayed exit, or one after a restart's dead snapshot, changes nothing.
    const ended = applyTerminalEvent(live(), exit({ exit_code: 3 })).cursor;
    expect(applyTerminalEvent(ended, exit({ exit_code: null })).outputs).toEqual([]);
    expect(applyTerminalSnapshot(ended, { terminal_id: "t1", alive: false, data: "", seq: 0 }).outputs).toEqual([]);
  });
});

describe("host store", () => {
  it("dedupes an added (revived) workspace", () => {
    const w = {
      workspace_id: "w1",
      name: "a",
      alias: null,
      kind: "root",
      parent_workspace_id: null,
      branch: "main",
      base_branch: null,
      base_commit: null,
      removed: false,
      checkout_kept: false,
      is_git_repo: true,
      display_path: null,
    };
    let s = reduceHost(initialHostState(), { type: "workspaces", workspaces: [w] });
    s = reduceHost(s, { type: "workspace_added", workspace: { ...w, name: "b" } });
    expect(s.workspaces).toEqual([{ ...w, name: "b" }]);
  });

  it("keeps an attached terminal that left the host list, as ended", () => {
    let s = reduceHost(initialHostState(), { type: "terminals", terminals: [{ terminal_id: "t1", title: "zsh", workspace_id: null }] });
    s = reduceHost(s, { type: "terminal", terminal_id: "t1", patch: { attached: true } });
    s = reduceHost(s, { type: "terminals", terminals: [] });
    expect(s.terminals.t1).toMatchObject({ alive: false, attached: true });
  });

  it("routes session frames into per-session views", () => {
    const s = reduceHost(initialHostState(), {
      type: "session_frame",
      session_id: "s9",
      frame: { type: "attaching" },
    });
    expect(s.sessions.s9?.attach).toBe("attaching");
  });
});

describe("history generation and background work", () => {
  const hist: HistoryTurn[] = [];
  const snap = (extra: Partial<SessionSnapshot>): SessionFrame => ({
    type: "snapshot",
    epoch: "e1",
    seq: 5,
    snapshot: { ...baseSnapshot, ...extra },
  });

  it("a snapshot at the generation of the history on screen keeps it current", () => {
    const v = run([{ type: "history", turns: hist, generation: 7 }, snap({ history_generation: 7 })]);
    expect(v.historyGeneration).toBe(7);
    expect(v.historyStale).toBe(false);
  });

  it("a snapshot at another generation, or none, or before any history, marks it stale", () => {
    // A turn finished (or the chat was rewound) while away.
    expect(run([{ type: "history", turns: hist, generation: 7 }, snap({ history_generation: 8 })]).historyStale).toBe(true);
    // An older Host does not say.
    expect(run([{ type: "history", turns: hist, generation: 7 }, snap({})]).historyStale).toBe(true);
    // Nothing loaded yet.
    expect(run([snap({ history_generation: 7 })]).historyStale).toBe(true);
    // A history read without a generation (no agent attached then).
    expect(run([{ type: "history", turns: hist }, snap({ history_generation: 7 })]).historyStale).toBe(true);
  });

  it("a rewind snapshot still reloads history", () => {
    // The Host bumps the generation when a chat rewind forks the session;
    // the snapshot that follows the rewind carries the new one.
    let v = run([{ type: "history", turns: hist, generation: 7 }, snap({ history_generation: 7 })]);
    expect(v.historyStale).toBe(false);
    v = reduceSession(v, { type: "snapshot", epoch: "e1", seq: 9, snapshot: { ...baseSnapshot, live_message: null, history_generation: 8 } });
    expect(v.historyStale).toBe(true);
  });

  it("an older snapshot without the new fields leaves background unknown", () => {
    const v = run([snap({})]);
    expect(v.background).toBeNull();
  });

  it("takes background work from the snapshot and session.background events", () => {
    const background = {
      outstanding: 1,
      tasks: [{ task_id: "task-0123456789abcdef", label: "Run the dev server", state: "running", tool_call_id: "tc9" }],
      waiting_since: "2026-10-19T10:00:00Z",
    };
    let v = run([snap({ background, history_generation: 1 })]);
    expect(v.background).toEqual(background);
    v = reduceSession(v, {
      type: "event",
      event: ev(6, "session.background", { outstanding: 0, tasks: [], waiting_since: null }),
    });
    expect(v.background).toEqual({ outstanding: 0, tasks: [], waiting_since: null });
    // The agent going away takes its background work with it.
    v = reduceSession(reduceSession(v, { type: "event", event: ev(7, "session.background", background) }), {
      type: "detached",
      reason: "session_not_live",
    });
    expect(v.background).toBeNull();
  });

  it("a session.background generation unlike the history on screen marks it stale", () => {
    const idle = { outstanding: 0, tasks: [], waiting_since: null };
    let v = run([{ type: "history", turns: hist, generation: 7 }, snap({ history_generation: 7 })]);
    // At the generation on screen: still current, and the generation is not
    // kept as part of the background work.
    v = reduceSession(v, { type: "event", event: ev(6, "session.background", { ...idle, history_generation: 7 }) });
    expect(v.historyStale).toBe(false);
    expect(v.background).toEqual(idle);
    // Turns landed out of turn: the Host moved the generation with no
    // turn_complete.
    v = reduceSession(v, { type: "event", event: ev(7, "session.background", { ...idle, history_generation: 8 }) });
    expect(v.historyStale).toBe(true);
    expect(v.background).toEqual(idle);
    // An older Host's event says nothing about history.
    v = run([{ type: "history", turns: hist, generation: 7 }, snap({ history_generation: 7 })]);
    v = reduceSession(v, { type: "event", event: ev(6, "session.background", idle) });
    expect(v.historyStale).toBe(false);
  });

  it("sub-agent work under a launch from an earlier turn stays live past the turn", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: { ...baseSnapshot, live_message: null, tool_calls: [], pending_user_message: null } },
      { type: "event", event: ev(2, "agent.subagent_message_delta", { parent_id: "launch", text: "child works" }) },
      { type: "event", event: ev(3, "agent.turn_complete", { stop_reason: "end_turn" }) },
    ]);
    expect(v.live.subagents).toEqual({ launch: { blocks: [{ type: "text", text: "child works" }] } });
    expect(v.settled).toBeNull();
  });
});

describe("sub-agents across turns", () => {
  const idle: SessionSnapshot = { ...baseSnapshot, status: "connected", live_message: null, tool_calls: [], pending_user_message: null };
  const childCall = { tool_call_id: "c1", title: "Read a.ts", kind: "read", status: "in_progress", content: null, parent_id: "bg" };
  const launchTurn = (id: string): HistoryTurn => ({
    turn_id: "t1",
    role: "assistant",
    blocks: [
      {
        type: "tool_call",
        tool_call_id: id,
        title: "Agent",
        input_preview: null,
        status: "completed",
        subagent: { description: "Scan", blocks: [] },
      },
    ],
    timestamp: "2026-10-22T10:00:00Z",
    completed_at: null,
    duration_ms: null,
    model: null,
    usage: null,
  });

  it("a new turn carries on the background sub-agent's work and settles only its own", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: idle },
      { type: "event", event: ev(2, "agent.tool_call", childCall) },
      { type: "event", event: ev(3, "agent.user_message", { message_id: "u2", blocks: [{ type: "text", text: "next" }] }) },
      { type: "event", event: ev(4, "agent.subagent_message_delta", { parent_id: "bg", text: "done" }) },
      { type: "event", event: ev(5, "agent.tool_call", { tool_call_id: "own", title: "Agent", kind: "think", status: "in_progress", content: null }) },
      { type: "event", event: ev(6, "agent.subagent_message_delta", { parent_id: "own", text: "mine" }) },
      { type: "event", event: ev(7, "agent.turn_complete", { stop_reason: "end_turn" }) },
    ]);
    // Nothing of the earlier sub-agent was settled with the empty turn before.
    expect(v.settled?.userMessage?.message_id).toBe("u2");
    expect(v.settled?.subagents).toEqual({ own: { blocks: [{ type: "text", text: "mine" }] } });
    expect(Object.keys(v.settled?.toolCalls ?? {})).toEqual(["own"]);
    expect(v.live.userMessage).toBeNull();
    expect(v.live.subagents).toEqual({ bg: { blocks: [{ type: "tool_call", tool_call_id: "c1" }, { type: "text", text: "done" }] } });
    expect(v.live.toolCalls).toEqual({ c1: childCall });
  });

  it("a loaded history that holds the launch takes over what its sub-agent did so far", () => {
    const base = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: idle },
      { type: "event", event: ev(2, "agent.tool_call", childCall) },
      { type: "event", event: ev(3, "agent.subagent_message_delta", { parent_id: "other", text: "?" }) },
    ]);
    const v = reduceSession(base, { type: "history", turns: [launchTurn("bg")] });
    expect(v.live.subagents).toEqual({ other: { blocks: [{ type: "text", text: "?" }] } });
    expect(v.live.toolCalls).toEqual({});
    // Later work arrives live again, under the reloaded launch.
    const later = reduceSession(v, { type: "event", event: ev(4, "agent.subagent_message_delta", { parent_id: "bg", text: "more" }) });
    expect(later.live.subagents?.bg).toEqual({ blocks: [{ type: "text", text: "more" }] });
  });

  it("history leaves the running turn's own sub-agents alone", () => {
    const v = run([
      { type: "snapshot", epoch: "e1", seq: 1, snapshot: idle },
      { type: "event", event: ev(2, "agent.user_message", { message_id: "u2", blocks: [{ type: "text", text: "go" }] }) },
      { type: "event", event: ev(3, "agent.tool_call", { tool_call_id: "bg", title: "Agent", kind: "think", status: "in_progress", content: null }) },
      { type: "event", event: ev(4, "agent.subagent_message_delta", { parent_id: "bg", text: "x" }) },
      { type: "history", turns: [launchTurn("bg")] },
    ]);
    expect(v.live.subagents).toEqual({ bg: { blocks: [{ type: "text", text: "x" }] } });
  });
});
