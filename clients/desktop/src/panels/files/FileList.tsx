import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, GitCompareArrows, Link2, MoreHorizontal, Search, X } from "lucide-react";
import { hasCapability, listFolder, ZwiimClientError } from "@zwiim/sdk";
import { FolderIcon, fileIcon } from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { Tooltip } from "@/components/ui/tooltip";
import { fileDragProps } from "@/lib/file-drag";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { isModKey } from "@/lib/platform";
import { shortcut } from "@/lib/shortcuts";
import { filesHidden, filesIgnored, rememberFilesHidden, rememberFilesIgnored } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { ListSkeleton } from "../DiffPanel";
import { DeleteDialog, ListOptions, NewDialog, RenameDialog, RowMenu, type NewKind, type RowActions } from "./FileActions";
import { useChangedFiles, useFindFiles, useSearchFiles } from "./queries";
import {
  CHANGE,
  changedFolders,
  changedRows,
  changeLetters,
  folderOf,
  matchAt,
  onlyFolder,
  treeRows,
  type ChangeLetter,
  type Listing,
  type Row,
} from "./tree";

/** A row the list shows: a tree row, or a content search's file and its matching lines. */
type ListRow =
  | Row
  | { kind: "hitfile"; key: string; path: string }
  | { kind: "hit"; key: string; path: string; line: number; text: string; start: number; end: number };

const keyOfRow = (r: ListRow) => ("key" in r ? r.key : `${r.kind}:${r.path}`);
const focusable = (r: ListRow) => r.kind !== "note";
/** How long a notice (a copied path) stays. */
const NOTICE_MS = 2000;

/**
 * The workspace's files, as the Host lists them: a tree, the files a filter
 * names, or the files this branch changed. Ignored and hidden files stay out
 * unless the ⋯ menu shows them. Opening a file shows it beside the
 * conversation; a row's menu adds it to the chat, copies its path, renames or
 * deletes it.
 */
