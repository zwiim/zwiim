import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Globe, X } from "lucide-react";
import { fileIcon } from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { basename } from "@/lib/diff";
import { hint, shortcut, useShortcut } from "@/lib/shortcuts";
import { BROWSER_TAB, docKey, TAB_SHORTCUTS, tabClass, tabClose, type OpenDoc } from "@/panels/center/tabs";

interface Steps {
  canBack: boolean;
  canForward: boolean;
  back(): void;
  forward(): void;
}

/** The Editor's bar over the code: back and forward, then the open files (and the browser) as tabs. The worktree's sessions are over the chat. */
export function EditorTabs({
  docs,
  active,
  browser,
  unsaved,
  history,
  onSelect,
  onClose,
  trailing,
  shortcuts,
}: {
  docs: OpenDoc[];
  /** The tab showing (a file's key, or `BROWSER_TAB`); null when none is open. */
  active: string | null;
  /** The browser is open as a tab, after the files. */
  browser: boolean;
  /** Files with typing not saved. */
  unsaved: ReadonlySet<string>;
  history: Steps;
  onSelect(key: string): void;
  onClose(key: string): void;
  /** The end of the bar: Back to chat, while the conversation has no bar of its own. */
  trailing?: ReactNode;
  shortcuts: boolean;
}) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  const order = [...docs.map(docKey), ...(browser ? [BROWSER_TAB] : [])];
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
  useShortcut("close-tab", () => active && close(active), shortcuts && !!active);
  useShortcut("go-back", history.back, shortcuts && history.canBack);
  useShortcut("go-forward", history.forward, shortcuts && history.canForward);

  // A tab closed from itself, or while what it showed had focus, gives it to the tab that shows now; typing elsewhere goes on.
  const closed = useRef(false);
  function close(key: string) {
    closed.current = true;
    onClose(key);
  }
  const count = order.length;
  useLayoutEffect(() => {
    if (!closed.current) return;
    closed.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && !strip.current?.contains(at)) return;
    strip.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [count]);

  const tab = (key: string, name: string, icon: ReactNode, title: string) => {
    const selected = active === key;
    return (
      <div key={key} className={tabClass(selected)} title={title} onAuxClick={(e) => e.button === 1 && close(key)}>
        <button
          className="flex min-w-0 items-center gap-2"
          aria-current={selected ? "page" : undefined}
          aria-keyshortcuts="Delete"
          onClick={() => onSelect(key)}
          onKeyDown={(e) => {
            if (e.key !== "Delete" && e.key !== "Backspace") return;
            e.preventDefault();
            close(key);
          }}
        >
          {icon}
          <span className="truncate">{name}</span>
          {unsaved.has(key) && (
            <span className="bg-foreground size-1.5 shrink-0 rounded-full" title="Unsaved">
              <span className="sr-only">, Unsaved</span>
            </span>
          )}
        </button>
        <button className={tabClose(selected)} aria-label={`Close ${name}`} title="Close" onClick={() => close(key)}>
          <X className="size-3" />
        </button>
      </div>
    );
  };

  return (
    <div
      className="@container/switch flex h-11 min-w-0 items-center gap-1 border-b px-2"
      style={{ gridArea: "bar" }}
      data-editor-area="tabs"
    >
      <Step keys="go-back" icon={<ChevronLeft />} can={history.canBack} onStep={history.back} />
      <Step keys="go-forward" icon={<ChevronRight />} can={history.canForward} onStep={history.forward} />
      <nav ref={strip} className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" aria-label="Open files">
        {docs.map((d) => {
          const { icon: Icon } = fileIcon(basename(d.path));
          return tab(docKey(d), basename(d.path), <Icon className="size-4 shrink-0" />, d.path);
        })}
        {browser && tab(BROWSER_TAB, "Browser", <Globe className="size-3.5 shrink-0" />, "Browser")}
      </nav>
      {trailing}
    </div>
  );
}

/** Back or forward: it keeps its place and its focus with nowhere to go, and says so. */
function Step({ keys, icon, can, onStep }: { keys: "go-back" | "go-forward"; icon: ReactNode; can: boolean; onStep(): void }) {
  const { label } = shortcut(keys);
  return (
    <Tooltip content={`${label} (${hint(keys)})`}>
      <Button
        className={can ? "text-muted-foreground" : "text-muted-foreground cursor-default opacity-40"}
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        aria-disabled={!can}
        onClick={() => can && onStep()}
      >
        {icon}
      </Button>
    </Tooltip>
  );
}
