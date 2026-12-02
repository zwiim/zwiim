// The agent's page, small, in the window's bottom-right corner (spec 7.4.5):
// a phone-shaped card that follows where the agent acts while the person
// works elsewhere. It only watches: no pointer or key reaches the page from
// here. It streams the tab on its own, and only while it shows; the Browser
// tab's view and this one are never on screen together.

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Minus, X } from "lucide-react";
import {
  tabAgentAction,
  tabUiRequests,
  type BrowserAgentAction,
  type BrowserScreenFrame,
  type BrowserStream,
  type BrowserTab,
  type BrowserUiRequest,
  type BrowserViewport,
} from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useController, useHost } from "@/lib/host-context";
import { usePresence } from "@/lib/presence";
import { isPick } from "@/panels/BrowserPageUi";
import { cn } from "@/lib/utils";

/** The card's screen, in CSS pixels (spec 7.4.5: 216×374). */
export const PIP = { width: 216, height: 374 } as const;
/** Zoomed in, this much of the page's width shows across the card. */
export const ZOOM_WIDTH = 432;
/** How long "Done" and the last frame stay once the agent is through. */
export const PIP_DONE_MS = 5000;
/** The exit: a fade toward the corner (`animate-pip-out`). */
const EXIT_MS = 150;
/** Before a stream that ended on its own is opened again. */
const REOPEN_MS = 1000;

export interface PipView {
  scale: number;
  /** Where the page's top-left sits on the card. */
  x: number;
  y: number;
  /** The part of the page in view, as fractions of it, for the page map. */
  map: { left: number; top: number; width: number; height: number };
}

/**
 * What of a `page` (CSS pixels) the card shows. Where the agent acts (`at`),
 * zoomed so ZOOM_WIDTH of the page fills the card's width (all of a narrower
 * page), centred on that point and kept inside the page. With no such point
 * (a page just loaded), the page fits the card's width from its top.
 */
export function pipView(
  page: { width: number; height: number },
  at: { x: number; y: number } | null,
  box: { width: number; height: number } = PIP,
): PipView {
  if (page.width <= 0 || page.height <= 0) return { scale: 1, x: 0, y: 0, map: { left: 0, top: 0, width: 1, height: 1 } };
  const scale = box.width / (at ? Math.min(page.width, ZOOM_WIDTH) : page.width);
  const seen = { width: Math.min(page.width, box.width / scale), height: Math.min(page.height, box.height / scale) };
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  const left = at ? clamp(at.x - seen.width / 2, page.width - seen.width) : 0;
  const top = at ? clamp(at.y - seen.height / 2, page.height - seen.height) : 0;
  return {
    scale,
    x: 0 - left * scale,
    y: 0 - top * scale,
    map: { left: left / page.width, top: top / page.height, width: seen.width / page.width, height: seen.height / page.height },
  };
}

