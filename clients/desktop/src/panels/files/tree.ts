// The Files list as rows: the folders loaded so far, folded where a folder
// holds only a folder, and what Git says changed. Pure, so the list and its
// keyboard moves read the same rows.

import type { DiffFile, FileTreeNode } from "@zwiim/sdk";

/** A folder's listing: loaded, or why it could not be. */
export type Listing = { nodes: FileTreeNode[] } | { error: string; missing?: boolean };

/** A change's letter, as the Git tab writes it. */
export type ChangeLetter = "A" | "M" | "D";

// Files never asks for renames; a renamed file would read as modified.
const LETTER: Record<DiffFile["change"], ChangeLetter> = { added: "A", modified: "M", deleted: "D", renamed: "M" };

/** What each letter says, and its color (only additions and deletions carry one, as in the Git tab). */
export const CHANGE: Record<ChangeLetter, { label: string; className: string }> = {
  A: { label: "Added", className: "text-done" },
  M: { label: "Modified", className: "text-foreground" },
  D: { label: "Deleted", className: "text-destructive" },
};

export type Row =
  | {
      kind: "file";
      path: string;
      name: string;
      depth: number;
      ignored: boolean;
      /** The folder row it sits under; `""` at the top. */
      parent: string;
    }
  | {
      kind: "dir";
      /** The last folder of the row's chain: what it lists, renames and deletes. */
      path: string;
      /** The first folder of the chain: what closing it closes. */
      top: string;
      /** `a / b` for a chain. */
      label: string;
      name: string;
      depth: number;
      open: boolean;
      ignored: boolean;
      symlink: boolean;
      parent: string;
    }
  | { kind: "note"; key: string; depth: number; path: string; note: "loading" | "empty" | "error" | "missing"; error?: string };

/** A folder holding only a folder (not a link: one to a folder above would open forever). */
export function onlyFolder(listing: Listing | undefined): FileTreeNode | null {
  const only = listing && !("error" in listing) && listing.nodes.length === 1 ? listing.nodes[0]! : null;
  return only?.kind === "dir" && !only.symlink ? only : null;
}

/** Every row shown, top to bottom: open folders' contents follow their row. */
export function treeRows(listings: Record<string, Listing>, open: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (path: string, depth: number, parent: string) => {
    const listing = listings[path];
    if (!listing) return void rows.push({ kind: "note", key: `${path}:loading`, depth, path, note: "loading" });
    if ("error" in listing) {
      const note = listing.missing ? "missing" : "error";
      return void rows.push({ kind: "note", key: `${path}:${note}`, depth, path, note, error: listing.error });
    }
    if (listing.nodes.length === 0) return void rows.push({ kind: "note", key: `${path}:empty`, depth, path, note: "empty" });
    for (const n of listing.nodes) {
      if (n.kind === "file") {
        rows.push({ kind: "file", path: n.path, name: n.name, depth, ignored: !!n.ignored, parent });
        continue;
      }
      const chain: FileTreeNode[] = [n];
      for (let at: FileTreeNode = n; open.has(at.path); ) {
        const next = onlyFolder(listings[at.path]);
        if (!next) break;
        chain.push((at = next));
      }
      const last = chain[chain.length - 1]!;
      const expanded = open.has(last.path);
      rows.push({
        kind: "dir",
        path: last.path,
        top: n.path,
        label: chain.map((c) => c.name).join(" / "),
        name: last.name,
        depth,
        open: expanded,
        ignored: chain.some((c) => !!c.ignored),
        symlink: last.kind === "dir" && !!last.symlink,
        parent,
      });
      if (expanded) walk(last.path, depth + 1, last.path);
    }
  };
  walk("", 0, "");
  return rows;
}

/** Each changed path's letter. */
export function changeLetters(files: readonly DiffFile[]): Map<string, ChangeLetter> {
  return new Map(files.map((f) => [f.path, LETTER[f.change]]));
}

/** Every folder that holds a change, at any depth. */
export function changedFolders(letters: ReadonlyMap<string, ChangeLetter>): Set<string> {
  const out = new Set<string>();
  for (const path of letters.keys()) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) out.add(path.slice(0, i));
  }
  return out;
}

/** The changed files under their folders, as rows: a folder row, then its files. */
export function changedRows(files: readonly DiffFile[]): Row[] {
  const byFolder = new Map<string, DiffFile[]>();
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const folder = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), f]);
  }
  const rows: Row[] = [];
  // Top-level files first, then each folder.
  const folders = [...byFolder.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
  for (const folder of folders) {
    if (folder) {
      rows.push({
        kind: "dir",
        path: folder,
        top: folder,
        label: folder.split("/").join(" / "),
        name: folder.slice(folder.lastIndexOf("/") + 1),
        depth: 0,
        open: true,
        ignored: false,
        symlink: false,
        parent: "",
      });
    }
    for (const f of byFolder.get(folder)!) {
      const name = f.path.slice(f.path.lastIndexOf("/") + 1);
      rows.push({ kind: "file", path: f.path, name, depth: folder ? 1 : 0, ignored: false, parent: folder });
    }
  }
  return rows;
}

/** `path`'s folder, `""` at the top. */
export function folderOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/** `path` after `from` was renamed to `to`: itself, or something inside it. Null when unaffected. */
export function movedPath(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : null;
}

/** Where `query` first sits in `text`, ignoring case; null when it doesn't. */
export function matchAt(text: string, query: string): { start: number; end: number } | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const start = text.toLowerCase().indexOf(q);
  return start === -1 ? null : { start, end: start + q.length };
}
