// The connection strip (spec §9.2.5): one strip under the tabs when the link
// to the Host is really gone, never for a short blip.
//
// - Dropped link: "Reconnecting…", a countdown to the next try and Retry now.
//   The draft stays in the composer; "Back online" shows when it returns.
// - Stopped Host (this Mac's): the window starts it again once by itself;
//   if it stops again, or will not start, "Start it again" is the person's.

import { useEffect, useRef, useState } from "react";
import type { ConnectionState } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { HOST_NOT_RUNNING } from "@/lib/boot";
import { errorMessage, updateRequiredMessage, useController, useHost } from "@/lib/host-context";
import { usePresence } from "@/lib/presence";
import { hostRestartExpected, hostRestartSeen, useRestartPhase } from "@/panels/update-flow";
import { cn } from "@/lib/utils";

/** A link down for less than this is a blip: nothing is shown. */
export const BLIP_MS = 2000;
/** How long "Back online" stays. */
export const BACK_MS = 1700;
/** How long the automatic restart may take before the strip asks the person. */
export const RESTART_GRACE_MS = 20_000;
/**
 * How long this Mac's Host must stay stopped before the window starts it: a supervised restart
 * (an update, Restart now) relaunches it by itself well within this.
 */
export const STOP_GRACE_MS = 5000;

type Strip =
  | { kind: "drop" }
  | { kind: "restarting" }
  | { kind: "down" }
  | { kind: "failed"; text: string }
  | { kind: "back" };

const TONE: Record<Strip["kind"], string> = {
  drop: "bg-warn/10",
  restarting: "bg-brand-soft",
  down: "bg-destructive/5",
  failed: "bg-destructive/5",
  back: "bg-done/10",
};
const DOT: Record<Strip["kind"], string> = {
  drop: "bg-warn motion-safe:animate-breathe",
  restarting: "bg-brand motion-safe:animate-breathe",
  down: "bg-destructive",
  failed: "bg-destructive",
  back: "bg-done",
};

/** This Mac's Host is not running (its discovery says so). */
export function hostStopped(c: ConnectionState, remote: boolean): boolean {
  return !remote && c.status === "reconnecting" && c.error?.code === HOST_NOT_RUNNING;
}

/**
 * What the composer says while nothing can be sent, or null while it can. The
 * draft stays either way.
 */
export function offlinePlaceholder(c: ConnectionState, remote: boolean): string | null {
  if (c.status === "live") return null;
  if (c.status === "incompatible") return "Restart Zwiim to keep working. Changes wait until then.";
  if (hostStopped(c, remote)) return "Zwiim on this Mac stopped. Start it again to send.";
  if (c.status === "unauthenticated" || c.status === "error") return "Not connected. Your draft is kept.";
  return "Reconnecting. Keep typing; your draft is kept.";
}

/** What the strip shows now, and what its buttons do. */
export interface StripModel {
  strip: Strip | null;
  remote: boolean;
  /** Seconds to the next try, while one is scheduled. */
  seconds: number | null;
  reconnecting: boolean;
  starting: boolean;
  startError: string | null;
  start(): void;
  retry(): void;
}

/**
 * The strip's state, kept by the workbench: the strip shows in different places (under the tabs, or
 * on top with nothing open), and the one automatic restart must be remembered across them.
 */
