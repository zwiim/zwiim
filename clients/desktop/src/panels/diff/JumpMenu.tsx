import { useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import type { DiffFile } from "@zwiim/sdk";
import { Kbd } from "@/components/ui/kbd";
import { Popover } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Counts } from "./DiffList";
import { LETTER, splitPath, totals } from "./scope";

/** "8 files +12 −3 ▾": opens a filtered list of the review's files; picking one goes to its card. */
export function JumpMenu({
  files,
  viewed,
  active,
  onGo,
}: {
  files: readonly DiffFile[];
  viewed(file: DiffFile): boolean;
  /** The file the review is at. */
  active: string | null;
  onGo(path: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
  }, [files, query]);
  const sum = totals(files);
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const go = (path: string) => {
    close();
    anchor.current?.focus();
    onGo(path);
  };
  const pick = Math.min(at, shown.length - 1);

  return (
    <div className="relative shrink-0">
      <button
        ref={anchor}
        type="button"
        className={cn(
          "hover:bg-muted focus-visible:ring-ring/50 flex h-7 items-center gap-1.5 rounded-control px-2 text-ui whitespace-nowrap transition-colors outline-none focus-visible:ring-2",
          open && "bg-muted",
        )}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Jump to a file"
        onClick={() => {
          if (open) return close();
          setAt(Math.max(0, files.findIndex((f) => f.path === active)));
          setOpen(true);
        }}
      >
        {files.length} {files.length === 1 ? "file" : "files"}
        <span className="flex gap-1 font-mono text-xs">
          <span className="text-done">+{sum.additions}</span>
          <span className="text-destructive">−{sum.deletions}</span>
        </span>
        <ChevronDown className="text-faint size-3" />
      </button>
      <Popover open={open} anchor={anchor} label="Jump to file" className="w-96 overflow-hidden" onClose={close}>
        <div className="border-border flex h-10 items-center gap-2 border-b px-3">
          <Search className="text-faint size-3.5 shrink-0" />
          <input
            className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-ui outline-none"
            placeholder="Jump to file"
            aria-label="Jump to file"
            role="combobox"
            aria-expanded
            aria-controls={`${id}-list`}
            aria-activedescendant={shown[pick] ? `${id}-${pick}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setAt((i) => (Math.min(i, shown.length - 1) + step + shown.length) % Math.max(1, shown.length));
              } else if (e.key === "Enter" && shown[pick]) {
                e.preventDefault();
                go(shown[pick].path);
              }
            }}
          />
        </div>
        <div id={`${id}-list`} role="listbox" aria-label="Files" className="max-h-80 overflow-auto p-1">
          {shown.length === 0 && <p className="text-muted-foreground px-2 py-3 text-xs">No file matches.</p>}
          {shown.map((f, i) => {
            const [dir, name] = splitPath(f.path);
            const done = viewed(f);
            return (
              <div
                key={f.path}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === pick}
                className={cn(
                  "flex h-7 cursor-default items-center gap-2 rounded-control px-2 text-ui",
                  i === pick && "bg-muted",
                  f.path === active && "text-foreground",
                )}
                onPointerMove={() => setAt(i)}
                onClick={() => go(f.path)}
              >
                <span className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", LETTER[f.change].className)}>
                  {LETTER[f.change].letter}
                </span>
                <span className={cn("shrink-0 truncate", done && "opacity-55")}>{name}</span>
                <span className="text-faint min-w-0 flex-1 truncate text-xs">{dir.replace(/\/$/, "")}</span>
                <Counts file={f} />
                <Check className={cn("size-3.5 shrink-0", done ? "text-done" : "invisible")} aria-label={done ? "Viewed" : undefined} />
              </div>
            );
          })}
        </div>
        <div className="text-muted-foreground border-border flex gap-3 border-t px-3 py-2 text-xs">
          <span className="flex items-center gap-1">
            <Kbd keys="J" /> <Kbd keys="K" /> next / previous file
          </span>
          <span className="flex items-center gap-1">
            <Kbd keys="V" /> mark viewed
          </span>
        </div>
      </Popover>
    </div>
  );
}
