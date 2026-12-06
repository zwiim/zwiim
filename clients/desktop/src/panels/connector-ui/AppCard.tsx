import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { AppWindow, ChevronDown, Maximize2, Minimize2 } from "lucide-react";
import type { ConnectorUiCard } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useKeptState } from "@/panels/activity/kept";
import { useAppView, type AppDisplay, type AppViewState, type LinkAsk } from "./useAppView";

/** Whether this WebKit has the top layer (`popover`): Safari 17 on. Without it an expanded app is a fixed box. */
export const TOP_LAYER = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

/** What the slot says in the app's place. */
const NOTE: Record<Exclude<AppViewState, "open">, string> = {
  opening: "Opening the app…",
  elsewhere: "This app shows in the Zwiim desktop app.",
  remote: "This app shows on the Host's computer.",
  left: "This app tried to load another page, so it was closed.",
  failed: "This app couldn't open.",
};

/**
 * An MCP App a connector showed in the chat, as a tile: its name, folded
 * until opened. Open, the app runs in a sandboxed frame in the card, as tall
 * as it asks within bounds, or expanded over the window (the same frame, so
 * it keeps what it drew); folded again, it folds at once, is asked to finish
 * out of sight, closes, and draws again from what it was shown next time.
 */
export function AppCard({ card, onDraft }: { card: ConnectorUiCard; onDraft: (text: string) => boolean }) {
  const name = card.title ?? card.tool_name;
  const [open, setOpen] = useKeptState(`app/${card.instance_id}`, false);
  const id = useId();
  const finish = useRef<(() => Promise<void>) | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Folded but still finishing: hidden, its frame alive until it answers.
  // Each fold or reopen is a new run, so a stale finish folds nothing.
  const [folding, setFolding] = useState(false);
  const [run, setRun] = useState(0);
  const runs = useRef(0);
  const shown = open && !folding;
  const fold = () => {
    if (folding) return;
    const mine = runs.current;
    setExpanded(false);
    setFolding(true);
    void (finish.current?.() ?? Promise.resolve()).then(() => {
      if (runs.current !== mine) return;
      setFolding(false);
      setOpen(() => false);
    });
  };
  const toggle = () => {
    if (!open) return setOpen(() => true);
    if (!folding) return fold();
    // Opened again while finishing: drop the old frame, open a fresh one.
    runs.current += 1;
    setRun(runs.current);
    setFolding(false);
  };
  return (
    <section
      className="bg-card mt-4 overflow-hidden rounded-card border"
      aria-label={name}
      data-testid="app-card"
      data-instance={card.instance_id}
      data-open={open}
    >
      <div className={cn("flex items-center", shown && "border-b")}>
        <button
          type="button"
          className="text-ui hover:bg-muted flex h-10 min-w-0 flex-1 items-center gap-2 px-3 text-left transition-colors duration-120"
          aria-expanded={shown}
          aria-controls={shown ? id : undefined}
          onClick={toggle}
        >
          <ChevronDown
            className={cn(
              "text-muted-foreground size-3.5 shrink-0 transition-[rotate] duration-200",
              !shown && "-rotate-90",
            )}
            aria-hidden
          />
          <AppWindow className="text-muted-foreground size-4 shrink-0" aria-hidden />
          <span className="truncate font-medium">{name}</span>
        </button>
        {shown && (
          <Button
            size="icon-sm"
            variant="ghost"
            className="mr-1.5"
            aria-label={`Expand ${name}`}
            onClick={() => setExpanded(true)}
          >
            <Maximize2 className="size-3.5" />
          </Button>
        )}
      </div>
      {open && (
        <AppSlot
          key={run}
          id={id}
          hidden={folding}
          name={name}
          instanceId={card.instance_id}
          finish={finish}
          display={{ expanded, setExpanded }}
          onDraft={onDraft}
          onFold={fold}
        />
      )}
    </section>
  );
}

