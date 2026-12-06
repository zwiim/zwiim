// The Sessions tab's summary and the Review-all queue (DESIGN.md, Sessions
// tab): what waits, in what order, and how far the person has got. Pure, so
// it is tested without a phone.

import type { AgentRequest } from "@zwiim/sdk";
import { requestTitle, type SessionItem, type SessionSections } from "./model";

/** A session waiting on the person, with what it asks. */
export type Waiting = SessionItem & { request: AgentRequest };

/** One request's identity across the host: a session asks one thing at a time, then maybe another. */
export const requestKey = (item: Waiting): string => `${item.session_id}:${item.request.request_id}`;

/** The line under the Sessions title: "2 working · 1 waiting on you"; null when neither. */
export function sessionsSummary(sections: Pick<SessionSections, "working" | "needsYou">): string | null {
  const parts = [
    sections.working.length ? `${sections.working.length} working` : null,
    sections.needsYou.length ? `${sections.needsYou.length} waiting on you` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** The primary answer's label in the queue: "Allow once · next" while another request waits after it. */
export function withNext(label: string, more: boolean): string {
  return more ? `${label} · next` : label;
}

const isWaiting = (i: SessionItem): i is Waiting => i.request !== null;

/** The queue with every waiting request not in it yet appended, in waiting order; the same array when none is new. */
export function syncQueue(queue: readonly string[], waiting: readonly SessionItem[]): readonly string[] {
  const known = new Set(queue);
  const fresh = waiting.filter(isWaiting).map(requestKey).filter((k) => !known.has(k));
  return fresh.length ? [...queue, ...fresh] : queue;
}

export interface QueueView {
  /** The first request in the queue still waiting; null when all clear. */
  current: Waiting | null;
  /** Its place in the queue, from 1; 0 when all clear. */
  position: number;
  total: number;
  /** Per queued request: no longer waiting (answered here or elsewhere). */
  done: boolean[];
  /** Another queued request still waits after the current one. */
  more: boolean;
}

/** Where the queue stands, from what the host says still waits. */
export function queueView(queue: readonly string[], waiting: readonly SessionItem[]): QueueView {
  const live = new Map(waiting.filter(isWaiting).map((i) => [requestKey(i), i]));
  const done = queue.map((k) => !live.has(k));
  const index = done.indexOf(false);
  return {
    current: index < 0 ? null : live.get(queue[index]!)!,
    position: index + 1,
    total: queue.length,
    done,
    more: index >= 0 && done.indexOf(false, index + 1) >= 0,
  };
}

/** The review bar: how many agents need the person, and what they ask in one line. */
export function reviewBarText(needsYou: readonly SessionItem[]): { title: string; line: string } {
  const n = needsYou.length;
  return {
    title: n === 1 ? "1 agent needs you" : `${n} agents need you`,
    line: needsYou.filter(isWaiting).map((i) => requestTitle(i.request)).join(" · "),
  };
}
