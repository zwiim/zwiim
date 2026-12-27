import { useEffect, useRef, type ReactNode } from "react";
import { FileText, X } from "lucide-react";
import { OPEN_FILES } from "@/constants";
import { useShortcut } from "@/lib/shortcuts";
import { docKey, TAB_SHORTCUTS, tabClass, tabClose, type OpenDoc } from "@/panels/center/tabs";

/** The Editor's bar over the code: the open files as tabs. The worktree's sessions are not here; they are over the chat. */
export function EditorTabs({
  docs,
  active,
  unsaved,
  onSelect,
  onClose,
  leading,
  trailing,
  shortcuts,
}: {
  docs: OpenDoc[];
  /** The file showing; null when none is open. */
  active: string | null;
  /** Files with typing not saved. */
  unsaved: ReadonlySet<string>;
  onSelect(key: string): void;
  onClose(key: string): void;
  leading?: ReactNode;
  /** The end of the bar: Back to chat, while the conversation has no bar of its own. */
  trailing?: ReactNode;
  shortcuts: boolean;
}) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  const order = docs.map(docKey);
  const at = active === null ? -1 : order.indexOf(active);
  const cycle = (by: 1 | -1) => {
    if (order.length === 0) return;
    onSelect(order[at === -1 ? (by === 1 ? 0 : order.length - 1) : (at + by + order.length) % order.length]!);
  };
  // A fixed list, so the hooks run in the same order every render.
  for (const [i, id] of TAB_SHORTCUTS.entries()) {
    useShortcut(id, () => {
      const key = order[i === 8 ? order.length - 1 : i];
      if (key) onSelect(key);
    }, shortcuts);
  }
  useShortcut("next-tab", () => cycle(1), shortcuts);
  useShortcut("prev-tab", () => cycle(-1), shortcuts);
  useShortcut("close-tab", () => active && onClose(active), shortcuts && !!active);

  return (
    <div className="@container/switch flex h-11 min-w-0 items-center gap-1 border-b px-2" style={{ gridArea: "bar" }}>
      {leading}
      <nav ref={strip} className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" aria-label={OPEN_FILES}>
        {docs.map((d) => {
          const key = docKey(d);
          const name = d.path.split("/").pop() || d.path;
          const selected = active === key;
          const dirty = unsaved.has(key);
          return (
            <div
              key={key}
              className={tabClass(selected)}
              title={d.path}
              onAuxClick={(e) => e.button === 1 && onClose(key)}
            >
              <button
                className="flex min-w-0 items-center gap-2"
                aria-current={selected ? "page" : undefined}
                onClick={() => onSelect(key)}
              >
                <FileText className="size-3.5 shrink-0" />
                <span className="truncate">{name}</span>
                {dirty && (
                  <span className="bg-foreground size-1.5 shrink-0 rounded-full" title="Unsaved">
                    <span className="sr-only">, Unsaved</span>
                  </span>
                )}
              </button>
              <button className={tabClose(selected)} aria-label={`Close ${name}`} title="Close" onClick={() => onClose(key)}>
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </nav>
      {trailing}
    </div>
  );
}
