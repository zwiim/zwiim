import { AppWindow } from "lucide-react";
import type { ConnectorUiCard } from "@zwiim/sdk";

/** The room an app gets until it says how tall it is. */
const SLOT_HEIGHT = 360;

/**
 * An MCP App a connector showed in the chat: its name, and the slot its
 * own webview is placed over on the desktop.
 */
export function AppCard({ card }: { card: ConnectorUiCard }) {
  const name = card.title ?? card.tool_name;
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
      <div className="relative" style={{ height: SLOT_HEIGHT }} data-app-slot={card.instance_id} />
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
