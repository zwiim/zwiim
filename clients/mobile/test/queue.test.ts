import { describe, expect, it } from "vitest";
import type { AgentRequest } from "@zwiim/sdk";
import { requestTitle, type SessionItem } from "../src/sessions/model";
import { queueView, requestKey as key, reviewBarText, sessionsSummary, syncQueue, withNext, type Waiting } from "../src/sessions/queue";

function item(session_id: string, request: AgentRequest | null = null): SessionItem {
  return {
    session_id,
    title: `Session ${session_id}`,
    agent: "claude",
    workspace_id: "w1",
    free: false,
    movedTo: null,
    workspace: "zwiim · main",
    state: request ? "needs_you" : "working",
    live: true,
    request,
    activity: null,
    createdAt: 0,
    updatedAt: 0,
    waitingSince: request ? 0 : null,
  };
}

const a = item("a");
const b = item("b");
const c = item("c");
const d = item("d");

describe("sessionsSummary", () => {
  it("says what works and what waits, leaving out zeros", () => {
    expect(sessionsSummary({ working: [a, b], needsYou: [c] })).toBe("2 working · 1 waiting on you");
    expect(sessionsSummary({ working: [a], needsYou: [] })).toBe("1 working");
    expect(sessionsSummary({ working: [], needsYou: [c, d] })).toBe("2 waiting on you");
    expect(sessionsSummary({ working: [], needsYou: [] })).toBeNull();
  });
});

describe("withNext", () => {
  it("adds · next only while more wait", () => {
    expect(withNext("Allow once", true)).toBe("Allow once · next");
    expect(withNext("Allow once", false)).toBe("Allow once");
  });
});

const ask = (request_id: string, title: string): AgentRequest =>
  ({ kind: "permission", request_id, title, options: [], tool: null, plan_markdown: null }) as unknown as AgentRequest;
const w1 = item("s1", ask("r1", "Run tests")) as Waiting;
const w2 = item("s2", ask("r2", "Edit a file")) as Waiting;
const w3 = item("s3", ask("r3", "Approve the plan")) as Waiting;

describe("queue", () => {
  it("walks requests in the order they were waiting", () => {
    const q = syncQueue([], [w1, w2]);
    expect(q).toEqual([key(w1), key(w2)]);
    expect(queueView(q, [w1, w2])).toMatchObject({ current: w1, position: 1, total: 2, done: [false, false], more: true });
  });

  it("skips a request resolved elsewhere", () => {
    const q = [key(w1), key(w2), key(w3)];
    expect(queueView(q, [w2, w3])).toMatchObject({ current: w2, position: 2, done: [true, false, false], more: true });
    expect(queueView(q, [w1, w3])).toMatchObject({ current: w1, position: 1, done: [false, true, false], more: true });
  });

  it("appends new requests once, at the end", () => {
    const q = [key(w1), key(w2)];
    const again = { ...w1, request: ask("r9", "Run more tests") } as Waiting; // same session, next request
    const next = syncQueue(q, [w2, w3, again]);
    expect(next).toEqual([key(w1), key(w2), key(w3), key(again)]);
    expect(syncQueue(next, [w2, w3, again])).toBe(next);
  });

  it("is all clear when nothing waits", () => {
    expect(queueView([key(w1)], [])).toMatchObject({ current: null, position: 0, total: 1, done: [true], more: false });
    expect(queueView([], [])).toMatchObject({ current: null, total: 0 });
  });

  it("has no next on the last one", () => {
    expect(queueView([key(w1), key(w2)], [w2]).more).toBe(false);
  });
});

describe("reviewBarText", () => {
  it("counts the agents and lists what they ask", () => {
    expect(reviewBarText([w1])).toEqual({ title: "1 agent needs you", line: requestTitle(w1.request) });
    expect(reviewBarText([w1, w2]).title).toBe("2 agents need you");
    expect(reviewBarText([w1, w2]).line).toBe(`${requestTitle(w1.request)} · ${requestTitle(w2.request)}`);
  });
});
