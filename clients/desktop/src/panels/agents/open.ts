// Opening the Agents library (spec §9.3) from anywhere below the workbench:
// ⌘⇧A, the model picker's +, Settings › Manage agents… and first run's
// "Other agents" all ask through this context.

import { createContext, useContext } from "react";

/** Opens the Agents library, at `agent` when given. */
export type OpenAgents = (agent?: string) => void;

export const OpenAgentsContext = createContext<OpenAgents | null>(null);

/** Opens the Agents library; null where none is offered. */
export function useOpenAgents(): OpenAgents | null {
  return useContext(OpenAgentsContext);
}
