import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, GitBranch, Globe, X } from "lucide-react";
import { fileIcon } from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { basename } from "@/lib/diff";
import { hint, shortcut, useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { BROWSER_TAB, docKey, GIT_TAB, PAGE_NAMES, TAB_SHORTCUTS, type OpenDoc, type PageTab } from "@/panels/center/tabs";

/** A file's tab: flat, the one shown opening onto the code under it. */
const fileTab = (selected: boolean) =>
  cn(
    "group text-ui relative flex h-full max-w-56 shrink-0 items-center gap-1 border-r pr-1.5 pl-3 transition-colors",
    selected
      ? "bg-background text-foreground before:bg-brand before:absolute before:inset-x-0 before:top-0 before:h-0.5"
      : "text-muted-foreground hover:text-foreground",
  );

/** Its place is kept while it does not show, so a name never moves under the pointer. */
const closeTab = (selected: boolean) =>
  cn(
    "hover:bg-muted grid size-5 shrink-0 place-items-center rounded-chip transition-[opacity,background-color]",
    !selected && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
  );

/** The tabs that are not files. */
const PAGE_ICONS: Record<PageTab, ReactNode> = {
  [BROWSER_TAB]: <Globe className="size-3.5 shrink-0" />,
  [GIT_TAB]: <GitBranch className="size-3.5 shrink-0" />,
};

interface Steps {
  canBack: boolean;
  canForward: boolean;
  back(): void;
  forward(): void;
}

/** The Editor's bar over the code: back and forward, then the open files (and the browser and Git) as tabs. The worktree's sessions are over the chat. */
export function EditorTabs({
  docs,
  active,
  pages,
  unsaved,
  history,
  onSelect,
  onClose,
  trailing,
  shortcuts,
}: {
  docs: OpenDoc[];
  /** The tab showing (a file's key, or a `PageTab`); null when none is open. */
  active: string | null;
  /** The browser and Git, when open as tabs: after the files. */
  pages: readonly PageTab[];
  /** Files with typing not saved. */
  unsaved: ReadonlySet<string>;
  history: Steps;
  onSelect(key: string): void;
  onClose(key: string): void;
  /** The end of the bar: what the agent changes now, and Follow. */
  trailing?: ReactNode;
  shortcuts: boolean;
}) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  const order = [...docs.map(docKey), ...pages];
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
      <div key={key} className={fileTab(selected)} title={title} onAuxClick={(e) => e.button === 1 && close(key)}>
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
        <button className={closeTab(selected)} aria-label={`Close ${name}`} title="Close" onClick={() => close(key)}>
          <X className="size-3" />
        </button>
      </div>
    );
  };

  return (
    <div
      className="bg-sidebar @container/switch flex min-w-0 items-center pr-2 shadow-[inset_0_-1px_var(--border)]"
      style={{ gridArea: "bar" }}
      data-editor-area="tabs"
    >
      <Step keys="go-back" icon={<ChevronLeft />} can={history.canBack} onStep={history.back} />
      <Step keys="go-forward" icon={<ChevronRight />} can={history.canForward} onStep={history.forward} />
      <nav ref={strip} className="flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden border-l [scrollbar-width:none]" aria-label="Open files">
        {docs.map((d) => {
          const { icon: Icon } = fileIcon(basename(d.path));
          return tab(docKey(d), basename(d.path), <Icon className="size-4 shrink-0" />, d.path);
        })}
        {pages.map((p) => tab(p, PAGE_NAMES[p], PAGE_ICONS[p], PAGE_NAMES[p]))}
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
