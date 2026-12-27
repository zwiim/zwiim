import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import type { SearchMatch } from "@zwiim/sdk";
import { fileIcon } from "@/components/FileIcon";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { SEARCH_IN_FILES } from "@/constants";
import { filesHidden, filesIgnored } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn, plural } from "@/lib/utils";
import { ListSkeleton } from "../DiffPanel";
import { moveRows } from "../diff/DiffList";
import { splitPath } from "../diff/scope";
import { useSearchFiles } from "../files/queries";

/** Lines of the worktree's files that hold some text, file by file; choosing one opens the file there. */
export function SearchPane({
  workspaceId,
  ask,
  onOpen,
}: {
  workspaceId: string;
  /** Each new number puts focus in the box, its text selected. */
  ask: number;
  onOpen(path: string, line: number): void;
}) {
  const [query, setQuery] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ask) return;
    box.current?.focus();
    box.current?.select();
  }, [ask]);
  useEffect(() => setQuery(""), [workspaceId]);
  const ignored = usePref(filesIgnored);
  const hidden = usePref(filesHidden);
  const rules = useMemo(() => ({ ignored, hidden }), [ignored, hidden]);
  const hits = useSearchFiles(workspaceId, query, true, rules);
  const files = useMemo(() => {
    const byFile = new Map<string, SearchMatch[]>();
    for (const m of hits.state === "done" ? hits.value.matches : []) byFile.set(m.path, [...(byFile.get(m.path) ?? []), m]);
    return [...byFile];
  }, [hits]);
  const found = hits.state === "done" ? hits.value.matches.length : 0;
  let nth = 0;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelToolbar label="Search">
        <label className="bg-muted focus-within:ring-ring/50 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 focus-within:ring-2">
          <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          <input
            ref={box}
            className="text-ui placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent outline-none"
            placeholder={SEARCH_IN_FILES}
            aria-label={SEARCH_IN_FILES}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                list.current?.querySelector<HTMLElement>("[data-row]")?.focus();
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground grid size-6 shrink-0 place-items-center"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                box.current?.focus();
              }}
            >
              <X className="size-3" />
            </button>
          )}
        </label>
      </PanelToolbar>
      {/* There before its words, so a screen reader hears them come. */}
      <p className="text-muted-foreground px-3 pt-2 pb-1 text-xs empty:hidden" role="status">
        {hits.state === "done" &&
          (found === 0
            ? `Nothing in the files matches “${query.trim()}”.`
            : `${hits.value.truncated ? "First " : ""}${plural(found, "matching line", "matching lines")} in ${plural(files.length, "file", "files")}`)}
      </p>
      {!query.trim() && <p className="text-muted-foreground px-3 pt-2 text-xs">Type to search the files in this worktree.</p>}
      {hits.state === "error" && (
        <p className="text-destructive px-3 py-2 text-xs" role="alert">
          {hits.error}
        </p>
      )}
      <div
        ref={list}
        className="min-h-0 flex-1 overflow-auto px-1 pb-3"
        role="list"
        aria-label="Search results"
        onKeyDown={(e) => moveRows(e)}
      >
        {hits.state === "loading" && <ListSkeleton rows={4} />}
        {files.map(([path, lines]) => {
          const [dir, name] = splitPath(path);
          const { icon: Icon, color } = fileIcon(name);
          return (
            <div key={path} role="listitem">
              <div className="text-ui flex h-7 items-center gap-1.5 px-2" title={path}>
                <Icon className={cn("size-4 shrink-0", color)} aria-hidden />
                <span className="max-w-[70%] shrink-0 truncate font-medium">{name}</span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{dir.replace(/\/$/, "")}</span>
                <span className="text-muted-foreground text-xs tabular-nums">{lines.length}</span>
              </div>
              {lines.map((m) => (
                <button
                  key={`${m.line}:${m.start}`}
                  type="button"
                  data-row
                  tabIndex={nth++ === 0 ? 0 : -1}
                  className="hover:bg-muted focus-visible:ring-ring/50 flex h-7 w-full items-center gap-2 rounded-control pr-1 pl-4 text-left font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  title={m.text}
                  aria-label={`${path} line ${m.line}: ${m.text.trim()}`}
                  onClick={() => onOpen(path, m.line)}
                >
                  <span className="text-muted-foreground w-8 shrink-0 text-right tabular-nums">{m.line}</span>
                  <span className="min-w-0 truncate">
                    {/* A match far along the line starts a little before it, so the cut end never hides it. */}
                    {m.start > 16 ? `…${m.text.slice(m.start - 12, m.start)}` : m.text.slice(0, m.start).trimStart()}
                    <mark className="bg-brand-halo text-foreground rounded-chip">{m.text.slice(m.start, m.end)}</mark>
                    {m.text.slice(m.end)}
                  </span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
