// A message sent from the code goes to the session the way the composer's does: now, into the running turn, or behind it.

import { hasCapability, type FollowUpOutcome, type HostController } from "@zwiim/sdk";
import { followUpMode } from "@/lib/prefs";

export async function sendFromCode(controller: HostController, session_id: string, text: string): Promise<FollowUpOutcome> {
  const { connection, sessions } = controller.store.getState();
  const params = { session_id, blocks: [{ type: "text" as const, text }], client_message_id: crypto.randomUUID() };
  if (!hasCapability(connection.compat, "session.follow_ups")) {
    await controller.sendMessage(params);
    return "sent";
  }
  const running = sessions[session_id]?.agentStatus === "prompting";
  const steer = running && followUpMode() === "steer" && hasCapability(connection.compat, "session.steer");
  return controller.sendFollowUp(steer ? { ...params, steer } : params);
}