export function FilesPanel({
  workspaceId,
  isGitRepo = false,
  selected,
  onOpen,
  onAddToChat,
  onMoved,
  reveal,
  active = true,
  place = "panel",
}: {
  workspaceId: string;
  /** Git can say what changed. */
  isGitRepo?: boolean;
  /** The file showing, if any. */
  selected: string | null;
  onOpen(path: string): void;
  /** Hand the path to a chat; without it, there is no chat to add to. */
  onAddToChat?(path: string): void;
  /** A file or folder was renamed: what is open at or under `from` is now at `to`. */
  onMoved?(from: string, to: string): void;
  /** A path to show: its folders open and its row focused; a new `n` shows it again. */
  reveal?: { path: string; n: number } | null;
  /** Its tab is the one showing. */
  active?: boolean;
  /** In the Editor's Explorer the changes are a list of their own under the files: no filter for them here. */
  place?: "panel" | "editor";
}) {
  const controller = useController();
  const compat = useHost((s) => s.connection.compat);
  const can = {
    filter: hasCapability(compat, "workspace.tree_filter"),
    find: hasCapability(compat, "files.find"),
    search: hasCapability(compat, "files.search"),
    rename: hasCapability(compat, "files.rename"),
    remove: hasCapability(compat, "files.delete"),
  };
  const ignored = usePref(filesIgnored);
  const hidden = usePref(filesHidden);
  const rules = useMemo(() => ({ ignored, hidden }), [ignored, hidden]);
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    async (path: string) => {
      try {
        const nodes = await listFolder(controller.client, workspaceId, path, rules);
        setListings((c) => ({ ...c, [path]: { nodes } }));
        return nodes;
      } catch (e) {
        // The workspace's own folder is gone: not an error to read, a state to explain.
        const missing = !path && e instanceof ZwiimClientError && e.code === "not_found";
        setListings((c) => ({ ...c, [path]: { error: errorMessage(e), missing } }));
        return null;
      }
    },
    [controller, workspaceId, rules],
  );

  const shown = useRef({ open, listings });
  shown.current = { open, listings };

  const reset = useCallback(() => {
    setListings({});
    setOpen(new Set());
    void load("");
  }, [load]);
  /** Every folder showing, listed again in place. */
  const relist = useCallback(() => {
    const { open, listings } = shown.current;
    for (const path of ["", ...open]) if (path === "" || listings[path]) void load(path);
  }, [load]);
  // A workspace starts from its top; the same one with other rules lists again in place.
  const listedFor = useRef<string | null>(null);
  useEffect(() => {
    if (listedFor.current === workspaceId) return relist();
    listedFor.current = workspaceId;
    setFilter("");
    setChangedOnly(false);
    reset();
  }, [workspaceId, reset, relist]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // The workspace's files changed: re-list what is showing, in place.
  const revision = useHost((s) => s.diffRevision[workspaceId] ?? 0);
  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    relist();
  }, [revision, relist]);

  function expand(path: string) {
    setOpen((o) => new Set(o).add(path));
    const listing = shown.current.listings[path];
    if (listing && !("error" in listing)) return;
    setListings(({ [path]: _, ...rest }) => rest);
    // A folder holding only a folder opens straight through to it.
    void load(path).then((nodes) => {
      const only = nodes ? onlyFolder({ nodes }) : null;
      if (only) expand(only.path);
    });
  }

  function close(path: string) {
    setOpen((o) => {
      const next = new Set(o);
      next.delete(path);
      return next;
    });
  }

  // Open each folder down to the path, then focus its row.
  const [target, setTarget] = useState<string | null>(null);
  const revealN = reveal?.n ?? 0;
  useEffect(() => {
    if (!reveal) return;
    let live = true;
    setFilter("");
    setChangedOnly(false);
    const parts = reveal.path.split("/");
    void (async () => {
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join("/");
        const parent = parts.slice(0, i - 1).join("/");
        const listing = shown.current.listings[parent] ?? (await load(parent).then((nodes) => nodes && { nodes }));
        if (!live || !listing || "error" in listing) return;
        if (!listing.nodes.some((n) => n.kind === "dir" && n.path === folder)) break;
        setOpen((o) => new Set(o).add(folder));
        if (!shown.current.listings[folder]) await load(folder);
      }
      if (live) setTarget(reveal.path);
    })();
    return () => {
      live = false;
    };
    // Once per reveal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealN]);

  const changes = useChangedFiles(workspaceId, isGitRepo, active);
  const letters = useMemo(() => changeLetters(changes ?? []), [changes]);
  const folders = useMemo(() => changedFolders(letters), [letters]);

  const query = can.find ? filter.trim() : "";
  const found = useFindFiles(workspaceId, query, rules);
  const hits = useSearchFiles(workspaceId, query, searching && can.search, rules);
  useEffect(() => setSearching(false), [query]);

  const rows: ListRow[] = useMemo(() => {
    if (query) {
      const files: ListRow[] =
        found.state === "done"
          ? found.value.files.map((f) => ({ kind: "file", path: f.path, name: f.name, depth: 0, ignored: false, parent: "" }))
          : [];
      if (hits.state !== "done") return files;
      const byFile: ListRow[] = [];
      let last = "";
      hits.value.matches.forEach((m, i) => {
        if (m.path !== last) byFile.push({ kind: "hitfile", key: `in:${(last = m.path)}`, path: m.path });
        byFile.push({ kind: "hit", key: `hit:${i}`, ...m });
      });
      return [...files, ...byFile];
    }
    if (changedOnly) return changedRows(changes ?? []);
    return treeRows(listings, open);
  }, [query, found, hits, changedOnly, changes, listings, open]);

  // Keyboard focus: one row is in the Tab order, the arrows move it.
  const tree = useRef<HTMLDivElement>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const want = useRef(false);
  const keys = rows.filter(focusable).map(keyOfRow);
  const current = focusKey && keys.includes(focusKey) ? focusKey : (keys[0] ?? null);
  useLayoutEffect(() => {
    if (!want.current || !current) return;
    want.current = false;
    tree.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(current)}"]`)?.focus();
  });
  function moveTo(key: string | null | undefined) {
    if (!key) return;
    want.current = true;
    setFocusKey(key);
  }
  // A revealed path's row: the file, or the folder row that shows it (a folded chain holds it too).
  useEffect(() => {
    if (target === null) return;
    const row = rows.find(
      (r) =>
        (r.kind === "file" && r.path === target) ||
        (r.kind === "dir" && (r.path === target || (target.startsWith(r.top) && r.path.startsWith(target)))),
    );
    if (row) moveTo(keyOfRow(row));
    setTarget(null);
  }, [target, rows]);

  // One row's menu at a time; it opens beside the row, above it near the bottom when there is more room above.
  const [menu, setMenu] = useState<{ key: string; side: "top" | "bottom" } | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);
  function openMenu(row: ListRow, el: HTMLElement) {
    if (row.kind !== "file" && row.kind !== "dir") return;
    menuAnchor.current = el;
    const box = tree.current?.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    // In a short tree both sides may be tight: the roomier one cuts off least.
    const low = !!box && box.bottom - at.bottom < 240 && at.top - box.top > box.bottom - at.bottom;
    setMenu({ key: keyOfRow(row), side: low ? "top" : "bottom" });
  }

  const [renaming, setRenaming] = useState<Extract<Row, { kind: "file" | "dir" }> | null>(null);
  const [deleting, setDeleting] = useState<Extract<Row, { kind: "file" | "dir" }> | null>(null);
  /** A new file or folder asked for, in `folder` (`""`, the top). */
  const [making, setMaking] = useState<{ kind: NewKind; folder: string } | null>(null);

  function actionsFor(row: Extract<Row, { kind: "file" | "dir" }>): RowActions {
    return {
      onOpen: row.kind === "file" ? () => onOpen(row.path) : undefined,
      onAddToChat: onAddToChat ? () => onAddToChat(row.path) : undefined,
      onCopyPath: () => {
        void navigator.clipboard?.writeText(row.path).then(
          () => setNotice(`Copied ${row.path}`),
          () => setNotice("Couldn't copy the path"),
        );
      },
      onNew: row.kind === "dir" ? (kind) => setMaking({ kind, folder: row.path }) : undefined,
      onRename: can.rename ? () => setRenaming(row) : undefined,
      onDelete: can.remove ? () => setDeleting(row) : undefined,
    };
  }

  function activate(row: ListRow) {
    if (row.kind === "file" || row.kind === "hit" || row.kind === "hitfile") return onOpen(row.path);
    if (row.kind !== "dir" || changedOnly || query) return;
    if (row.open) close(row.top);
    else expand(row.path);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.target instanceof HTMLInputElement) return;
    const at = keys.indexOf(current ?? "");
    const row = rows.find((r) => focusable(r) && keyOfRow(r) === current);
    if (!row) return;
    const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-row]") : null;
    const dir = row.kind === "dir" && !changedOnly && !query ? row : null;
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        moveTo(keys[Math.min(keys.length - 1, at + 1)]);
        break;
      case "ArrowUp":
        moveTo(keys[Math.max(0, at - 1)]);
        break;
      case "Home":
        moveTo(keys[0]);
        break;
      case "End":
        moveTo(keys[keys.length - 1]);
        break;
      case "ArrowRight":
        if (dir && !dir.open) expand(dir.path);
        else if (dir) moveTo(keys[at + 1]);
        break;
      case "ArrowLeft":
        if (dir?.open) close(dir.top);
        else if ((row.kind === "file" || row.kind === "dir") && row.parent) moveTo(`dir:${row.parent}`);
        break;
      case "Enter":
      case " ":
        activate(row);
        break;
      case "F2":
        if ((row.kind === "file" || row.kind === "dir") && can.rename) setRenaming(row);
        break;
      case "Backspace":
      case "Delete":
        if ((e.key === "Delete" || isModKey(e)) && (row.kind === "file" || row.kind === "dir") && can.remove) setDeleting(row);
        else handled = false;
        break;
      default:
        // The keyboard's way to the context menu.
        if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && el) openMenu(row, el);
        else handled = false;
    }
    if (handled) e.preventDefault();
  }

  const relistAround = (path: string) => {
    const folder = folderOf(path);
    void load(folder);
    if (folder !== "") void load("");
  };

  const pad = (depth: number) => ({ paddingLeft: depth * 12 + 8 });

  function renderRow(row: ListRow) {
    if (row.kind === "note") return <Note key={row.key} row={row} onRetry={() => (row.path ? expand(row.path) : reset())} />;
    const key = keyOfRow(row);
    const tab = key === current ? 0 : -1;
    const common = {
      "data-row": key,
      tabIndex: tab,
      onFocus: () => setFocusKey(key),
      onClick: () => activate(row),
      onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
        e.preventDefault();
        setFocusKey(key);
        openMenu(row, e.currentTarget);
      },
    };
    if (row.kind === "hitfile") {
      const { icon: Icon, color } = fileIcon(row.path);
      return (
        <div key={key} {...common} role="treeitem" aria-level={1} className={cn(rowClass, "mt-1")} style={pad(0)}>
          <Icon className={cn("size-4 shrink-0", color)} />
          <span className="min-w-0 truncate font-mono text-xs">{row.path}</span>
        </div>
      );
    }
    if (row.kind === "hit") {
      return (
        <div
          key={key}
          {...common}
          role="treeitem"
          aria-level={2}
          aria-label={`${row.path} line ${row.line}: ${row.text}`}
          title={row.text}
          className={cn(rowClass, "font-mono text-xs")}
          style={pad(1)}
        >
          <span className="text-muted-foreground w-8 shrink-0 text-right tabular-nums">{row.line}</span>
          <span className="min-w-0 truncate">
            {/* A match far along the line starts a little before it, so the cut end never hides it. */}
            {row.start > 16 ? `…${row.text.slice(row.start - 12, row.start)}` : row.text.slice(0, row.start)}
            <mark className="bg-brand-halo text-foreground rounded-chip">{row.text.slice(row.start, row.end)}</mark>
            {row.text.slice(row.end)}
          </span>
        </div>
      );
    }
    const letter: ChangeLetter | undefined = row.kind === "file" ? letters.get(row.path) : undefined;
    const isOpen = menu?.key === key;
    const name = row.kind === "dir" ? row.label : row.name;
    const mark = query && row.kind === "file" ? matchAt(row.name, query) : null;
    const { icon: Icon, color } = fileIcon(row.name);
    return (
      <div key={key} className="relative" role="none">
        <div
          {...common}
          {...(row.kind === "file" ? fileDragProps(workspaceId, row.path) : {})}
          role="treeitem"
          aria-level={row.depth + 1}
          aria-expanded={row.kind === "dir" && !changedOnly && !query ? row.open : undefined}
          aria-selected={row.kind === "file" ? selected === row.path : undefined}
          aria-label={letter ? `${name}, ${CHANGE[letter].label.toLowerCase()}` : undefined}
          className={cn(
            rowClass,
            "group",
            selected === row.path && row.kind === "file" && "bg-accent",
            row.ignored && "text-muted-foreground",
          )}
          style={pad(row.depth)}
        >
          {row.kind === "dir" ? (
            <ChevronRight
              className={cn(
                "text-muted-foreground size-3.5 shrink-0 transition-transform duration-150",
                row.open && "rotate-90",
              )}
              aria-hidden
            />
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          {row.kind === "dir" ? <FolderIcon name={row.name} open={row.open} /> : <Icon className={cn("size-4 shrink-0", color)} />}
          <span className={cn("min-w-0 truncate", letter === "A" && "text-done", letter === "D" && "text-destructive line-through")}>
            {mark ? (
              <>
                {name.slice(0, mark.start)}
                <mark className="bg-brand-halo text-foreground rounded-chip">{name.slice(mark.start, mark.end)}</mark>
                {name.slice(mark.end)}
              </>
            ) : (
              name
            )}
          </span>
          {row.kind === "dir" && row.symlink && <Link2 className="text-muted-foreground size-3 shrink-0" aria-label="Link" />}
          {query && row.kind === "file" && (
            // Cut from the left, so the nearest folder shows; the path itself still reads left to right.
            <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs" dir="rtl">
              <bdi dir="ltr">{folderOf(row.path)}</bdi>
            </span>
          )}
          <span className="flex-1" />
          {letter && (
            <span className={cn("w-3.5 shrink-0 text-center font-mono text-2xs font-semibold group-hover:hidden", CHANGE[letter].className)}>
              {letter}
            </span>
          )}
          {row.kind === "dir" && !row.open && !changedOnly && folders.has(row.path) && (
            <span className="bg-foreground/50 mx-1 size-1.5 shrink-0 rounded-full group-hover:hidden" title="Holds changes" />
          )}
          <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            {onAddToChat && (
              <Tooltip content="Add to chat">
                <button
                  type="button"
                  tabIndex={-1}
                  className={hoverButton}
                  aria-label={`Add ${row.path} to chat`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddToChat(row.path);
                  }}
                >
                  @
                </button>
              </Tooltip>
            )}
            <button
              type="button"
              tabIndex={-1}
              className={hoverButton}
              aria-label={`More for ${name}`}
              onClick={(e) => {
                e.stopPropagation();
                const el = e.currentTarget.closest<HTMLElement>("[data-row]");
                if (el) openMenu(row, el);
              }}
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </span>
        </div>
        {isOpen && (
          <RowMenu
            open
            anchor={menuAnchor}
            side={menu.side}
            name={name}
            actions={actionsFor(row)}
            onClose={() => setMenu(null)}
          />
        )}
      </div>
    );
  }

  const changedCount = changes?.length ?? 0;
  const findTruncated = found.state === "done" && found.value.truncated;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelToolbar label="Files">
        {can.find && (
          <label className="bg-muted @container/filter focus-within:ring-ring/50 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 focus-within:ring-2">
            <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
            <input
              className="text-ui placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent outline-none"
              placeholder="Filter files"
              aria-label="Filter files"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && filter) {
                  e.preventDefault();
                  setFilter("");
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  moveTo(keys[0]);
                }
              }}
            />
            {filter ? (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground shrink-0"
                aria-label="Clear filter"
                onClick={() => setFilter("")}
              >
                <X className="size-3" />
              </button>
            ) : (
              // Quick open by name from anywhere (mockup v24 `.fsearch kbd`).
              // It gives way first: the box says what it is at any width.
              <span className="@max-[136px]/filter:hidden" aria-hidden>
                <Kbd keys={shortcut("open-file").combo} />
              </span>
            )}
          </label>
        )}
        {!can.find && <span className="text-muted-foreground flex-1 text-xs">Workspace files</span>}
        {isGitRepo && place === "panel" && (
          <Tooltip content="Only the files this branch changed">
            <Button
              size="xs"
              variant="ghost"
              className={cn("text-muted-foreground", changedOnly && "bg-brand-soft text-brand")}
              aria-pressed={changedOnly}
              onClick={() => {
                setChangedOnly((c) => !c);
                setFilter("");
              }}
            >
              <GitCompareArrows />
              Changed
              {changes !== null && <span className="tabular-nums">{changedCount}</span>}
            </Button>
          </Tooltip>
        )}
        <ListOptions
          ignored={ignored}
          hidden={hidden}
          canFilter={can.filter}
          onIgnored={rememberFilesIgnored}
          onHidden={rememberFilesHidden}
          onCollapse={() => setOpen(new Set())}
          onRefresh={reset}
          onNew={(kind) => setMaking({ kind, folder: "" })}
        />
      </PanelToolbar>
      {notice && (
        <p className="text-muted-foreground border-b px-3 py-1 text-xs" role="status" onAnimationEnd={() => setNotice(null)}>
          {notice}
        </p>
      )}
      <div
        ref={tree}
        className="min-h-0 flex-1 overflow-auto px-1 pt-0.5 pb-3"
        role="tree"
        aria-label="Workspace files"
        data-testid="file-tree"
        onKeyDown={onKeyDown}
      >
        {query && <FilterHeading found={found} truncated={findTruncated} query={query} />}
        {changedOnly && !query && changes === null && <ListSkeleton rows={4} className="pr-2" style={{ paddingLeft: 4 }} />}
        {changedOnly && !query && changes?.length === 0 && (
          <p className="text-muted-foreground px-5 py-6 text-center text-xs">This branch hasn't changed any files yet.</p>
        )}
        {rows.map(renderRow)}
        {query && can.search && !searching && (
          <button
            type="button"
            className="text-brand hover:bg-muted mx-1 mt-1 flex h-7 w-full items-center gap-2 rounded-control px-2 text-left text-ui"
            onClick={() => setSearching(true)}
          >
            <Search className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">Search inside files for “{query}”</span>
          </button>
        )}
        {query && searching && <SearchStatus hits={hits} />}
      </div>
      {renaming && (
        <RenameDialog
          name={renaming.name}
          folder={renaming.kind === "dir"}
          onRename={async (next) => {
            const { path } = await controller.client.request("files.rename", {
              workspace_id: workspaceId,
              path: renaming.path,
              new_name: next,
            });
            onMoved?.(renaming.path, path);
            if (renaming.kind === "dir" && open.has(renaming.path)) {
              setOpen((o) => new Set([...o].map((p) => (p === renaming.path || p.startsWith(`${renaming.path}/`) ? path + p.slice(renaming.path.length) : p))));
            }
            relistAround(renaming.path);
            moveTo(`${renaming.kind}:${path}`);
          }}
          onClose={() => setRenaming(null)}
        />
      )}
      {making && (
        <NewDialog
          kind={making.kind}
          folder={making.folder}
          onCreate={async (name) => {
            const { path } = await controller.client.request("files.create", {
              workspace_id: workspaceId,
              path: making.folder,
              name,
              kind: making.kind,
            });
            // The list shows the whole tree, not a filter or the branch's changes, open at the new entry.
            setFilter("");
            setChangedOnly(false);
            // Every folder down to it opens: the changes view may have shown it with its parents shut.
            const parts = making.folder ? making.folder.split("/") : [];
            const folders = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
            for (const folder of ["", ...folders.slice(0, -1)]) {
              if (!shown.current.listings[folder]) await load(folder);
            }
            await load(making.folder);
            setOpen((o) => new Set([...o, ...folders]));
            moveTo(`${making.kind}:${path}`);
            if (making.kind === "file") onOpen(path);
          }}
          onClose={() => setMaking(null)}
        />
      )}
      {deleting && (
        <DeleteDialog
          name={deleting.name}
          folder={deleting.kind === "dir"}
          onDelete={async () => {
            await controller.client.request("files.delete", { workspace_id: workspaceId, path: deleting.path });
            const at = keys.indexOf(keyOfRow(deleting));
            moveTo(keys[at + 1] ?? keys[at - 1]);
            if (deleting.kind === "dir") close(deleting.path);
            relistAround(deleting.path);
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

const rowClass =
  "hover:bg-muted focus-visible:ring-ring/50 flex h-7 w-full cursor-default items-center gap-1.5 rounded-control pr-1 text-left text-ui transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset";
const hoverButton =
  "text-muted-foreground hover:bg-accent hover:text-foreground grid size-5 place-items-center rounded-chip text-xs font-semibold";

function FilterHeading({
  found,
  truncated,
  query,
}: {
  found: ReturnType<typeof useFindFiles>;
  truncated: boolean;
  query: string;
}) {
  if (found.state === "error")
    return (
      <p className="text-destructive px-3 py-2 text-xs" role="alert">
        {found.error}
      </p>
    );
  if (found.state !== "done") return <ListSkeleton rows={3} className="pr-2" style={{ paddingLeft: 4 }} />;
  const n = found.value.files.length;
  if (n === 0)
    return <p className="text-muted-foreground px-5 py-6 text-center text-xs">No file names match “{query}”.</p>;
  return (
    <p className="text-muted-foreground flex h-6 items-center px-3 text-xs" role="status">
      {truncated ? `First ${n} files` : `${n} ${n === 1 ? "file" : "files"}`}
    </p>
  );
}

function SearchStatus({ hits }: { hits: ReturnType<typeof useSearchFiles> }) {
  if (hits.state === "error")
    return (
      <p className="text-destructive px-3 py-2 text-xs" role="alert">
        {hits.error}
      </p>
    );
  if (hits.state !== "done") return <ListSkeleton rows={3} className="pr-2" style={{ paddingLeft: 4 }} />;
  const n = hits.value.matches.length;
  return (
    <p className="text-muted-foreground px-3 py-2 text-xs" role="status">
      {n === 0 ? "No lines match." : hits.value.truncated ? `First ${n} matching lines` : `${n} matching ${n === 1 ? "line" : "lines"}`}
    </p>
  );
}

function Note({ row, onRetry }: { row: Extract<Row, { kind: "note" }>; onRetry(): void }) {
  const pad = { paddingLeft: row.depth * 12 + 30 };
  if (row.note === "loading")
    return <ListSkeleton rows={row.path ? 2 : 6} className="pr-2" style={{ paddingLeft: row.depth * 12 + 4 }} />;
  if (row.note === "missing")
    return (
      <div className="text-muted-foreground flex flex-col gap-1 px-3 py-2 text-xs" role="status">
        <p className="text-foreground font-medium">This folder is no longer on the host</p>
        <p>It was moved, renamed or deleted. Put it back, or add it again from its new place with + in the sidebar.</p>
      </div>
    );
  if (row.note === "error")
    return (
      <div className="flex items-center gap-2 py-0.5 pr-2 text-xs" style={pad}>
        <p className="text-destructive min-w-0 flex-1" role="alert">
          {row.error}
        </p>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  return (
    <p className="text-muted-foreground py-0.5 text-xs" style={pad}>
      {row.path ? "Empty folder" : "This workspace is empty"}
    </p>
  );
}
