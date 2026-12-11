import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, LayoutDashboard, Maximize2 } from "lucide-react";
import type { AgentUiCard as Card } from "@zwiim/sdk";
import { SurfaceView, useSurfaceState, type SurfaceAction } from "@/agent-ui/Surface";
import { MAX_KEPT_SURFACES, createSurfaceState } from "@zwiim/agent-ui";
import type { A2uiComponent, A2uiMessage, SurfaceState } from "@zwiim/agent-ui";
import { isTauri, openLink } from "@/lib/bridge";
import { useController, useRemoteHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { useKeptState } from "@/panels/activity/kept";
import { Button } from "@/components/ui/button";
import {
  AppCard,
  EXPANDED_BOX,
  ExpandedBar,
  expandedBoxProps,
  LinkAskRow,
  TOP_LAYER,
  useExpandedBox,
} from "@/panels/connector-ui/AppCard";
import type { ChatCard } from "@/panels/connector-ui/cards";
import type { LinkAsk } from "@/panels/connector-ui/useAppView";

const locale = () => (typeof navigator !== "undefined" && navigator.language) || "en-US";

/**
 * The person's copy of each surface while Zwiim runs, by session, surface
 * and when it was shown, so it outlives the card: scrolled out of the
 * list, folded, or moved from the live turn into the history. A reload of
 * the app starts again from the agent's values.
 */
const kept = new Map<string, SurfaceState>();

function keep(key: string, state: SurfaceState) {
  kept.delete(key);
  kept.set(key, state);
  if (kept.size > MAX_KEPT_SURFACES) kept.delete(kept.keys().next().value!);
}

/**
 * A working tool an agent showed in the chat (Agent UI, design §6.4): its
 * title, open by default, and the surface drawn with Zwiim's own parts. It
 * works out its values itself; a button's click goes to the agent. Expanded
 * over the window, the same surface stays mounted, so the person's values stay.
 */
export function AgentUiCard({ sessionId, card }: { sessionId: string; card: Card }) {
  const [open, setOpen] = useKeptState(`agent-ui/${sessionId}/${card.surface_id}`, true);
  const id = useId();
  const remote = useRemoteHost();
  const here = isTauri() && !remote;
  const [expanded, setExpanded] = useState(false);
  const { box, collapse } = useExpandedBox(expanded, setExpanded);
  return (
    <section
      className="bg-card mt-4 overflow-hidden rounded-card border"
      aria-label={card.title}
      data-testid="agent-ui-card"
      data-surface={card.surface_id}
    >
      <div className={cn("flex items-center", open && "border-b")}>
        <button
          type="button"
          className="text-ui hover:bg-muted flex h-10 min-w-0 flex-1 items-center gap-2 px-3 text-left transition-colors duration-120"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            setExpanded(false);
            setOpen((o) => !o);
          }}
        >
          <ChevronDown
            className={cn("text-muted-foreground size-3.5 shrink-0 transition-[rotate] duration-200", !open && "-rotate-90")}
            aria-hidden
          />
          <LayoutDashboard className="text-muted-foreground size-4 shrink-0" aria-hidden />
          <span className="truncate font-medium">{card.title}</span>
        </button>
        {open && here && (
          <Button
            size="icon-sm"
            variant="ghost"
            className="mr-1.5"
            aria-label={`Expand ${card.title}`}
            onClick={() => setExpanded(true)}
          >
            <Maximize2 className="size-3.5" />
          </Button>
        )}
      </div>
      {open && (
        <div id={id}>
          {here ? (
            <>
              {expanded && !TOP_LAYER && <div className="bg-scrim fixed inset-0 z-50" aria-hidden />}
              <div
                ref={box}
                {...expandedBoxProps(expanded, card.title)}
                className={cn(expanded && EXPANDED_BOX)}
                data-surface-box
                data-expanded={expanded}
              >
                {expanded && (
                  <ExpandedBar
                    icon={LayoutDashboard}
                    name={card.title}
                    collapse={collapse}
                    onCollapse={() => setExpanded(false)}
                  />
                )}
                <div className={cn(expanded && "min-h-0 flex-1 overflow-auto")}>
                  <LoadedSurface
                    sessionId={sessionId}
                    surfaceId={card.surface_id}
                    keptAs={`${sessionId}/${card.surface_id}/${card.shown_at}`}
                  />
                </div>
              </div>
            </>
          ) : (
            <p className="text-muted-foreground px-3 py-3 text-sm">This UI shows in the Zwiim desktop app.</p>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The surface: the person's kept copy at once when there is one, else the
 * Host's. The Host's is read each time, and replaces the copy only when the
 * agent changed it since (a newer version).
 */
function LoadedSurface({ sessionId, surfaceId, keptAs }: { sessionId: string; surfaceId: string; keptAs: string }) {
  const controller = useController();
  const [surface, setSurface] = useState<SurfaceState | null>(() => kept.get(keptAs) ?? null);
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    controller
      .openAgentUi(sessionId, surfaceId)
      .then((opened) => {
        if (!live) return;
        const copy = kept.get(keptAs);
        if (copy && opened.version <= copy.version) return;
        const fresh = createSurfaceState(
          opened.surface_id,
          opened.components as A2uiComponent[],
          opened.data_model,
          opened.version,
          locale(),
        );
        keep(keptAs, fresh);
        setSurface(fresh);
        setFailed(false);
      })
      .catch(() => live && !kept.has(keptAs) && setFailed(true));
    return () => {
      live = false;
    };
  }, [controller, sessionId, surfaceId, keptAs, reads]);
  const reread = useCallback(() => setReads((n) => n + 1), []);
  if (failed) return <p className="text-muted-foreground px-3 py-3 text-sm">This UI couldn't open.</p>;
  if (!surface) return <p className="text-muted-foreground px-3 py-3 text-sm">Opening…</p>;
  return (
    <LiveSurface key={surface.version} sessionId={sessionId} keptAs={keptAs} initial={surface} onBehind={reread} />
  );
}

/**
 * The person's copy of the surface. The agent's next update applies on top
 * of it, so values they set and the agent didn't touch stay; a missed one
 * reads the surface again from the Host.
 */
function LiveSurface({
  sessionId,
  keptAs,
  initial,
  onBehind,
}: {
  sessionId: string;
  keptAs: string;
  initial: SurfaceState;
  onBehind: () => void;
}) {
  const controller = useController();
  const { state, setValue, applyUpdate } = useSurfaceState(initial);
  useEffect(() => keep(keptAs, state), [keptAs, state]);
  const version = useRef(state.version);
  version.current = state.version;
  const [link, setLink] = useState<LinkAsk | null>(null);
  useEffect(
    () =>
      controller.onAgentUi((event) => {
        if (event.session_id !== sessionId || event.surface_id !== initial.surfaceId) return;
        if (event.change !== "updated" || event.version <= version.current) return;
        if (event.version === version.current + 1 && event.messages) {
          version.current = event.version;
          applyUpdate(event.messages as unknown as A2uiMessage[], event.version);
        } else onBehind();
      }),
    [controller, sessionId, initial.surfaceId, applyUpdate, onBehind],
  );
  const onAction = useCallback(
    (action: SurfaceAction) => void controller.sendAgentUiAction(sessionId, initial.surfaceId, action).catch(() => {}),
    [controller, sessionId, initial.surfaceId],
  );
  const onOpenUrl = useCallback((url: string) => {
    setLink({
      url,
      decide: (open) => {
        if (open) void openLink(url).catch(() => {});
        setLink(null);
      },
    });
  }, []);
  return (
    <>
      <div className="p-4">
        <SurfaceView state={state} setValue={setValue} onAction={onAction} onOpenUrl={onOpenUrl} />
      </div>
      {link && <LinkAskRow link={link} from="UI" />}
    </>
  );
}

/**
 * A row's cards, MCP Apps and Agent UI, in the order they were shown. A
 * message an app sends goes to `onDraft`, the composer.
 */
export function ChatCards({
  sessionId,
  cards,
  onDraft,
}: {
  sessionId: string;
  cards: readonly ChatCard[];
  onDraft: (text: string) => boolean;
}) {
  return (
    <>
      {cards.map((c) =>
        c.kind === "app" ? (
          <AppCard key={`app-${c.card.instance_id}`} card={c.card} onDraft={onDraft} />
        ) : (
          // A surface deleted and made again is a new card.
          <AgentUiCard key={`ui-${c.card.surface_id}-${c.card.shown_at}`} sessionId={sessionId} card={c.card} />
        ),
      )}
    </>
  );
}
