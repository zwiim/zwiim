import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, LayoutDashboard } from "lucide-react";
import type { AgentUiCard as Card } from "@zwiim/sdk";
import { SurfaceView, useSurfaceState, type SurfaceAction } from "@/agent-ui/Surface";
import { createSurfaceState } from "@/agent-ui/store";
import type { A2uiComponent, A2uiMessage, SurfaceState } from "@/agent-ui/types";
import { isTauri, openLink } from "@/lib/bridge";
import { useController, useRemoteHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { useKeptState } from "@/panels/activity/kept";
import { AppCard, LinkAskRow } from "@/panels/connector-ui/AppCard";
import type { ChatCard } from "@/panels/connector-ui/cards";
import type { LinkAsk } from "@/panels/connector-ui/useAppView";

const locale = () => (typeof navigator !== "undefined" && navigator.language) || "en-US";

/**
 * A working tool an agent showed in the chat (Agent UI, design §6.4): its
 * title, open by default, and the surface drawn with Zwiim's own parts. It
 * works out its values itself; a button's click goes to the agent.
 */
export function AgentUiCard({ sessionId, card }: { sessionId: string; card: Card }) {
  const [open, setOpen] = useKeptState(`agent-ui/${sessionId}/${card.surface_id}`, true);
  const id = useId();
  const remote = useRemoteHost();
  const here = isTauri() && !remote;
  return (
    <section
      className="bg-card mt-4 overflow-hidden rounded-card border"
      aria-label={card.title}
      data-testid="agent-ui-card"
      data-surface={card.surface_id}
    >
      <button
        type="button"
        className={cn(
          "text-ui hover:bg-muted flex h-10 w-full min-w-0 items-center gap-2 px-3 text-left transition-colors duration-120",
          open && "border-b",
        )}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDown
          className={cn("text-muted-foreground size-3.5 shrink-0 transition-[rotate] duration-200", !open && "-rotate-90")}
          aria-hidden
        />
        <LayoutDashboard className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <span className="truncate font-medium">{card.title}</span>
      </button>
      {open && (
        <div id={id}>
          {here ? (
            <LoadedSurface sessionId={sessionId} surfaceId={card.surface_id} />
          ) : (
            <p className="text-muted-foreground px-3 py-3 text-sm">This UI shows in the Zwiim desktop app.</p>
          )}
        </div>
      )}
    </section>
  );
}

/** The surface as the Host keeps it, read again whenever this copy falls behind. */
function LoadedSurface({ sessionId, surfaceId }: { sessionId: string; surfaceId: string }) {
  const controller = useController();
  const [surface, setSurface] = useState<SurfaceState | null>(null);
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    controller
      .openAgentUi(sessionId, surfaceId)
      .then((opened) => {
        if (!live) return;
        setSurface(
          createSurfaceState(opened.surface_id, opened.components as A2uiComponent[], opened.data_model, opened.version, locale()),
        );
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [controller, sessionId, surfaceId, reads]);
  const reread = useCallback(() => setReads((n) => n + 1), []);
  if (failed) return <p className="text-muted-foreground px-3 py-3 text-sm">This UI couldn't open.</p>;
  if (!surface) return <p className="text-muted-foreground px-3 py-3 text-sm">Opening…</p>;
  return <LiveSurface key={`${surface.version}-${reads}`} sessionId={sessionId} initial={surface} onBehind={reread} />;
}

/**
 * The person's copy of the surface. The agent's next update applies on top
 * of it, so values they set and the agent didn't touch stay; a missed one
 * reads the surface again from the Host.
 */
function LiveSurface({
  sessionId,
  initial,
  onBehind,
}: {
  sessionId: string;
  initial: SurfaceState;
  onBehind: () => void;
}) {
  const controller = useController();
  const { state, setValue, applyUpdate } = useSurfaceState(initial);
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
          <AgentUiCard key={`ui-${c.card.surface_id}`} sessionId={sessionId} card={c.card} />
        ),
      )}
    </>
  );
}
