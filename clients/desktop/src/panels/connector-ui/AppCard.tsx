import { useEffect, useId, useRef, type RefObject } from "react";
import { AppWindow, ChevronDown } from "lucide-react";
import type { ConnectorUiCard } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useKeptState } from "@/panels/activity/kept";
import { useAppView, type AppViewState, type LinkAsk } from "./useAppView";

/** What the slot says in the app's place. */
const NOTE: Record<Exclude<AppViewState, "open">, string> = {
  opening: "Opening the app…",
  elsewhere: "This app shows in the Zwiim desktop app.",
  failed: "This app couldn't open.",
};

/**
 * An MCP App a connector showed in the chat, as a tile: its name, folded
 * until opened. Open, the app runs in a sandboxed frame in the card, as tall
 * as it asks within bounds; folded again, it is asked to finish, closes, and
 * draws again from what it was shown next time.
 */
export function AppCard({ card, onDraft }: { card: ConnectorUiCard; onDraft: (text: string) => boolean }) {
  const name = card.title ?? card.tool_name;
  const [open, setOpen] = useKeptState(`app/${card.instance_id}`, false);
  const id = useId();
  const finish = useRef<(() => Promise<void>) | null>(null);
  const toggle = () => {
    if (!open) return setOpen(() => true);
    void (finish.current?.() ?? Promise.resolve()).then(() => setOpen(() => false));
  };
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
        onClick={toggle}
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
        <AppSlot
          id={id}
          name={name}
          instanceId={card.instance_id}
          finish={finish}
          onDraft={onDraft}
          onFold={() => setOpen(() => false)}
        />
      )}
    </section>
  );
}

/** The open app: its frame, or why it isn't there. */
function AppSlot(props: {
  id: string;
  name: string;
  instanceId: string;
  finish: RefObject<(() => Promise<void>) | null>;
  onDraft: (text: string) => boolean;
  onFold: () => void;
}) {
  const { id, instanceId } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const { state, height, link, finish } = useAppView(instanceId, frame, props.onDraft, props.onFold);
  const finishRef = props.finish;
  useEffect(() => {
    finishRef.current = finish;
    return () => {
      finishRef.current = null;
    };
  }, [finishRef, finish]);
  return (
    <div id={id}>
      <div
        className="text-muted-foreground relative flex items-center justify-center p-4 text-center text-sm"
        style={{ height }}
        data-app-slot={instanceId}
      >
        {state === "open" ? (
          <iframe
            ref={frame}
            title={props.name}
            src={`zwiim-app://${instanceId}/`}
            // Scripts in an opaque origin: no storage, no reach into Zwiim.
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            className="absolute inset-0 size-full border-0"
          />
        ) : (
          NOTE[state]
        )}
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
