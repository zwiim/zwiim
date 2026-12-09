import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { hasCapability, matchAgents, mentionQuery, type AgentSummary, type MentionPart } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { useController, useHost } from "@/lib/host-context";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";

/**
 * The Host's ready agents a message can hand work to, or null while the Host
 * cannot delegate (no capability `settings.delegation`) or has delegation off.
 * `refresh` reads the switch again, as the person may have flipped it in
 * Settings since.
 */
export function useDelegationAgents(): { agents: readonly AgentSummary[] | null; refresh(): void } {
  const controller = useController();
  const capable = useHost((s) => hasCapability(s.connection.compat, "settings.delegation"));
  const all = useHost((s) => s.agents);
  const [enabled, setEnabled] = useState(false);

  const refresh = useCallback(() => {
    if (!capable) return setEnabled(false);
    controller.client.request("settings.get", {}).then(
      (s) => setEnabled(s.values["delegation.enabled"] === true),
      () => {},
    );
  }, [capable, controller]);

  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (capable && all === null) controller.refreshAgents().catch(() => {});
  }, [capable, all, controller]);

  const ready = enabled && all ? all.filter((a) => a.available) : null;
  return { agents: ready && ready.length > 0 ? ready : null, refresh };
}

/**
 * Agents as a menu over a message box, for a word starting with `@`. Picking
 * one writes `@Name `; the message links it for the Host when sent.
 */
export function useMentionMenu({
  text,
  setText,
  area,
  agents,
  below = false,
}: {
  text: string;
  setText(text: string): void;
  area: React.RefObject<HTMLTextAreaElement | null>;
  agents: readonly AgentSummary[] | null;
  /** Open under the box instead of over it. */
  below?: boolean;
}) {
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** The `@query` start the user dismissed with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);

  const found = agents ? mentionQuery(text, caret) : null;
  const matches = found && agents ? matchAgents(agents, found.query) : [];
  const open = found !== null && found.start !== dismissed && matches.length > 0;
  const query = found?.query;

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function pick(agent: AgentSummary) {
    if (!found) return;
    const insert = `@${agent.name} `;
    const next = text.slice(0, found.start) + insert + text.slice(caret);
    const at = found.start + insert.length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  }

  /** Handles the key when the menu is open; true if it did. */
  function onKeyDown(e: React.KeyboardEvent): boolean {
    if (!open || e.nativeEvent.isComposing) return false;
    const count = matches.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + count) % count);
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      pick(matches[Math.min(active, count - 1)]!);
    } else if (e.key === "Escape") {
      setDismissed(found!.start);
    } else {
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  /** Keep the caret known: the menu follows what is typed just before it. */
  const track = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    setCaret(e.currentTarget.selectionStart);
    if (dismissed !== null && mentionQuery(e.currentTarget.value, e.currentTarget.selectionStart)?.start !== dismissed) {
      setDismissed(null);
    }
  };

  // The menu stays mounted for its exit, showing the rows it last had.
  const presence = usePresence(open);
  const shown = useRef<ReactNode>(null);
  const rows = open
    ? matches.map((a, i) => (
        <li
          key={a.agent}
          role="option"
          aria-selected={i === active}
          data-index={i}
          className={cn(
            "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-sm",
            i === active && "bg-muted",
          )}
          onMouseEnter={() => setActive(i)}
          onMouseDown={(e) => {
            e.preventDefault();
            pick(a);
          }}
        >
          <AgentIcon agent={a.agent} name={a.name} />
          <span className="text-ui shrink-0">{a.name}</span>
          <span className="text-muted-foreground min-w-0 truncate text-xs">Runs in its own chat</span>
        </li>
      ))
    : shown.current;
  if (open) shown.current = rows;

  const menu = presence.mounted && (
    <ul
      ref={list}
      role="listbox"
      aria-label="Agents"
      data-state={presence.state}
      aria-hidden={!open || undefined}
      inert={!open}
      className={cn(
        "bg-popover text-popover-foreground presence-menu shadow-pop absolute left-0 z-30 max-h-64 w-full overflow-y-auto rounded-xl border p-1",
        below ? "top-full mt-1" : "bottom-full mb-2",
      )}
      // The exit scales toward the composer (DESIGN.md "Motion"): the keyframes read `--origin`.
      style={{ "--origin": below ? "top center" : "bottom center" } as CSSProperties}
    >
      {rows}
    </ul>
  );

  return { menu, onKeyDown, track, open };
}

/**
 * A message box's text drawn under the box, its typed agent mentions in brand
 * blue (DESIGN.md "Color meaning"); the box's own text is clear while there are
 * any. `className` matches the box's type and padding so the two line up.
 */
export function TypedMentions({
  parts,
  className,
  layer,
}: {
  parts: readonly MentionPart[];
  className: string;
  layer: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={layer}
      aria-hidden="true"
      className={cn("pointer-events-none absolute inset-0 overflow-hidden break-words whitespace-pre-wrap", className)}
    >
      {parts.map((p, i) =>
        "mention" in p ? (
          <span key={i} className="text-brand" data-typed-agent={p.mention.agent}>
            {p.mention.label}
          </span>
        ) : (
          p.text
        ),
      )}
    </div>
  );
}