export function useConnectionStrip(remote: boolean, onStartHost?: () => Promise<void>): StripModel {
  const controller = useController();
  const conn = useHost((s) => s.connection);
  const live = conn.status === "live";
  const stopped = hostStopped(conn, remote);
  const failed = conn.status === "unauthenticated" || conn.status === "error" || conn.status === "incompatible";
  // A restart Zwiim asked for (an update, Restart now), or one the Host said it was draining for,
  // is not a crash: it reads as a dropped link, and the one automatic start is kept for a real stop.
  useRestartPhase();
  const draining = useRef(false);
  if (conn.error?.code === "host_restarting") draining.current = true;
  const [plannedOver, setPlannedOver] = useState(false);
  const planned = !plannedOver && (draining.current || hostRestartExpected());
  useEffect(() => {
    if (!live) return;
    draining.current = false;
    hostRestartSeen();
    setPlannedOver(false);
  }, [live]);
  // A planned restart that never comes back is a stop after all.
  useEffect(() => {
    if (!stopped || !planned) return;
    const t = window.setTimeout(() => setPlannedOver(true), RESTART_GRACE_MS);
    return () => window.clearTimeout(t);
  }, [stopped, planned]);
  /** This Mac's Host stopped by itself (not a planned restart). */
  const crashed = stopped && !planned;

  // Only a link that was up can drop; the first connect is the splash's.
  const wasLive = useRef(live);
  if (live) wasLive.current = true;
  const [dropped, setDropped] = useState(false);
  const [back, setBack] = useState(false);
  useEffect(() => {
    if (live) {
      if (dropped) {
        setDropped(false);
        setBack(true);
      }
      return;
    }
    // A refusal shows even on the first connect; a drop needs a link that was up.
    if ((!wasLive.current && !failed) || dropped) return;
    setBack(false);
    // A refusal is news at once; a dropped link or a stopped Host only once it stays down.
    if (failed) return setDropped(true);
    const t = window.setTimeout(() => setDropped(true), BLIP_MS);
    return () => window.clearTimeout(t);
  }, [live, failed, dropped]);
  useEffect(() => {
    if (!back) return;
    const t = window.setTimeout(() => setBack(false), BACK_MS);
    return () => window.clearTimeout(t);
  }, [back]);

  // One automatic restart, then the person's button.
  const restartedOnce = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  async function start(auto: boolean) {
    if (!onStartHost) return;
    setStarting(true);
    setStartError(null);
    if (auto) setRestarting(true);
    try {
      await onStartHost();
      controller.client.retryNow();
    } catch (e) {
      setRestarting(false);
      setStartError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }
  // Only once it stays stopped, so a supervised relaunch wins first.
  useEffect(() => {
    if (!crashed || !onStartHost || restartedOnce.current) return;
    const t = window.setTimeout(() => {
      restartedOnce.current = true;
      void start(true);
    }, STOP_GRACE_MS);
    return () => window.clearTimeout(t);
  }, [crashed, onStartHost]);
  useEffect(() => {
    if (live) setRestarting(false);
    if (!restarting) return;
    const t = window.setTimeout(() => setRestarting(false), RESTART_GRACE_MS);
    return () => window.clearTimeout(t);
  }, [live, restarting]);

  // The next try, counted down.
  const [now, setNow] = useState(() => Date.now());
  const retryAt = useRef<number | null>(null);
  useEffect(() => {
    retryAt.current = conn.retryInMs !== null ? Date.now() + conn.retryInMs : null;
    setNow(Date.now());
  }, [conn]);
  const counting = dropped && conn.status === "reconnecting";
  useEffect(() => {
    if (!counting) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [counting]);

  let strip: Strip | null = null;
  if (dropped && !live) {
    if (conn.status === "incompatible") {
      strip = { kind: "failed", text: `${updateRequiredMessage(conn.compat, remote)} Changes wait until then.` };
    } else if (conn.status === "unauthenticated") {
      strip = { kind: "failed", text: "This app is no longer authorized by the host. Changes wait until it is." };
    } else if (conn.status === "error") {
      strip = { kind: "failed", text: "Not connected to the host. Changes wait until it is back." };
    } else if (crashed && onStartHost && (restartedOnce.current || startError)) {
      strip = { kind: restarting ? "restarting" : "down" };
    } else strip = { kind: "drop" };
  } else if (back) strip = { kind: "back" };

  return {
    strip,
    remote,
    seconds: retryAt.current !== null ? Math.max(0, Math.ceil((retryAt.current - now) / 1000)) : null,
    reconnecting: conn.status === "reconnecting",
    starting,
    startError,
    start: () => void start(false),
    retry: () => controller.client.retryNow(),
  };
}

export function ConnectionStrip({ model }: { model: StripModel }) {
  const { strip, seconds, starting, startError } = model;
  // Leaving, the strip keeps saying what it said.
  const last = useRef<Strip | null>(strip);
  if (strip) last.current = strip;
  const { mounted, state } = usePresence(strip !== null, 300);
  if (!mounted || !last.current) return null;
  const shown = last.current;
  const where = model.remote ? "the host" : "this Mac";

  return (
    <div className="collapsible shrink-0" data-state={state}>
      <div>
        <div
          className={cn("text-ui flex min-h-10 items-center gap-2.5 border-b px-4 py-1.5", TONE[shown.kind])}
          role="status"
          data-testid="connection-strip"
          data-kind={shown.kind}
        >
          <span className={cn("size-2 shrink-0 rounded-full", DOT[shown.kind])} aria-hidden />
          <span className="min-w-0 flex-1">
            {shown.kind === "drop" && (
              <>
                Reconnecting to {where}…{" "}
                {model.reconnecting && seconds !== null && (
                  <span className="text-muted-foreground tabular-nums">trying again in {seconds}s</span>
                )}
              </>
            )}
            {shown.kind === "restarting" && "Zwiim on this Mac stopped. Starting it again…"}
            {shown.kind === "down" && (
              <>
                Zwiim on this Mac stopped. <span className="text-muted-foreground">Your chats are kept.</span>
                {startError && (
                  <span className="text-destructive block text-xs" role="alert">
                    Couldn't start it: {startError}
                  </span>
                )}
              </>
            )}
            {shown.kind === "failed" && shown.text}
            {shown.kind === "back" && "Back online. Nothing was lost."}
          </span>
          {shown.kind === "drop" && (
            <Button size="xs" variant="outline" onClick={model.retry}>
              Retry now
            </Button>
          )}
          {shown.kind === "down" && (
            <Button size="xs" variant="brand" disabled={starting} onClick={model.start}>
              {starting ? "Starting…" : "Start it again"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
