// A message sent from the code goes to the session the way the composer's does: now, into the running turn, or behind it.

import { hasCapability, type FollowUpOutcome, type HostController } from "@zwiim/sdk";
import { followUpMode } from "@/lib/prefs";

/** How it went out, and the id it went under (one that waits goes out under its place in the queue instead). */
export interface Sent {
  outcome: FollowUpOutcome;
  id: string;
}

export async function sendFromCode(controller: HostController, session_id: string, text: string): Promise<Sent> {
  const { connection, sessions } = controller.store.getState();
  const id = crypto.randomUUID();
  const params = { session_id, blocks: [{ type: "text" as const, text }], client_message_id: id };
  if (!hasCapability(connection.compat, "session.follow_ups")) {
    await controller.sendMessage(params);
    return { outcome: "sent", id };
  }
  const running = sessions[session_id]?.agentStatus === "prompting";
  const steer = running && followUpMode() === "steer" && hasCapability(connection.compat, "session.steer");
  return { outcome: await controller.sendFollowUp(steer ? { ...params, steer } : params), id };
}
