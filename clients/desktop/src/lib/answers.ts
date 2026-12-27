// Answering what an agent asks. The card in the chat and the strip over the code answer the same request: whichever is
// pressed first sends, the other holds still, and the chat gets the one line that says what was answered.

import { useSyncExternalStore } from "react";
import type { AgentRequest, HostController, RequestAnswer } from "@zwiim/sdk";
import { receiptOf, type Receipt } from "@/panels/activity/Receipt";
import { useController } from "./host-context";

interface Answered {
  /** The request an answer is on its way for, or arrived for: it takes no other. */
  sent: string | null;
  /** What was answered this turn, never saved: a reload shows none. */
  receipts: readonly Receipt[];
}
const NONE: Answered = { sent: null, receipts: [] };
const hosts = new WeakMap<HostController, Map<string, Answered>>();
const listeners = new Set<() => void>();

const of = (controller: HostController, sessionId: string) => hosts.get(controller)?.get(sessionId) ?? NONE;
function put(controller: HostController, sessionId: string, change: Partial<Answered>): void {
  let sessions = hosts.get(controller);
  if (!sessions) hosts.set(controller, (sessions = new Map()));
  sessions.set(sessionId, { ...of(controller, sessionId), ...change });
  for (const l of [...listeners]) l();
}

/** Send `answer`; the id of the session a plan was handed off to, if one was. Does nothing once another answer went. */
export async function answerRequest(
  controller: HostController,
  session_id: string,
  request: AgentRequest,
  answer: RequestAnswer,
): Promise<string | undefined> {
  const { request_id } = request;
  if (of(controller, session_id).sent === request_id) return;
  put(controller, session_id, { sent: request_id });
  let result: { session_id?: string };
  try {
    result = await controller.client.request("session.respond", { session_id, request_id, ...answer });
  } catch (e) {
    put(controller, session_id, { sent: null });
    throw e;
  }
  const receipt = receiptOf(request, answer);
  if (receipt) put(controller, session_id, { receipts: [...of(controller, session_id).receipts.filter((r) => r.id !== receipt.id), receipt] });
  return result.session_id;
}

export function clearReceipts(controller: HostController, sessionId: string): void {
  if (of(controller, sessionId).receipts.length) put(controller, sessionId, { receipts: [] });
}

export function useAnswers(sessionId: string | null | undefined): Answered {
  const controller = useController();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (sessionId ? of(controller, sessionId) : NONE),
  );
}
