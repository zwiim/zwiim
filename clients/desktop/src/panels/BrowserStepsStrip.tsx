// The session's browser recording as a strip along the bottom of the Browser
// tab (spec 7.4.2): one card per agent step, oldest on the left, a small
// picture and a two-line caption each. ▶ plays the steps back over the page;
// a card shows its moment, with "Back to live" to return. A replay only
// draws pictures: it never sends input to the live page. The cards fold away
// under the header row, remembered on this computer.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, LoaderCircle, Pause, Play } from "lucide-react";
import type { BrowserStep, HostController } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useController, useHost } from "@/lib/host-context";
import { browserStepsFolded, rememberBrowserStepsFolded } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";

/** How long a replay shows each step (spec 7.4.2: about 1.1s). */
export const REPLAY_STEP_MS = 1100;
/** Steps the Host sends at once; fewer means there are no older ones. */
const PAGE = 50;
/** At most one read of new steps this often while the agent works. */
const REFRESH_MS = 1000;
/** And one more after its last action: the Host keeps a step once the action has finished. */
const SETTLE_MS = 3000;
/** Pictures kept in memory, newest read last. */
const IMAGES_KEPT = 200;

/** Step pictures, shared by the strip and the replay so each is read once. */
const images = new Map<string, Promise<string>>();

function stepImage(controller: HostController, sessionId: string, seq: number): Promise<string> {
  const key = `${sessionId}:${seq}`;
  let found = images.get(key);
  if (!found) {
    found = controller.browserStepImage(sessionId, seq).then((jpeg) => `data:image/jpeg;base64,${jpeg}`);
    // A failed read is tried again next time.
    found.catch(() => images.delete(key));
    images.set(key, found);
    if (images.size > IMAGES_KEPT) images.delete(images.keys().next().value!);
  }
  return found;
}

function useStepImage(sessionId: string, seq: number | null): string | null {
  const controller = useController();
  const [src, setSrc] = useState<{ seq: number; src: string } | null>(null);
  useEffect(() => {
    if (seq === null) return;
    let live = true;
    stepImage(controller, sessionId, seq).then(
      (s) => live && setSrc({ seq, src: s }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [controller, sessionId, seq]);
  return src && src.seq === seq ? src.src : null;
}

/**
 * The session's steps, oldest first. Read only while `active` (the Browser
 * tab on screen): once as it becomes so, again as its agent works in one of
 * its tabs, and older ones on request. None without a session.
 */
export function useBrowserSteps(sessionId: string | null, active = true) {
  const controller = useController();
  const [steps, setSteps] = useState<BrowserStep[]>([]);
  const [more, setMore] = useState(false);
  // Reads still out when the session changes land nowhere.
  const current = useRef(sessionId);
  current.current = sessionId;
  const merge = useCallback((from: string, got: BrowserStep[]) => {
    if (current.current !== from) return;
    setSteps((was) => {
      const bySeq = new Map(was.map((s) => [s.seq, s]));
      for (const s of got) bySeq.set(s.seq, s);
      return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    });
  }, []);
  const read = useCallback(() => {
    if (!sessionId) return Promise.resolve(null);
    return controller.browserSteps(sessionId).then(
      (s) => {
        merge(sessionId, s);
        return s;
      },
      () => null,
    );
  }, [controller, sessionId, merge]);

  // A new session starts empty; whether there are older steps is known from its first read.
  const firstRead = useRef(true);
  useEffect(() => {
    setSteps([]);
    setMore(false);
    firstRead.current = true;
  }, [sessionId]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void read().then((s) => {
      if (!live || !s || !firstRead.current) return;
      firstRead.current = false;
      setMore(s.length >= PAGE);
    });
    return () => {
      live = false;
    };
  }, [read, active]);

  // The agent acting in one of this session's tabs: its step lands once the action is done.
  const acted = useHost((s) => {
    const a = s.browser.agentTab;
    if (!a || !sessionId) return 0;
    const ours = s.browser.tabs.some(
      (t) => t.tab_id === a.tab_id && t.owner.kind === "session" && t.owner.session_id === sessionId,
    );
    return ours ? a.seq : 0;
  });
  const latestRead = useRef(read);
  latestRead.current = read;
  const throttle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Hidden, nothing is read; showing again reads once (above).
  useEffect(() => {
    if (!acted || !active) return;
    if (!throttle.current)
      throttle.current = setTimeout(() => {
        throttle.current = null;
        void latestRead.current();
      }, REFRESH_MS);
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => void latestRead.current(), SETTLE_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acted]);
  useEffect(() => {
    if (active) return;
    if (throttle.current) clearTimeout(throttle.current);
    if (settle.current) clearTimeout(settle.current);
    throttle.current = settle.current = null;
  }, [active]);
  useEffect(
    () => () => {
      if (throttle.current) clearTimeout(throttle.current);
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );

  const older = useCallback(() => {
    const first = steps[0];
    if (!first || !more || !sessionId) return;
    setMore(false);
    controller.browserSteps(sessionId, first.seq).then(
      (s) => {
        merge(sessionId, s);
        if (current.current === sessionId) setMore(s.length >= PAGE);
      },
      () => setMore(true),
    );
  }, [controller, sessionId, steps, more, merge]);

  return { steps, more, older };
}

/**
 * What the page area shows: the live page (`view` null), or one step's
 * picture. While `playing`, the view moves on a step every REPLAY_STEP_MS and
 * returns to live after the last. Steps are named by `seq`, so new ones (or
 * older ones read in) never move a replay.
 */
export function useReplay(steps: BrowserStep[], sessionId: string | null) {
  const [view, setView] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  // Another session's steps share its numbers: start over live.
  useEffect(() => {
    setView(null);
    setPlaying(false);
  }, [sessionId]);
  const latest = useRef(steps);
  latest.current = steps;
  // A step trimmed away (or a session change) leaves the replay.
  const shown = view !== null && steps.some((s) => s.seq === view) ? view : null;

  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => {
      const list = latest.current;
      const next = list[list.findIndex((s) => s.seq === view) + 1];
      if (view !== null && next) setView(next.seq);
      else {
        setPlaying(false);
        setView(null);
      }
    }, REPLAY_STEP_MS);
    return () => clearTimeout(t);
  }, [playing, view]);

  const newest = steps.at(-1)?.seq ?? null;
  return {
    view: shown,
    playing: playing && shown !== null,
    /** Show step `seq`; the newest is the live page. */
    pick(seq: number) {
      setPlaying(false);
      setView(seq === newest ? null : seq);
    },
    play() {
      const first = latest.current[0];
      if (!first) return;
      // From the start, unless a moment short of the newest is showing: then on from there.
      if (shown === null || shown === newest) setView(first.seq);
      setPlaying(true);
    },
    pause() {
      setPlaying(false);
    },
    live() {
      setPlaying(false);
      setView(null);
    },
  };
}

