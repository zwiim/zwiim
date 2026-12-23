// Sessions with no workspace ("free sessions"): started with `session.start`
// without `workspace_id`, listed in `HostState.freeSessions`.

import { hasCapability, type Compatibility } from "./compat";

/** Whether this Host starts sessions with no workspace. */
export function supportsFreeSessions(compat: Compatibility | null): boolean {
  return hasCapability(compat, "session.free");
}
