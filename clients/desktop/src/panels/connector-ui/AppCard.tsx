import { useEffect, useId, useRef } from "react";
import { AppWindow, ChevronDown } from "lucide-react";
import type { ConnectorUiCard } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useKeptState } from "@/panels/activity/kept";
import { useAppView, type AppViewState, type LinkAsk } from "./useAppView";

/** What the slot says under the app, or in its place. */
const NOTE: Record<AppViewState, string> = {
  opening: "Opening the app…",
  // Seen only while the app is out of sight: at the chat's edges, under a menu.
  open: "This app shows while its whole card is in view.",
  remote: "Open Zwiim on the Host's computer to see this app.",
  unsupported: "Apps need macOS 14 or later.",
  elsewhere: "This app shows in the Zwiim desktop app.",
  failed: "This app couldn't open.",
};

/**
 * An MCP App a connector showed in the chat, as a tile: its name, folded
 * until opened, and again once the person scrolls the chat. Open, its own webview is placed over the slot while the
 * whole slot is in view, as tall as the app asks within bounds; folded
 * again, the app closes and draws again from what it was shown next time.
 */
export function AppCard({ card, onDraft }: { card: ConnectorUiCard; onDraft: (text: string) => boolean }) {
  const name = card.title ?? card.tool_name;
  const [open, setOpen] = useKeptState(`app/${card.instance_id}`, false);
  const id = useId();
  return (
    <section
      className="bg-card mt-4 overflow-hidden rounded-card border"
      aria-label={name}
      data-testid="app-card"
      data-instance={card.instance_id}
      data-open={open}
    >
      <button
        type="button"
        className={cn(
          "text-ui hover:bg-muted flex h-10 w-full items-center gap-2 px-3 text-left transition-colors duration-120",
          open && "border-b",
        )}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDown
          className={cn(
            "text-muted-foreground size-3.5 shrink-0 transition-[rotate] duration-200",
            !open && "-rotate-90",
          )}
          aria-hidden
        />
        <AppWindow className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <span className="truncate font-medium">{name}</span>
      </button>
      {open && (
        <AppSlot id={id} instanceId={card.instance_id} onDraft={onDraft} onFold={() => setOpen(() => false)} />
      )}
    </section>
  );
}

/** The open app's place: its webview goes over it. */
function AppSlot(props: { id: string; instanceId: string; onDraft: (text: string) => boolean; onFold: () => void }) {
  const { id, instanceId } = props;
  const slot = useRef<HTMLDivElement>(null);
  const { state, height, link } = useAppView(instanceId, slot, props.onDraft, props.onFold);
  // In view once opened and as it grows: scrolling to it would fold it.
  useEffect(() => slot.current?.scrollIntoView?.({ block: "nearest" }), [height]);
  return (
    <div id={id}>
      <div
        ref={slot}
        className="text-muted-foreground relative flex items-center justify-center p-4 text-center text-sm"
        style={{ height }}
        data-app-slot={instanceId}
      >
        {NOTE[state]}
      </div>
      {link && <LinkAskRow link={link} />}
    </div>
  );
}

/** The app asks to open a link; the person sees where before it opens. */
function LinkAskRow({ link }: { link: LinkAsk }) {
  return (
    <div className="flex items-center gap-3 border-t px-3 py-2 text-sm" role="group" aria-label="Link the app asks to open">
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground">This app wants to open</p>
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
