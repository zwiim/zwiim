import { Button } from "@/components/ui/button";
import { useOpenAgents } from "@/panels/agents/open";

/**
 * The agent refused the turn until it is signed in again. Signing in happens
 * in the Agents library, so the card opens it; where none is offered it only
 * says why the turn stopped.
 */
export function SignInNeededCard({ message, agent }: { message: string; agent?: string }) {
  const openAgents = useOpenAgents();
  return (
    <div
      // `surface` card with the 3pt `err` rule on its leading edge.
      className="bg-card animate-enter flex flex-col gap-2 rounded-xl p-4 shadow-[inset_3px_0_0_var(--destructive)] motion-reduce:animate-none"
      data-testid="sign-in-needed-card"
      role="alert"
    >
      <p className="text-sm">{message}</p>
      {openAgents && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => openAgents(agent)}>
            Sign in →
          </Button>
        </div>
      )}
    </div>
  );
}
