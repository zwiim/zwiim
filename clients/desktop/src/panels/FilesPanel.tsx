import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ExternalLink, ChevronRight, Eye, Loader2, Pencil, RefreshCw, Search } from "lucide-react";
import { FolderIcon, fileIcon } from "@/components/FileIcon";
import {
  delimitedEditable,
  delimiterFor,
  findInTable,
  findMatches,
  imageMime,
  replaceInTable,
  replaceMatches,
  parseDelimited,
  previewErrorMessage,
  previewKind,
  serializeDelimited,
  type DelimitedTable,
  type FindMatch,
} from "@zwiim/preview";
import type { PdfHandle } from "@zwiim/preview/pdf";
import { readSheet, type Sheet } from "@zwiim/preview/sheet";
import { renderWord } from "@zwiim/preview/word";
import {
  hasCapability,
  isMarkdown,
  readChunks,
  readFile,
  ZwiimClientError,
  type FileContent,
  type FileTreeNode,
} from "@zwiim/sdk";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { isTauri, openFileBytes } from "@/lib/bridge";
import { fileDragProps } from "@/lib/file-drag";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { isModKey } from "@/lib/platform";
import { languageFor, TokenLine, useHighlighted, type ThemedToken } from "@/lib/highlight";
import { markdownStyle } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { ListSkeleton } from "./DiffPanel";
import { at, FindBar, useFind } from "./preview/FindBar";
import { useDomFind } from "./preview/dom-find";
import { HtmlView } from "./preview/HtmlView";
import { PdfView } from "./preview/PdfView";
import { PreviewFailure, PreviewLoading } from "./preview/PreviewState";
import { SheetEditor } from "./preview/SheetEditor";
import { SheetView } from "./preview/SheetView";
import { WordView } from "./preview/WordView";

/** A directory listing: loaded, or why it could not be. */
type Listing = { nodes: FileTreeNode[] } | { error: string; missing?: boolean };

/**
 * Read-only workspace browser; the tree comes from the host. Opening a file
 * shows it beside the conversation.
 */
