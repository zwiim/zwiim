import { useRef } from "react";
import { AppWindow } from "lucide-react";
import type { ConnectorUiCard } from "@zwiim/sdk";
import { useAppView, type AppViewState } from "./useAppView";

/** The room an app gets until it says how tall it is. */
const SLOT_HEIGHT = 360;

/** What the slot says under the app, or in its place. */
const NOTE: Record<AppViewState, string> = {
  opening: "Opening the app…",
  // Seen only while the app is out of sight: at the chat's edges, under a menu.
  open: "Scroll to see this app.",
  remote: "Open Zwiim on the Host's computer to see this app.",
  unsupported: "Apps need macOS 14 or later.",
  elsewhere: "This app shows in the Zwiim desktop app.",
  failed: "This app couldn't open.",
};

/**
 * An MCP App a connector showed in the chat: its name, and the slot its own
 * webview is placed over while the whole slot is in view.
 */
export function AppCard({ card }: { card: ConnectorUiCard }) {
  const name = card.title ?? card.tool_name;
  const slot = useRef<HTMLDivElement>(null);
  const state = useAppView(card.instance_id, slot);
  return (
    <section
      className="bg-card mt-4 overflow-hidden rounded-card border"
      aria-label={name}
      data-testid="app-card"
      data-instance={card.instance_id}
    >
      <div className="flex h-10 items-center gap-2 border-b px-3 text-sm">
        <AppWindow className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <span className="truncate font-medium">{name}</span>
      </div>
      <div
        ref={slot}
        className="text-muted-foreground relative flex items-center justify-center p-4 text-center text-sm"
        style={{ height: SLOT_HEIGHT }}
        data-app-slot={card.instance_id}
      >
        {NOTE[state]}
      </div>
    </section>
  );
}

/** A row's apps, in the order they were shown. */
export function AppCards({ cards }: { cards: readonly ConnectorUiCard[] }) {
  return (
    <>
      {cards.map((card) => (
        <AppCard key={card.instance_id} card={card} />
      ))}
    </>
  );
}