/** What a page waits on, in a few words for "Needs you: …"; null for what it draws itself. */
export function needsYou(r: BrowserUiRequest | undefined): string | null {
  if (!r || isPick(r)) return null;
  switch (r.kind) {
    case "auth":
      return `sign in to ${r.origin.replace(/^https?:\/\//, "")}`;
    case "site":
      return `allow ${r.site.replace(/:(80|443)$/, "")}`;
    case "dialog":
      return `answer ${hostOf(r.url)}`;
    case "file_chooser":
      return "choose a file";
    default:
      return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** The picture-in-picture's state, as the panel keeps it. */
export interface PipState {
  /** The chat whose agent opened it: another chat on screen never shows it. */
  workspaceId: string;
  sessionId: string;
  tabId: string;
  /** Shrunk to a pill. */
  small: boolean;
  /** The agent is through: the last frame stays with "Done" until it goes. */
  done: boolean;
}

/**
 * The corner, while a picture-in-picture shows (`pip`), and for its exit
 * after: it opens at once and fades toward the corner.
 */
export function BrowserPipLayer({
  pip,
  note = null,
  viewport,
  onOpen,
  onShrink,
  onGrow,
  onHide,
}: {
  pip: PipState | null;
  /** A word for a moment where the card was, after × hid it. */
  note?: string | null;
  /** The size the tab is shown at, so the page never reflows for the card. */
  viewport(): BrowserViewport;
  onOpen(tabId: string): void;
  onShrink(): void;
  onGrow(): void;
  onHide(tabId: string): void;
}) {
  const kept = useRef(pip);
  if (pip) kept.current = pip;
  const { mounted, state } = usePresence(!!pip, EXIT_MS);
  const shown = pip ?? kept.current;
  if (!mounted || !shown)
    return note ? (
      <p
        role="status"
        className="bg-foreground/85 text-background fixed right-4 bottom-4 z-20 flex h-7.5 items-center rounded-full px-3 text-xs"
      >
        {note}
      </p>
    ) : null;
  return (
    <div
      data-state={state}
      // Leaving, it is only a picture: out of reach and unread.
      aria-hidden={state === "closed" || undefined}
      inert={state === "closed"}
      className="data-[state=closed]:animate-pip-out fixed right-4 bottom-4 z-20 origin-bottom-right data-[state=closed]:pointer-events-none"
    >
      <BrowserPip
        pip={shown}
        // Leaving, it keeps its last frame and streams nothing.
        leaving={state === "closed"}
        viewport={viewport}
        onOpen={onOpen}
        onShrink={onShrink}
        onGrow={onGrow}
        onHide={onHide}
      />
    </div>
  );
}

function BrowserPip({
  pip,
  leaving,
  viewport,
  onOpen,
  onShrink,
  onGrow,
  onHide,
}: {
  pip: PipState;
  leaving: boolean;
  viewport(): BrowserViewport;
  onOpen(tabId: string): void;
  onShrink(): void;
  onGrow(): void;
  onHide(tabId: string): void;
}) {
  const tabNow = useHost((s) => s.browser.tabs.find((t) => t.tab_id === pip.tabId));
  // A closed tab keeps its last state for "Done".
  const lastTab = useRef<BrowserTab | undefined>(tabNow);
  if (tabNow) lastTab.current = tabNow;
  const tab = tabNow ?? lastTab.current;
  const { workspaceId, sessionId } = pip;
  const agentId = useHost((s) => s.sessionsByWorkspace[workspaceId]?.find((x) => x.session_id === sessionId)?.agent ?? null);
  const agentName = useHost((s) => (agentId ? (s.agents?.find((a) => a.agent === agentId)?.name ?? agentId) : null));
  const agent = agentId && agentName ? { id: agentId, name: agentName } : null;
  const needs = useHost((s) => needsYou(tabUiRequests(s.browser, pip.tabId).find((r) => !isPick(r))));
  const action = useHost((s) => tabAgentAction(s.browser, pip.tabId));
  // Where the agent acts on this page: a page newly loaded shows its top until it acts again.
  const [since, setSince] = useState(action?.seq ?? 0);
  const seen = useRef({ url: tab?.url, seq: action?.seq ?? 0 });
  seen.current.seq = action?.seq ?? 0;
  useEffect(() => {
    if (tab?.url === seen.current.url) return;
    seen.current.url = tab?.url;
    setSince(seen.current.seq);
  }, [tab?.url]);
  const at = action && action.seq > since ? action.action : null;

  const name = agent?.name ?? "The agent";
  const host = tab ? hostOf(tab.url) : "";
  const label = `${name}'s browser`;

  if (pip.small && !needs) {
    return (
      <button
        className="bg-popover ring-border shadow-pop text-muted-foreground flex h-8 items-center gap-2 rounded-full pr-3 pl-1.5 text-xs ring-1"
        aria-label={`Show ${label}`}
        onClick={onGrow}
      >
        {agent && <AgentIcon agent={agent.id} name={agent.name} size={18} />}
        <span>
          <b className="text-foreground font-medium">{name}</b> is browsing {host}
        </span>
      </button>
    );
  }

  return (
    <section
      className={cn(
        "group bg-popover shadow-pop rounded-pip w-54 overflow-hidden",
        needs ? "ring-brand ring-2" : "ring-border ring-1",
      )}
      aria-label={label}
    >
      <div className="bg-background relative h-93.5 overflow-hidden">
        {/* Another tab starts blank: no ring or map over the last tab's frame. */}
        <PipScreen key={pip.tabId} tabId={pip.tabId} live={!pip.done && !leaving} viewport={viewport} at={at} />
        <span className="bg-foreground/70 text-background text-2xs absolute top-2 left-2 flex h-5.5 items-center gap-1 rounded-full pr-2 pl-0.5">
          {agent && <AgentIcon agent={agent.id} name={agent.name} size={18} />}
          {name}
        </span>
        <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity duration-120 group-focus-within:opacity-100 group-hover:opacity-100">
          <PipButton label="Open in Browser" onClick={() => onOpen(pip.tabId)}>
            <ArrowUpRight />
          </PipButton>
          <PipButton label="Shrink" onClick={onShrink}>
            <Minus />
          </PipButton>
          <PipButton label="Hide for this tab (the agent keeps going)" onClick={() => onHide(pip.tabId)}>
            <X />
          </PipButton>
        </div>
        {pip.done && (
          <span className="bg-foreground/70 text-background text-2xs absolute bottom-2 left-1/2 flex h-5.5 -translate-x-1/2 items-center rounded-full px-2" role="status">
            Done
          </span>
        )}
      </div>
      {needs && (
        <div className="bg-brand-soft flex items-center gap-2 border-t p-2 text-xs" role="status">
          <span className="min-w-0 flex-1">
            <b className="font-medium">Needs you:</b> {needs}
          </span>
          <Button size="xs" variant="default" onClick={() => onOpen(pip.tabId)}>
            Open
          </Button>
        </div>
      )}
    </section>
  );
}

function PipButton({ label, onClick, children }: { label: string; onClick(): void; children: React.ReactNode }) {
  return (
    <Tooltip content={label}>
      <button
        className="bg-foreground/70 text-background rounded-control flex size-7 items-center justify-center [&_svg]:size-3.5"
        aria-label={label}
        onClick={onClick}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/**
 * The tab's stream, drawn at the page's own size and moved under the card so
 * the part where the agent acts shows; it glides there in 300ms (none under
 * reduced motion). Not `live`, it keeps its last frame and streams nothing.
 */
function PipScreen({
  tabId,
  live,
  viewport,
  at,
}: {
  tabId: string;
  live: boolean;
  viewport(): BrowserViewport;
  at: BrowserAgentAction | null;
}) {
  const controller = useController();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState({ width: 0, height: 0 });
  const [attempt, setAttempt] = useState(0);
  const sizeOf = useRef(viewport);
  sizeOf.current = viewport;

  useEffect(() => {
    if (!live) return;
    let gone = false;
    let streamId: string | null = null;
    let stream: BrowserStream | null = null;
    let reopen: ReturnType<typeof setTimeout> | null = null;
    let latest: BrowserScreenFrame | null = null;
    let decoding = false;

    // Newest frame wins, as in the panel's view.
    const show = async (frame: BrowserScreenFrame) => {
      latest = frame;
      if (decoding) return;
      decoding = true;
      while (latest && !gone) {
        const next: BrowserScreenFrame = latest;
        latest = null;
        try {
          const bitmap = await createImageBitmap(new Blob([next.jpeg as BlobPart], { type: "image/jpeg" }));
          const c = canvas.current;
          if (!gone && c) {
            if (c.width !== bitmap.width || c.height !== bitmap.height) {
              c.width = bitmap.width;
              c.height = bitmap.height;
            }
            c.getContext("2d")?.drawImage(bitmap, 0, 0);
            setPage((p) =>
              p.width === next.css_width && p.height === next.css_height ? p : { width: next.css_width, height: next.css_height },
            );
          }
          bitmap.close();
        } catch {
          // A frame that does not decode is skipped.
        }
      }
      decoding = false;
    };

    void (async () => {
      try {
        // The size the panel shows the tab at: the page keeps its layout.
        const id = await controller.openBrowserView(tabId, sizeOf.current());
        if (gone) {
          void controller.closeBrowserView(id).catch(() => {});
          return;
        }
        streamId = id;
        const opened = await controller.openBrowserStream(id, {
          onFrame: (frame) => void show(frame),
          onClose: () => {
            stream = null;
            if (!gone) reopen = setTimeout(() => setAttempt((a) => a + 1), REOPEN_MS);
          },
        });
        if (gone) opened.close();
        else stream = opened;
      } catch {
        // Nothing to show; the card keeps what it has.
      }
    })();

    return () => {
      gone = true;
      if (reopen) clearTimeout(reopen);
      stream?.close();
      if (streamId) void controller.closeBrowserView(streamId).catch(() => {});
    };
  }, [controller, tabId, live, attempt]);

  const view = pipView(page, at);
  // Only over a frame of this tab: before its first, there is nothing to point at.
  const ring = at && page.width > 0 && { x: at.x * view.scale + view.x, y: at.y * view.scale + view.y };
  const glide = "motion-safe:duration-300 motion-safe:ease-drawer";
  return (
    <>
      <div
        className={cn("absolute top-0 left-0 origin-top-left motion-safe:transition-transform", glide)}
        style={{ width: page.width, height: page.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
      >
        <canvas ref={canvas} className="size-full" aria-hidden data-testid="pip-screen" />
      </div>
      {ring && (
        <span
          className={cn(
            "bg-brand/30 ring-brand/75 absolute size-4.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 motion-safe:transition-[left,top]",
            glide,
          )}
          style={{ left: ring.x, top: ring.y }}
          data-testid="pip-ring"
          aria-hidden
        />
      )}
      {page.width > 0 && (
        <span className="bg-foreground/10 ring-foreground/20 rounded-chip absolute right-2 bottom-2 h-5 w-7 ring-1" aria-hidden data-testid="pip-map">
          <span
            className="bg-brand/15 ring-brand absolute rounded-chip ring-1"
            style={{
              left: `${view.map.left * 100}%`,
              top: `${view.map.top * 100}%`,
              width: `${view.map.width * 100}%`,
              height: `${view.map.height * 100}%`,
            }}
          />
        </span>
      )}
    </>
  );
}
