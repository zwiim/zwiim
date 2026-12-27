// The ⌘/ sheet (spec 5.5, mockup v24): every shortcut in the table, in three
// columns of sections, searchable, with what a focused terminal or page does
// instead.

import { useState } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { formatShortcut } from "@/lib/platform";
import { hint, SHORTCUTS, type Shortcut, type ShortcutGroup } from "@/lib/shortcuts";

/** The sections, column by column. */
export const SHEET_COLUMNS: readonly (readonly ShortcutGroup[])[] = [
  ["Anywhere", "Sessions and worktrees"],
  ["Composer", "Diff", "Editor"],
  ["Panels", "Terminal"],
];

/** One row of the sheet: a shortcut, or the nine tab keys as one. */
export interface SheetRow {
  key: string;
  label: string;
  note?: string;
  /** Each combo shown, in the table's words (`Mod+1`), or already shown (`⌘1–9`). */
  keys: string[];
}

/** The rows of a section that `query` finds (in its label, keys, note or section), in table order. */
export function sheetRows(group: ShortcutGroup, query: string, all: readonly Shortcut[] = SHORTCUTS): SheetRow[] {
  const q = query.trim().toLowerCase();
  const rows: SheetRow[] = [];
  for (const s of all) {
    if (s.group !== group || /^tab-[2-9]$/.test(s.id)) continue;
    rows.push(
      s.id === "tab-1"
        ? { key: "tabs", label: "Go to tab 1–9", keys: [`${formatShortcut("Mod+1")}–9`] }
        : { key: s.id, label: s.label, note: s.note, keys: [s.combo] },
    );
  }
  if (!q) return rows;
  return rows.filter((r) =>
    [r.label, r.note ?? "", group, ...r.keys.map((k) => formatShortcut(k))].join(" ").toLowerCase().includes(q),
  );
}

export function ShortcutSheet({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState("");
  const columns = SHEET_COLUMNS.map((groups) =>
    groups.map((g) => ({ group: g, rows: sheetRows(g, query) })).filter((s) => s.rows.length > 0),
  );
  const none = columns.every((c) => c.length === 0);
  return (
    <Dialog aria-label="Keyboard shortcuts" className="max-w-sheet h-full max-h-190 overflow-hidden" onClose={onClose}>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b pr-2.5 pl-5">
        <h2 className="text-base font-semibold">Keyboard shortcuts</h2>
        <label className="border-input bg-background ml-auto flex h-8 w-64 items-center gap-2 rounded-control border px-2.5">
          <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          <input
            autoFocus
            className="text-ui placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent outline-none"
            placeholder="Search shortcuts"
            aria-label="Search shortcuts"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-3 content-start gap-x-7 overflow-y-auto px-5 pt-2 pb-5">
        {none ? (
          <p className="text-muted-foreground col-span-3 pt-4 text-ui">{`No shortcut matches “${query.trim()}”.`}</p>
        ) : (
          columns.map((sections, i) => (
            <div key={i}>
              {sections.map(({ group, rows }) => (
                <section key={group} className="pt-3.5" aria-label={group}>
                  <h3 className="text-muted-foreground mb-1 text-2xs font-semibold">{group}</h3>
                  {rows.map((r) => (
                    <div key={r.key} className="text-ui flex min-h-7.5 items-center gap-3 border-b border-border/60">
                      <span className="min-w-0 flex-1">
                        {r.label}
                        {r.note && <em className="text-muted-foreground ml-2 text-2xs not-italic">{r.note}</em>}
                      </span>
                      <span className="flex shrink-0 gap-1">
                        {r.keys.map((k) => (
                          <Kbd key={k} keys={k} />
                        ))}
                      </span>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          ))
        )}
      </div>
      <p className="bg-sidebar text-muted-foreground flex h-10 shrink-0 items-center border-t px-5 text-xs">
        {`Shortcuts follow focus: in the terminal ${hint("terminal-clear")} clears it; in a browser page ${hint("new-chat")}, ${hint("close-tab")} and ${hint("open-file")} act on the page.`}
      </p>
    </Dialog>
  );
}
