// The Sessions tab's summary and the Review-all queue (DESIGN.md, Sessions
// tab): what waits, in what order, and how far the person has got. Pure, so
// it is tested without a phone.

import type { AgentRequest } from "@zwiim/sdk";
import type { SessionItem, SessionSections } from "./model";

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