export function FilesPanel({
  workspaceId,
  selected,
  onOpen,
}: {
  workspaceId: string;
  /** The file showing, if any. */
  selected: string | null;
  onOpen(path: string): void;
}) {
  const controller = useController();
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());

  const load = useCallback(
    async (path: string) => {
      try {
        const nodes = await controller.client.request("workspace.tree", {
          workspace_id: workspaceId,
          ...(path ? { path } : {}),
          max_depth: 1,
        });
        setListings((c) => ({ ...c, [path]: { nodes } }));
        return nodes;
      } catch (e) {
        // The workspace's own folder is gone: not an error to read, a state to explain.
        const missing = !path && e instanceof ZwiimClientError && e.code === "not_found";
        setListings((c) => ({ ...c, [path]: { error: errorMessage(e), missing } }));
        return null;
      }
    },
    [controller, workspaceId],
  );

  const reset = useCallback(() => {
    setListings({});
    setOpen(new Set());
    void load("");
  }, [load]);

  useEffect(() => reset(), [reset]);

  // The workspace's files changed: re-list what is showing, in place.
  const revision = useHost((s) => s.diffRevision[workspaceId] ?? 0);
  const shown = useRef({ open, listings });
  shown.current = { open, listings };
  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    const { open, listings } = shown.current;
    for (const path of ["", ...open]) if (listings[path]) void load(path);
  }, [revision, load]);

  function expand(path: string) {
    setOpen((o) => new Set(o).add(path));
    const listing = shown.current.listings[path];
    if (listing && !("error" in listing)) return;
    setListings(({ [path]: _, ...rest }) => rest);
    // A folder holding only a folder opens straight through to it, but not
    // through a link: one to a folder above would open forever.
    void load(path).then((nodes) => {
      const only = nodes?.length === 1 ? nodes[0]! : null;
      if (only?.kind === "dir" && !only.symlink) expand(only.path);
    });
  }

  function close(path: string) {
    setOpen((o) => {
      const next = new Set(o);
      next.delete(path);
      return next;
    });
  }

  /** An open folder whose only entry is a folder (not a link) shares its row: `a / b`. */
  function chainOf(node: FileTreeNode): FileTreeNode[] {
    const chain = [node];
    for (let at = node; open.has(at.path);) {
      const listing = listings[at.path];
      const only = listing && !("error" in listing) && listing.nodes.length === 1 ? listing.nodes[0]! : null;
      if (only?.kind !== "dir" || only.symlink) break;
      at = only;
      chain.push(at);
    }
    return chain;
  }

  const renderListing = (path: string, depth: number): React.ReactNode => {
    const listing = listings[path];
    // Level with the file icons beside it.
    const pad = { paddingLeft: depth * 14 + 24 };
    if (!listing) {
      return <ListSkeleton rows={path ? 2 : 6} className="pr-2" style={{ paddingLeft: depth * 14 + 4 }} />;
    }
    if ("error" in listing && listing.missing) {
      return (
        <div className="text-muted-foreground flex flex-col gap-1 px-3 py-2 text-xs" role="status">
          <p className="text-foreground font-medium">This folder is no longer on the host</p>
          <p>
            It was moved, renamed or deleted. Put it back, or add it again from its new place with + in the sidebar.
          </p>
        </div>
      );
    }
    if ("error" in listing) {
      return (
        <div className="flex items-center gap-2 py-0.5 pr-2 text-xs" style={pad}>
          <p className="text-destructive min-w-0 flex-1" role="alert">
            {listing.error}
          </p>
          <Button size="xs" variant="outline" onClick={() => (path ? expand(path) : reset())}>
            Retry
          </Button>
        </div>
      );
    }
    if (listing.nodes.length === 0) {
      return (
        <p className="text-muted-foreground py-0.5 text-xs" style={pad}>
          {path ? "Empty folder" : "This workspace is empty"}
        </p>
      );
    }
    return listing.nodes.map((n) => {
      const row =
        "hover:bg-muted flex h-7 w-full items-center gap-1.5 rounded-md px-1 text-left text-ui transition-colors";
      const indent = { paddingLeft: depth * 14 + 4 };
      if (n.kind !== "dir") {
        const { icon: Icon, color } = fileIcon(n.name);
        return (
          <button
            key={n.path}
            className={cn(row, selected === n.path && "bg-accent font-medium")}
            style={indent}
            onClick={() => onOpen(n.path)}
            {...fileDragProps(workspaceId, n.path)}
          >
            <Icon className={cn("ml-5 size-4 shrink-0", color)} />
            <span className="truncate">{n.name}</span>
          </button>
        );
      }
      const chain = chainOf(n);
      const last = chain[chain.length - 1]!;
      const expanded = open.has(last.path);
      return (
        <div key={n.path}>
          <button className={row} style={indent} onClick={() => (expanded ? close(n.path) : expand(last.path))}>
            {expanded ? (
              <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
            ) : (
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
            )}
            <FolderIcon name={last.name} open={expanded} />
            <span className="truncate">{chain.map((c) => c.name).join(" / ")}</span>
          </button>
          {expanded && renderListing(last.path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelToolbar label="Files">
        <span className="text-muted-foreground flex-1 text-xs">Workspace files</span>
        <Button size="icon-sm" variant="ghost" title="Refresh" onClick={reset}>
          <RefreshCw />
        </Button>
      </PanelToolbar>
      <div className="min-h-0 flex-1 overflow-auto px-1 pb-1" data-testid="file-tree">
        {renderListing("", 0)}
      </div>
    </div>
  );
}

export { fileIcon } from "@/components/FileIcon";

type Shown =
  | { text: FileContent }
  | { image: string }
  | { sheets: Sheet[] }
  | { word: string }
  | { pdf: true }
  | { html: true }
  | { none: true };

/**
 * One file's contents in its own tab: text the Host can save is edited in
 * place and saved with ⌘S; what has no preview opens in its own app. `active`
 * is whether its tab is the one showing.
 */
export function FileView({
  workspaceId,
  path,
  active = true,
  changes,
  actions,
  onDirty,
}: {
  workspaceId: string;
  path: string;
  active?: boolean;
  /** Lines changed against a base, for the text `text` (the diff tab's edit). */
  changes?: LineChanges & { text: string };
  /** More header buttons, before the file's own. */
  actions?: React.ReactNode;
  /** Whether there are unsaved edits, as that changes. */
  onDirty?(dirty: boolean): void;
}) {
  const controller = useController();
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const loads = useRef(0);
  const imageUrl = useRef<string | null>(null);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const kind = previewKind(name);
  // A page renders only in the app, where it gets its own origin.
  const page = kind === "html" && isTauri();
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  // A CSV/TSV being edited: the table, and the text and etag it was read at.
  const [editing, setEditing] = useState<{ table: DelimitedTable; source: string; etag: string } | null>(null);
  // A text file changed by typing or replace: the text and etag it was read at, and the text now.
  const [textEdit, setTextEdit] = useState<{ source: string; etag: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const delimiter = delimiterFor(name);
  const canWrite = useHost((s) => hasCapability(s.connection.compat, "files.write"));
  const dirty = useMemo(
    () => (editing ? serializeDelimited(editing.table) !== editing.source : !!textEdit && textEdit.text !== textEdit.source),
    [editing, textEdit],
  );
  useEffect(() => onDirty?.(dirty), [onDirty, dirty]);
  const [preview, setPreview] = useState(false);
  const book = usePref(markdownStyle) === "book";

  const refresh = useCallback(async () => {
    const load = ++loads.current;
    setFailure(null);
    if (kind === "external") return setShown({ none: true });
    if (kind === "pdf" || (page && mode === "rendered")) {
      setShown(kind === "pdf" ? { pdf: true } : { html: true });
      setReloads((n) => n + 1);
      return;
    }
    setLoading(true);
    try {
      let next: Shown;
      if (kind === "image" || kind === "sheet" || kind === "word") {
        const bytes = await readFile(controller.client, workspaceId, path);
        if (kind === "sheet") next = { sheets: readSheet(bytes, name).sheets };
        else if (kind === "word") next = { word: await renderWord(bytes) };
        else {
          // A read overtaken by a newer one must not revoke the URL that one shows.
          if (load !== loads.current) return;
          if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
          imageUrl.current = URL.createObjectURL(new Blob([bytes as BlobPart], { type: imageMime(path) }));
          next = { image: imageUrl.current };
        }
      } else {
        next = { text: await controller.client.request("files.read", { workspace_id: workspaceId, path }) };
      }
      if (load === loads.current) setShown(next);
    } catch (e) {
      if (load === loads.current) {
        setShown(null);
        setFailure(e);
      }
    } finally {
      if (load === loads.current) setLoading(false);
    }
  }, [controller, workspaceId, path, kind, name, page, mode]);

  // Once per file; the header's Reload reads it again. Text alone also reloads
  // when the workspace's files change.
  const revision = useHost((s) => (kind === "text" ? (s.diffRevision[workspaceId] ?? 0) : 0));
  useEffect(() => {
    void refresh();
  }, [refresh, revision]);
  useEffect(
    () => () => {
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    },
    [],
  );
  const onViewError = useCallback((e: unknown) => setFailure(e), []);

  async function openElsewhere() {
    setOpening(true);
    setOpenError(null);
    try {
      const chunks = readChunks(controller.client, workspaceId, path);
      const first = await chunks.next();
      if (first.done) return;
      async function* bytes() {
        yield first.value!.bytes;
        for await (const c of chunks) yield c.bytes;
      }
      await openFileBytes(first.value.name, first.value.mime_type, bytes());
    } catch (e) {
      setOpenError(previewErrorMessage(e, name) ?? errorMessage(e));
    } finally {
      setOpening(false);
    }
  }

  /** Starts editing the CSV/TSV; false, with the reason shown, when it cannot be. */
  async function startEdit(): Promise<boolean> {
    if (!delimiter) return false;
    setEditError(null);
    try {
      const file = await controller.client.request("files.read", { workspace_id: workspaceId, path });
      const table = parseDelimited(file.content, delimiter);
      if (!delimitedEditable(table)) {
        setEditError("Only files up to 1,000 rows and 100 columns can be edited here.");
        return false;
      }
      setEditing({ table, source: file.content, etag: file.etag });
      return true;
    } catch (e) {
      setEditError(errorMessage(e));
      return false;
    }
  }

  function stopEdit() {
    // Replace on a CSV/TSV edits it; left open, it would start editing again.
    if (editing) find.setReplacing(false);
    setEditing(null);
    setTextEdit(null);
    setEditError(null);
    setStale(false);
  }

  async function save() {
    const edit = editing ?? textEdit;
    if (!edit) return;
    setSaving(true);
    setEditError(null);
    try {
      const content = editing ? serializeDelimited(editing.table) : textEdit!.text;
      const saved = await controller.client.request("files.write", { workspace_id: workspaceId, path, content, etag: edit.etag });
      if (editing) stopEdit();
      else {
        // Show what was saved at once; typing that went on during the save stays as edits on top of it.
        setShown((s) => (s && "text" in s ? { text: { ...s.text, ...saved, content } } : s));
        setTextEdit((e) => (e && e.text !== content ? { ...e, source: content, etag: saved.etag } : null));
        setStale(false);
      }
      void refresh();
    } catch (e) {
      if (e instanceof ZwiimClientError && e.code === "file_changed") setStale(true);
      else setEditError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const sheet = shown && "sheets" in shown ? shown.sheets[0] : undefined;
  const editable = !!delimiter && !!sheet && !sheet.truncated && canWrite;
  const markdown = isMarkdown(path) && !!shown && "text" in shown;
  const read = shown && "text" in shown ? shown.text : null;
  const text = read && (textEdit?.text ?? read.content);
  // Replace saves the whole text back, so only text the Host read exactly
  // (no U+FFFD standing in for bytes it could not decode) into a file it can write.
  const replaceable = !!read && canWrite && !read.readonly && !read.content.includes("\uFFFD");
  // Typing goes through a textarea, which has only "\n": text with one kind of
  // line ending is edited and saved back with that ending, mixed ones only by replace.
  const eol = replaceable ? lineEnding(read.content) : null;
  const typing = !!eol && !(preview && markdown);
  // What find searches: the text as shown in lines, or the rendered page. A
  // page framed at its own origin cannot be searched from here.
  const findText = text !== null && !(preview && markdown) ? text : null;
  // A CSV/TSV being edited is searched cell by cell, the way replace changes it.
  const findIn: "cells" | "text" | "dom" | "pdf" | "page" | null = editing
    ? "cells"
    : findText !== null
      ? "text"
      : shown && "pdf" in shown
        ? "pdf"
        : shown && ("sheets" in shown || "word" in shown || (read && preview && markdown))
          ? "dom"
          : shown && "html" in shown
            ? "page"
            : null;
  const find = useFind(active && !!findIn, root);
  const shownChanges = useMemo(
    () => (changes && text !== null ? carryChanges(changes, changes.text, text) : undefined),
    [changes, text],
  );
  const query = useDeferredValue(find.query);
  const matches = useMemo(
    () => (find.open && findText !== null ? findMatches(findText, query, find.options) : []),
    [find.open, findText, query, find.options],
  );
  const cellMatches = useMemo(
    () => (find.open && editing ? findInTable(editing.table, query, find.options) : []),
    [find.open, editing, query, find.options],
  );
  const domCount = useDomFind(content, find.open && findIn === "dom", query, find.options, find.current);
  // pdf.js finds, counts and keeps its own current match.
  const [pdf, setPdf] = useState<PdfHandle | null>(null);
  const [pdfFound, setPdfFound] = useState<{ current: number; total: number } | null>(null);
  useEffect(() => {
    if (!pdf) return;
    pdf.onFindCount((current, total) => setPdfFound({ current, total }));
    return () => pdf.onFindCount(null);
  }, [pdf]);
  useEffect(() => {
    if (!pdf) return;
    setPdfFound(null);
    if (find.open && query) pdf.find(query, find.options);
    else pdf.closeFind();
  }, [pdf, find.open, query, find.options]);
  const count =
    findIn === "dom" ? domCount : findIn === "pdf" ? pdfFound?.total : findIn === "cells" ? cellMatches.length : matches.length;
  // Replace works on the source: opening it leaves the rendered Markdown, and
  // starts editing a CSV/TSV (or says why it cannot, closing the row again).
  useEffect(() => {
    if (find.replacing && preview && markdown && replaceable) setPreview(false);
  }, [find.replacing, preview, markdown, replaceable]);
  const starting = useRef(false);
  useEffect(() => {
    if (!find.replacing || !editable || editing || starting.current) return;
    starting.current = true;
    void startEdit().then((ok) => {
      starting.current = false;
      if (!ok) find.setReplacing(false);
    });
  });

  /** Replaces the current match, moving to the next, or every match. Nothing is written until Save. */
  function replace(which: "current" | "all") {
    if (editing) return replaceCells(which);
    if (!read || findText === null) return;
    const i = at(find, matches.length);
    const chosen = which === "all" ? matches : matches.slice(i, i + 1);
    if (!chosen.length) return;
    const next = replaceMatches(findText, chosen, find.replacement);
    edit(next);
    // The next match starts after the replacement, even one the replacement itself contains.
    const after = chosen[0]!.start + find.replacement.length;
    const left = findMatches(next, query, find.options).findIndex((m) => m.start >= after);
    find.setCurrent(Math.max(0, left));
  }

  /** Makes `next` the text; back to what was read, nothing is edited. */
  function edit(next: string) {
    if (!read) return;
    setTextEdit((e) => {
      const source = e?.source ?? read.content;
      return next === source ? null : { source, etag: e?.etag ?? read.etag, text: next };
    });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!isModKey(e) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    if (dirty && !saving) void save();
  }

  function replaceCells(which: "current" | "all") {
    if (!editing) return;
    const i = at(find, cellMatches.length);
    const chosen = which === "all" ? cellMatches : cellMatches.slice(i, i + 1);
    if (!chosen.length) return;
    const table = replaceInTable(editing.table, chosen, find.replacement);
    setEditing({ ...editing, table });
    const { r, c, start } = chosen[0]!;
    const after = start + find.replacement.length;
    const left = findInTable(table, query, find.options).findIndex(
      (m) => m.r > r || (m.r === r && (m.c > c || (m.c === c && m.start >= after))),
    );
    find.setCurrent(Math.max(0, left));
  }

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col" data-testid="file-view" onKeyDown={onKeyDown}>
      <div className="text-muted-foreground flex h-10 shrink-0 items-center gap-2 border-b px-4 text-xs">
        <span className="text-foreground min-w-0 flex-1 truncate font-mono">{path}</span>
        {actions}
        {page && (
          <div className="bg-muted flex shrink-0 gap-0.5 rounded-lg p-0.5" role="radiogroup" aria-label="Show">
            {(["rendered", "source"] as const).map((m) => (
              <button
                key={m}
                className={cn(
                  "h-6 rounded-md px-2 transition-colors",
                  mode === m
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
              >
                {m === "rendered" ? "Rendered" : "Source"}
              </button>
            ))}
          </div>
        )}
        {markdown && (
          <Button
            size="xs"
            variant={preview ? "secondary" : "ghost"}
            aria-pressed={preview}
            onClick={() => setPreview((p) => !p)}
          >
            <Eye /> Preview
          </Button>
        )}
        {read && (dirty ? <span className="shrink-0">edited</span> : !eol && <span className="shrink-0">read-only</span>)}
        {findIn && (
          <Button size="icon-sm" variant="ghost" title="Find" aria-label="Find" onClick={() => find.show()}>
            <Search />
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          title="Open in default app"
          disabled={opening}
          onClick={() => void openElsewhere()}
        >
          <ExternalLink />
        </Button>
        {editing || textEdit ? (
          <>
            <Button size="xs" variant="ghost" onClick={stopEdit} disabled={saving}>
              Cancel
            </Button>
            <Button size="xs" variant="brand" onClick={() => void save()} disabled={!dirty || saving}>
              {saving && <Loader2 className="animate-spin" />} Save
            </Button>
          </>
        ) : (
          <>
            {editable && (
              <Button size="xs" variant="ghost" onClick={() => void startEdit()} disabled={loading}>
                <Pencil /> Edit
              </Button>
            )}
            <Button size="icon-sm" variant="ghost" title="Reload" onClick={refresh} disabled={loading}>
              <RefreshCw className={cn(loading && "animate-spin")} />
            </Button>
          </>
        )}
      </div>
      {find.open && findIn && (
        <FindBar
          find={find}
          count={count}
          note={findIn === "page" ? "Switch to Source to search this page." : undefined}
          onReplace={(replaceable && (findIn === "text" || markdown)) || editing || editable ? replace : undefined}
          {...(findIn === "pdf" && {
            current: Math.max(0, (pdfFound?.current ?? 1) - 1),
            onStep: (by: 1 | -1) => pdf?.find(query, find.options, by > 0 ? "next" : "previous"),
          })}
        />
      )}
      {stale && (
        <div className="flex items-center gap-3 border-b px-4 py-2 text-xs" role="alert">
          <p className="text-destructive flex-1">
            This file changed on disk since you started editing. Reload to see the latest version; your edits will be
            lost.
          </p>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              stopEdit();
              void refresh();
            }}
          >
            Reload
          </Button>
        </div>
      )}
      {editError && (
        <p className="text-destructive px-4 pt-3 text-xs" role="alert">
          {editError}
        </p>
      )}
      {openError && (
        <p className="text-destructive px-4 pt-3 text-xs" role="alert" data-testid="open-error">
          {openError}
        </p>
      )}
      <div ref={content} className="flex min-h-0 flex-1 flex-col">
        {failure ? (
          <PreviewFailure error={failure} name={name} opening={opening} onOpen={() => void openElsewhere()} />
        ) : shown && "none" in shown ? (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
            data-testid="file-no-preview"
          >
            <p className="text-muted-foreground text-xs">
              No preview for <span className="text-foreground font-mono">{name}</span> here yet.
            </p>
            <Button size="sm" variant="outline" disabled={opening} onClick={() => void openElsewhere()}>
              {opening ? <Loader2 className="animate-spin" /> : <ExternalLink />} Open in default app
            </Button>
          </div>
        ) : shown && "pdf" in shown ? (
          <PdfView key={reloads} workspaceId={workspaceId} path={path} onError={onViewError} onHandle={setPdf} />
        ) : shown && "html" in shown ? (
          <HtmlView workspaceId={workspaceId} path={path} reloadKey={reloads} onError={onViewError} />
        ) : editing ? (
          <SheetEditor
            table={editing.table}
            onChange={(table) => setEditing((e) => e && { ...e, table })}
            matches={cellMatches}
            current={at(find, cellMatches.length)}
          />
        ) : shown && "sheets" in shown ? (
          <SheetView sheets={shown.sheets} />
        ) : shown && "word" in shown ? (
          <WordView html={shown.word} />
        ) : shown && "image" in shown ? (
          <div className="min-h-0 flex-1 overflow-auto p-4">
            <img className="max-w-full rounded-md" src={shown.image} alt={name} data-testid="file-image" />
          </div>
        ) : shown && preview && markdown ? (
          <div className="min-h-0 flex-1 overflow-auto" data-testid="file-markdown">
            <Markdown
              text={text ?? ""}
              className={book ? "markdown-book px-8 py-10" : "max-w-3xl px-6 py-4"}
            />
          </div>
        ) : shown ? (
          <FileText
            text={text ?? ""}
            path={path}
            changes={shownChanges}
            matches={matches}
            current={at(find, matches.length)}
            onChange={typing ? (v) => edit(eol === "\r\n" ? v.replace(/\n/g, "\r\n") : v) : undefined}
          />
        ) : (
          <PreviewLoading />
        )}
      </div>
    </div>
  );
}

/**
 * The one line ending `text` can be typed in with: "\n", or "\r\n" when every
 * line has it. Null for mixed endings or a lone "\r", which a textarea would rewrite.
 */
export function lineEnding(text: string): "\n" | "\r\n" | null {
  if (/\r(?!\n)/.test(text)) return null;
  if (!text.includes("\r\n")) return "\n";
  return /(^|[^\r])\n/.test(text) ? null : "\r\n";
}

/**
 * Whether `path` opens as text that can be typed into, read as `content`:
 * not an image, table, document or rendered page, with one kind of line
 * ending and no bytes the Host could not decode. A read-only file shows as
 * read-only once open.
 */
export function typesInPlace(path: string, content: string): boolean {
  const kind = previewKind(path.slice(path.lastIndexOf("/") + 1));
  const text = kind === "text" || (kind === "html" && !isTauri());
  return text && !content.includes("\uFFFD") && lineEnding(content) !== null;
}

/** Lines changed against a base, by index in the text shown: added or changed, and where lines were removed. */
export interface LineChanges {
  added: ReadonlySet<number>;
  /** A removal sits before this line; the line count for one at the end. */
  removedBefore: ReadonlySet<number>;
}

/** The lines of `text`, without a final newline's empty line. */
function splitLines(text: string): string[] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split(/\r?\n/);
}

/**
 * `changes`, made for the text `from`, carried over to the text `to`: lines
 * kept before and after an edit keep their marks, and the lines in between
 * were typed, so they are changed.
 */
export function carryChanges(changes: LineChanges, from: string, to: string): LineChanges {
  if (from === to) return changes;
  const a = splitLines(from);
  const b = splitLines(to);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const shift = b.length - a.length;
  const added = new Set<number>();
  const removedBefore = new Set<number>();
  for (const i of changes.added) {
    if (i < head) added.add(i);
    else if (i >= a.length - tail) added.add(i + shift);
  }
  for (const i of changes.removedBefore) {
    if (i <= head) removedBefore.add(i);
    else if (i >= a.length - tail) removedBefore.add(i + shift);
  }
  for (let i = head; i < b.length - tail; i++) added.add(i);
  // Lines taken out with nothing typed in their place.
  if (head === b.length - tail && a.length > b.length) removedBefore.add(head);
  return { added, removedBefore };
}

/**
 * Text in numbered lines, colored by its language, with find's `matches`
 * marked and the `current` one scrolled to; `changes` tint changed lines and
 * mark removed ones. With `onChange` it is typed in: a textarea with clear
 * text lies over the lines, so colors and marks still show beneath the caret.
 */
export function FileText({
  text,
  path,
  matches = [],
  current = 0,
  changes,
  onChange,
}: {
  text: string;
  /** The file's path, which names its language. */
  path?: string;
  matches?: FindMatch[];
  current?: number;
  changes?: LineChanges;
  onChange?(text: string): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => {
    const out: { start: number; text: string }[] = [];
    const body = text.endsWith("\n") ? text.slice(0, -1) : text;
    const re = /\r?\n/g;
    let start = 0;
    for (let m = re.exec(body); m; m = re.exec(body)) {
      out.push({ start, text: body.slice(start, m.index) });
      start = m.index + m[0].length;
    }
    out.push({ start, text: body.slice(start) });
    return out;
  }, [text]);
  // Each line's matches, in order: lines and matches both run forward.
  const marks = useMemo(() => {
    const out = new Map<number, number[]>();
    let line = 0;
    matches.forEach((m, i) => {
      while (line + 1 < lines.length && lines[line + 1]!.start <= m.start) line++;
      out.set(line, [...(out.get(line) ?? []), i]);
    });
    return out;
  }, [matches, lines]);
  // Colored once typing settles, the whole file at once: meanwhile a line an
  // edit only moved keeps its colors, and one it changed draws plain.
  const colored = useSettled(text, COLOR_SETTLE_MS);
  const [tokens] = useHighlighted(
    useMemo(() => [splitLines(colored).join("\n")], [colored]),
    path ? languageFor(path) : null,
  );
  const colorsOf = useMemo(() => lineColorer(tokens), [tokens]);
  useEffect(() => {
    box.current?.querySelector("[data-current]")?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [matches, current]);
  // Set through the element, not as a child, so the text is in the page once.
  const area = useRef<HTMLTextAreaElement>(null);
  const typed = useMemo(() => (onChange ? text.replace(/\r\n/g, "\n") : ""), [onChange, text]);
  const filled = useRef(false);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || el.value === typed) return;
    // The first fill is the file as read: nothing to undo back to.
    if (!filled.current) {
      el.value = typed;
      filled.current = true;
      return;
    }
    replaceOutside(el, typed);
  }, [typed]);
  // A removal draws as a red rule at the top of the line after it, which never moves a line.
  const removed = (i: number) => changes?.removedBefore.has(i) && "shadow-[inset_0_2px_0_var(--destructive)]";
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-auto" data-testid="file-content">
      <div className="flex min-w-max font-mono text-xs leading-5">
        <div className="text-muted-foreground border-r text-right select-none" aria-hidden>
          {lines.map((_, i) => (
            <div key={i} className={cn("px-2", changes?.added.has(i) && "bg-add text-done", removed(i))}>
              {i + 1}
            </div>
          ))}
          {changes?.removedBefore.has(lines.length) && <div className={cn("h-0", removed(lines.length))} />}
        </div>
        <div className="grid flex-1">
          {/* One more line under the text, for the caret after a final newline. */}
          <div className={cn("col-start-1 row-start-1 whitespace-pre", onChange && "pb-5")}>
            {lines.map((line, i) => {
              const colors = marks.has(i) ? null : colorsOf(i, line.text);
              return (
                <FileLine
                  key={i}
                  text={line.text}
                  colors={colors}
                  className={cn("px-3", changes?.added.has(i) && "bg-add", removed(i))}
                >
                  {marks.has(i) ? <Marked line={line} matches={matches} at={marks.get(i)!} current={current} /> : null}
                </FileLine>
              );
            })}
          </div>
          {onChange && (
            <textarea
              className="caret-foreground col-start-1 row-start-1 resize-none overflow-hidden bg-transparent px-3 font-mono text-xs leading-5 whitespace-pre text-transparent outline-none"
              ref={area}
              aria-label="File text"
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                // Tab types a tab, as in an editor, rather than leaving the file.
                if (e.key !== "Tab" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
                e.preventDefault();
                document.execCommand("insertText", false, "\t");
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** How long typing pauses before the file is colored again. */
const COLOR_SETTLE_MS = 300;

/** `value` once it has stayed the same for `ms`; the first value at once. */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Each line's colors from a coloring of the file: the line at its index,
 * else (it moved since) a colored line with the same text; null for one
 * typed since.
 */
export function lineColorer(tokens: ThemedToken[][] | null): (i: number, line: string) => ThemedToken[] | null {
  const textOf = (t: ThemedToken[]) => t.map((x) => x.content).join("");
  let byText: Map<string, ThemedToken[]> | null = null;
  return (i, line) => {
    const at = tokens?.[i];
    if (!tokens) return null;
    if (at && textOf(at) === line) return at;
    if (!byText) {
      byText = new Map();
      for (const t of tokens) if (!byText.has(textOf(t))) byText.set(textOf(t), t);
    }
    return byText.get(line) ?? null;
  };
}

/** One line of a file; redrawn only when its text, colors or look change. Matches draw as `children`. */
const FileLine = memo(function FileLine({
  text,
  colors,
  className,
  children,
}: {
  text: string;
  colors: ThemedToken[] | null;
  className: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={className} data-line>
      {children ?? (colors && text ? <TokenLine tokens={colors} /> : text || " ")}
    </div>
  );
});

/** The one span `before` and `after` differ in: where it starts and ends in `before`, and what replaces it. */
export function textChange(before: string, after: string): { start: number; end: number; text: string } | null {
  if (before === after) return null;
  let start = 0;
  const most = Math.min(before.length, after.length);
  while (start < most && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < most - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}

/**
 * Put `next` in the textarea after a change made outside it (replace, or the
 * file changing on disk): only the span that differs is replaced, so the
 * caret stays where it was. Through the editing commands where the textarea
 * can take focus, so ⌘Z undoes it as it does typing.
 */
function replaceOutside(el: HTMLTextAreaElement, next: string) {
  const before = el.value;
  const change = textChange(before, next);
  if (!change) return;
  const { selectionStart: from, selectionEnd: to } = el;
  const delta = change.text.length - (change.end - change.start);
  const shift = (at: number) => (at <= change.start ? at : at >= change.end ? at + delta : change.start + change.text.length);
  const back = document.activeElement;
  el.focus({ preventScroll: true });
  let done = false;
  // Only into this textarea: a hidden tab cannot take focus, and the command would type elsewhere.
  if (document.activeElement === el) {
    el.setSelectionRange(change.start, change.end);
    done = document.execCommand?.(change.text ? "insertText" : "delete", false, change.text) && el.value === next;
  }
  if (!done) {
    if (el.value !== before) el.value = before;
    el.setRangeText(change.text, change.start, change.end);
  }
  el.setSelectionRange(shift(from), shift(to));
  if (back instanceof HTMLElement && back !== el) back.focus({ preventScroll: true });
}

/** One line split around its matches (`at`, indexes into `matches`). */
function Marked({ line, matches, at, current }: { line: { start: number; text: string }; matches: FindMatch[]; at: number[]; current: number }) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const i of at) {
    const m = matches[i]!;
    const start = m.start - line.start;
    const end = Math.min(m.end - line.start, line.text.length);
    parts.push(line.text.slice(from, start));
    parts.push(
      <mark key={i} className={cn("text-foreground rounded-xs", i === current ? "bg-brand/40" : "bg-brand-halo")} data-current={i === current || undefined}>
        {line.text.slice(start, end)}
      </mark>,
    );
    from = end;
  }
  parts.push(line.text.slice(from));
  return <>{parts}</>;
}