export type Replay = ReturnType<typeof useReplay>;

/** `m:ss` from the first step to this one. */
function since(steps: BrowserStep[], step: BrowserStep): string {
  const s = Math.max(0, Math.round((step.at - (steps[0]?.at ?? step.at)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A step's moment over the page area, with its badge. It takes the pointer, so nothing reaches the page. */
export function StepReplay({ sessionId, steps, seq }: { sessionId: string; steps: BrowserStep[]; seq: number }) {
  const step = steps.find((s) => s.seq === seq);
  const src = useStepImage(sessionId, seq);
  if (!step) return null;
  return (
    <div className="bg-background absolute inset-0 flex items-center justify-center" data-testid="step-replay">
      {src && <img src={src} alt={step.action} className="max-h-full max-w-full object-contain" />}
      <span className="bg-foreground/70 text-background text-2xs absolute top-2 right-2 flex h-5 items-center rounded-full px-2 tabular-nums">
        Replay · {since(steps, step)}
      </span>
    </div>
  );
}

/** The strip: ▶ / ❚❚, where the replay is, and the cards. */
export function BrowserStepsStrip({
  sessionId,
  steps,
  more,
  onOlder,
  working,
  replay,
}: {
  sessionId: string;
  steps: BrowserStep[];
  more: boolean;
  onOlder(): void;
  /** The session's agent is at work: its newest step is still going. */
  working: boolean;
  replay: Replay;
}) {
  const row = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<number, HTMLDivElement>());
  const folded = usePref(browserStepsFolded);
  const newest = steps.at(-1)?.seq ?? null;
  const selected = replay.view ?? newest;
  const at = steps.findIndex((s) => s.seq === selected);
  const where =
    replay.view === null ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}` : `Step ${at + 1} of ${steps.length}`;

  // Said once a replay pauses or ends, not at each of its steps.
  const [said, setSaid] = useState("");
  const wasPlaying = useRef(replay.playing);
  useEffect(() => {
    if (wasPlaying.current && !replay.playing) setSaid(replay.view === null ? `Replay over, ${where}` : `Paused, ${where}`);
    wasPlaying.current = replay.playing;
  }, [replay.playing, replay.view, where]);

  // The selected card stays in view; live, that is the newest as each arrives.
  useEffect(() => {
    if (selected !== null) cards.current.get(selected)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected]);

  // Older steps go in on the left without moving what is in view.
  const width = useRef<{ first: number; scrollWidth: number } | null>(null);
  useLayoutEffect(() => {
    const el = row.current;
    const was = width.current;
    const first = steps[0]?.seq ?? 0;
    if (el && was && first < was.first) el.scrollLeft += el.scrollWidth - was.scrollWidth;
    width.current = el ? { first, scrollWidth: el.scrollWidth } : null;
  }, [steps]);

  const choose = (index: number) => {
    const step = steps[Math.max(0, Math.min(steps.length - 1, index))];
    if (!step) return;
    replay.pick(step.seq);
    cards.current.get(step.seq)?.focus();
  };

  return (
    <section className="relative shrink-0 border-t pt-1.5 pb-2" aria-label="Agent steps">
      {replay.view !== null && at >= 0 && (
        <div className="bg-muted absolute inset-x-2.5 top-0 h-0.5" aria-hidden>
          <div className="bg-brand h-full" style={{ width: `${((at + 1) / steps.length) * 100}%` }} />
        </div>
      )}
      <div className="text-muted-foreground flex items-center gap-2 px-2.5 pb-1.5 text-xs">
        <Tooltip content={replay.playing ? "Pause" : "Play the steps"}>
          <Button
            size="icon-sm"
            variant="default"
            className="size-6 rounded-full [&_svg:not([class*='size-'])]:size-3"
            aria-label={replay.playing ? "Pause" : "Play the steps"}
            onClick={() => (replay.playing ? replay.pause() : replay.play())}
          >
            {replay.playing ? <Pause /> : <Play className="fill-current" />}
          </Button>
        </Tooltip>
        <span className="text-foreground font-medium">{where}</span>
        <span className="sr-only" role="status">
          {said}
        </span>
        {replay.view === null ? (
          <span className="text-brand text-2xs ml-auto flex items-center gap-1">
            <span className="bg-brand size-1.5 rounded-full" aria-hidden />
            Live
          </span>
        ) : (
          <button className="text-brand ml-auto rounded-sm text-xs hover:underline" onClick={replay.live}>
            Back to live
          </button>
        )}
        <Tooltip content={folded ? "Show the steps" : "Hide the steps"}>
          <Button
            size="icon-sm"
            variant="ghost"
            className="size-6"
            aria-label={folded ? "Show the steps" : "Hide the steps"}
            aria-expanded={!folded}
            onClick={() => rememberBrowserStepsFolded(!folded)}
          >
            {folded ? <ChevronUp /> : <ChevronDown />}
          </Button>
        </Tooltip>
      </div>
      {!folded && (
        <div
          ref={row}
          role="listbox"
          // Always on screen, not a popup: Esc still closes the drawer around it.
          data-standing=""
          aria-label="Steps"
          aria-orientation="horizontal"
          className="flex gap-2 overflow-x-auto overscroll-x-contain px-2.5 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onScroll={(e) => {
            if (more && e.currentTarget.scrollLeft < 8) onOlder();
          }}
          onKeyDown={(e) => {
            const to: Record<string, number> = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: steps.length - 1 };
            if (!(e.key in to)) return;
            e.preventDefault();
            e.stopPropagation();
            choose(to[e.key]);
          }}
        >
          {steps.map((step) => (
            <StepCard
              key={step.seq}
              ref={(n) => {
                if (n) cards.current.set(step.seq, n);
                else cards.current.delete(step.seq);
              }}
              sessionId={sessionId}
              step={step}
              when={since(steps, step)}
              selected={step.seq === selected}
              going={working && step.seq === newest}
              onPick={() => replay.pick(step.seq)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function StepCard({
  ref,
  sessionId,
  step,
  when,
  selected,
  going,
  onPick,
}: {
  ref: (n: HTMLDivElement | null) => void;
  sessionId: string;
  step: BrowserStep;
  when: string;
  selected: boolean;
  going: boolean;
  onPick(): void;
}) {
  const src = useStepImage(sessionId, step.seq);
  return (
    <div
      ref={ref}
      role="option"
      aria-selected={selected}
      aria-label={`${step.action}, ${when}`}
      tabIndex={selected ? 0 : -1}
      className={cn(
        "rounded-control shrink-0 cursor-pointer p-0.5 text-left transition-colors outline-none focus-visible:ring-2",
        selected ? "bg-brand-soft ring-brand ring-1 ring-inset" : "hover:bg-muted",
      )}
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onPick();
      }}
    >
      {src ? (
        <img src={src} alt="" className="bg-background ring-border rounded-chip h-15 w-24.5 object-cover object-top ring-1" />
      ) : (
        <span className="bg-muted rounded-chip block h-15 w-24.5" aria-hidden />
      )}
      <span
        className={cn(
          "text-2xs mt-1 line-clamp-2 h-7 w-24.5 break-words",
          selected ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {going && <LoaderCircle className="text-brand mr-1 inline size-2.5 align-[-1px] motion-safe:animate-spin" aria-hidden />}
        {step.action}
      </span>
    </div>
  );
}