/** The open app: its frame, or why it isn't there. */
function AppSlot(props: {
  id: string;
  hidden: boolean;
  name: string;
  instanceId: string;
  finish: RefObject<(() => Promise<void>) | null>;
  display: AppDisplay;
  onDraft: (text: string) => boolean;
  onFold: () => void;
}) {
  const { id, instanceId, display } = props;
  const { expanded, setExpanded } = display;
  const frame = useRef<HTMLIFrameElement>(null);
  const { box, collapse } = useExpandedBox(expanded, setExpanded);
  const { state, height, link, finish, loaded } = useAppView(instanceId, frame, props.onDraft, props.onFold, display);
  const finishRef = props.finish;
  useEffect(() => {
    finishRef.current = finish;
    return () => {
      finishRef.current = null;
    };
  }, [finishRef, finish]);
  // The frame never moves in the page while expanded, so the app doesn't reload.
  return (
    <div id={id} hidden={props.hidden}>
      {expanded && !TOP_LAYER && <div className="bg-scrim fixed inset-0 z-50" aria-hidden />}
      <div
        ref={box}
        {...expandedBoxProps(expanded, props.name)}
        className={cn(
          "text-muted-foreground text-sm",
          expanded ? EXPANDED_BOX : "relative flex items-center justify-center p-4 text-center",
        )}
        style={expanded ? undefined : { height }}
        data-app-slot={instanceId}
        data-expanded={expanded}
      >
        {expanded && (
          <ExpandedBar icon={AppWindow} name={props.name} collapse={collapse} onCollapse={() => setExpanded(false)} />
        )}
        {state === "open" ? (
          <iframe
            ref={frame}
            title={props.name}
            src={`zwiim-app://${instanceId}/`}
            // Scripts in an opaque origin: no storage, no reach into Zwiim.
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            onLoad={loaded}
            className={expanded ? "min-h-0 w-full flex-1 border-0" : "absolute inset-0 size-full border-0"}
          />
        ) : (
          <p className={cn(expanded && "m-auto p-4")}>{NOTE[state]}</p>
        )}
        {expanded && link && <LinkAskRow link={link} />}
      </div>
      {!expanded && link && <LinkAskRow link={link} />}
    </div>
  );
}

/** An expanded card's box: over the window, under its bar. */
export const EXPANDED_BOX =
  "bg-card text-foreground shadow-pop backdrop:bg-scrim fixed inset-6 z-50 m-0 flex size-auto flex-col overflow-hidden rounded-dialog border p-0";

/**
 * A card's box expanded over the window: in the top layer where there is one
 * (before it paints, as a closed popover isn't drawn), and Esc brings it back.
 */
export function useExpandedBox(expanded: boolean, setExpanded: (expanded: boolean) => void) {
  const box = useRef<HTMLDivElement>(null);
  const collapse = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (expanded && TOP_LAYER) box.current?.showPopover();
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    collapse.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, setExpanded]);
  return { box, collapse };
}

/** The box's attributes while expanded: a dialog named for the card. */
export function expandedBoxProps(expanded: boolean, name: string) {
  return {
    // Manual: only Collapse, Esc or the card close it, not a click elsewhere.
    popover: expanded && TOP_LAYER ? ("manual" as const) : undefined,
    role: expanded ? "dialog" : undefined,
    "aria-label": expanded ? name : undefined,
  };
}

/** An expanded card's bar: its icon and name, and Collapse. */
export function ExpandedBar(props: {
  icon: typeof AppWindow;
  name: string;
  collapse: RefObject<HTMLButtonElement | null>;
  onCollapse: () => void;
}) {
  const Icon = props.icon;
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-1.5 pl-3">
      <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden />
      <span className="text-ui min-w-0 flex-1 truncate font-medium">{props.name}</span>
      <Button ref={props.collapse} size="icon-sm" variant="ghost" aria-label="Collapse" onClick={props.onCollapse}>
        <Minimize2 className="size-3.5" />
      </Button>
    </div>
  );
}

/** The app (or an Agent UI) asks to open a link; the person sees where before it opens. */
export function LinkAskRow({ link, from = "app" }: { link: LinkAsk; from?: "app" | "UI" }) {
  return (
    <div className="flex items-center gap-3 border-t px-3 py-2 text-sm" role="group" aria-label={`Link the ${from} asks to open`}>
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground">This {from} wants to open</p>
        <p className="truncate font-mono text-xs" title={link.url}>
          {link.url}
        </p>
      </div>
      <Button size="sm" variant="ghost" onClick={() => link.decide(false)}>
        Don't open
      </Button>
      <Button size="sm" onClick={() => link.decide(true)}>
        Open link
      </Button>
    </div>
  );
}

/**
 * A row's apps, in the order they were shown. A message an app sends goes
 * to `onDraft`, the composer, for the person to send; false if it can't.
 */
export function AppCards(props: { cards: readonly ConnectorUiCard[]; onDraft: (text: string) => boolean }) {
  return (
    <>
      {props.cards.map((card) => (
        <AppCard key={card.instance_id} card={card} onDraft={props.onDraft} />
      ))}
    </>
  );
}
