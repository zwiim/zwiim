// The splash (spec §9.2.1): the window paints at once with the Z mark, which
// draws itself; a ring appears and one dot joins it per agent found. The line
// under it says what is happening. It waits for the Host only, never for an
// agent's download, and holds nothing focusable: a click or a key skips it.

import { useEffect, useRef, useState } from "react";
import type { AgentSummary } from "@zwiim/sdk";
import { agentBrand } from "@/components/AgentIcon";
import { useHost } from "@/lib/host-context";
import { lastSelection } from "@/lib/prefs";
import { cn } from "@/lib/utils";

/** The most dots the ring shows. */
const MAX_DOTS = 6;
/** How long the splash waits for the agent list once the Host answers. */
export const AGENTS_WAIT_MS = 1500;
/** How long each line after the Host answered stays. */
const FOUND_MS = 700;
const OPENING_MS = 500;
/** The fade out (`animate-splash-out`). */
const OUT_MS = 280;

/** "3 agents found: Claude Code, Codex and OpenCode" */
export function agentsFoundLine(names: string[]): string {
  const list = names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.length} ${names.length === 1 ? "agent" : "agents"} found: ${list}`;
}

/** The mark, its ring and the agents' dots, with the line under them. */
export function Splash({
  line,
  agents = [],
  leaving = false,
  onSkip,
}: {
  line: string;
  agents?: Pick<AgentSummary, "agent" | "name">[];
  leaving?: boolean;
  onSkip?(): void;
}) {
  const dots = agents.slice(0, MAX_DOTS);
  return (
    <div
      className={cn(
        "bg-background fixed inset-0 z-50 flex flex-col items-center justify-center gap-3",
        leaving ? "animate-splash-out pointer-events-none" : "animate-fade-in",
      )}
      data-testid="splash"
      onClick={onSkip}
    >
      <div className="relative size-24">
        <span
          className="border-border motion-safe:animate-splash-ring absolute inset-0 rounded-full border"
          aria-hidden
        />
        {dots.map((a, i) => {
          // On the ring, spread evenly (a third of the way round for up to three).
          const turn = (i * 2 * Math.PI) / Math.max(3, dots.length);
          return (
            <span
              key={a.agent}
              className="motion-safe:animate-splash-dot absolute size-2 rounded-full"
              style={{
                background: agentBrand(a.agent, a.name).dot,
                left: `calc(50% - 4px + ${Math.round(Math.sin(turn) * 48)}px)`,
                top: `calc(50% - 4px - ${Math.round(Math.cos(turn) * 48)}px)`,
                animationDelay: `${i * 120}ms`,
              }}
              aria-hidden
            />
          );
        })}
        <svg viewBox="0 0 64 64" className="absolute inset-4 size-16" aria-hidden>
          <rect x="4" y="4" width="56" height="56" rx="15" className="fill-foreground" />
          <path
            d="M22 22h20L22 42h20"
            pathLength={1}
            className="stroke-background motion-safe:animate-splash-draw"
            fill="none"
            strokeWidth={5}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={1}
          />
        </svg>
      </div>
      <p className="text-base font-semibold">Zwiim</p>
      {/* Each line replaces the last, said once. */}
      <p className="text-muted-foreground text-ui" role="status" aria-live="polite" key={line}>
        <span className="animate-fade-in">{line}</span>
      </p>
    </div>
  );
}

/**
 * The splash over the workbench once the Host answered: "Finding your agents"
 * until the list comes (at most {@link AGENTS_WAIT_MS}), how many were found,
 * then "Opening <worktree>" when one is remembered, then a fade. Never waits on
 * a download: an agent still downloading is just not counted yet.
 */
export function SplashOver({ onDone }: { onDone(): void }) {
  const agents = useHost((s) => s.agents);
  const hostId = useHost((s) => s.host?.host_id ?? null);
  const workspaces = useHost((s) => s.workspaces);
  const [waited, setWaited] = useState(false);
  const [step, setStep] = useState<"finding" | "found" | "opening" | "leaving">("finding");
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const t = window.setTimeout(() => setWaited(true), AGENTS_WAIT_MS);
    return () => window.clearTimeout(t);
  }, []);

  const found = (agents ?? []).filter((a) => a.available);
  const selected = hostId ? lastSelection(hostId)?.workspaceId : null;
  const opening = workspaces?.find((w) => w.workspace_id === selected && !w.removed) ?? null;

  useEffect(() => {
    if (step === "finding" && (agents !== null || waited)) setStep(found.length > 0 ? "found" : "opening");
  }, [step, agents, waited, found.length]);
  useEffect(() => {
    if (step === "finding") return;
    if (step === "opening" && !opening) {
      setStep("leaving");
      return;
    }
    const ms = step === "found" ? FOUND_MS : step === "opening" ? OPENING_MS : OUT_MS;
    const t = window.setTimeout(() => {
      if (step === "found") setStep("opening");
      else if (step === "opening") setStep("leaving");
      else done.current();
    }, ms);
    return () => window.clearTimeout(t);
  }, [step, opening]);

  // Any key skips it; it never holds focus. While it shows, a plain key stops here, so the key that
  // skips it never reaches what waits behind (Enter on first run's Open a folder…); a chord with
  // ⌘, ⌃ or ⌥ (⌘⇧A) still goes on to the app.
  useEffect(() => {
    const plain = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;
    const swallow = (e: KeyboardEvent) => {
      if (!plain(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const skip = (e: KeyboardEvent) => {
      setStep("leaving");
      swallow(e);
    };
    window.addEventListener("keydown", skip, true);
    // Space acts on its key up.
    window.addEventListener("keyup", swallow, true);
    return () => {
      window.removeEventListener("keydown", skip, true);
      window.removeEventListener("keyup", swallow, true);
    };
  }, []);

  const line =
    step === "finding"
      ? "Finding your agents"
      : step === "found"
        ? agentsFoundLine(found.map((a) => a.name))
        : opening
          ? `Opening ${opening.alias ?? opening.name}`
          : found.length > 0
            ? agentsFoundLine(found.map((a) => a.name))
            : "Finding your agents";
  return (
    <Splash
      line={line}
      agents={step === "finding" ? [] : found}
      leaving={step === "leaving"}
      onSkip={() => setStep("leaving")}
    />
  );
}
