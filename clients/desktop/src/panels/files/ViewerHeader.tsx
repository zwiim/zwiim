// The row over a file: its path, how it is shown, and what can be done with it.

import { Columns2, Loader2, Pencil, Search, WrapText } from "lucide-react";
import type { DiffFile } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { CHANGES_LABEL, SIDE_BY_SIDE, WRAP_LINES } from "@/constants";
import { rememberCodeWrap, rememberDiffLayout } from "@/lib/prefs";
import { Breadcrumbs, ChangeChip, EditingPill, ViewerMenu, type ViewerActions } from "./ViewerParts";

const LETTER: Record<DiffFile["change"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

/** One way of showing the file, and choosing another. */
interface Choice<T> {
  value: T;
  onChange(value: T): void;
}

/** What is null is not offered. */
export function ViewerHeader({
  path,
  onReveal,
  actions,
  editing,
  changed,
  view,
  code,
  canType,
  page,
  markdown,
  zoom,
  wrap,
  sideBySide,
  onFind,
  save,
  onEdit,
  loading,
  opening,
  menu,
}: {
  path: string;
  onReveal?(path: string): void;
  /** More buttons, before the file's own. */
  actions?: React.ReactNode;
  /** Typing is a mode that is on. */
  editing: boolean;
  /** How the file differs from its base. */
  changed: DiffFile | null;
  /** The file, or its changes. */
  view: Choice<"file" | "changes"> | null;
  /** In the Editor. */
  code: boolean;
  canType: boolean;
  /** An HTML page, or its source. */
  page: Choice<"rendered" | "source"> | null;
  markdown: Choice<"preview" | "source" | "split"> | null;
  /** An image at its own size (`actual`), or fitted. */
  zoom: Choice<"fit" | "actual"> | null;
  /** Whether long lines wrap. */
  wrap: boolean | null;
  /** Whether both sides of a comparison are asked for; `narrow`: there is no room for two. */
  sideBySide: { on: boolean; narrow: boolean } | null;
  onFind: (() => void) | null;
  save: { dirty: boolean; saving: boolean; onSave(): void; onRevert(): void } | null;
  onEdit: (() => void) | null;
  loading: boolean;
  /** It is on its way to its own app. */
  opening: boolean;
  menu: ViewerActions;
}) {
  const two = !!sideBySide?.on && !sideBySide.narrow;
  return (
    <div className="@container/file flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs">
      <Breadcrumbs path={path} onReveal={onReveal} />
      {editing && <EditingPill />}
      <span className="flex-1" />
      {actions}
      {changed && <ChangeChip letter={LETTER[changed.change]} additions={changed.additions} deletions={changed.deletions} />}
      {view && (
        <SegmentedControl
          label="Show"
          {...view}
          options={
            code
              ? [
                  { value: "changes" as const, label: CHANGES_LABEL },
                  { value: "file" as const, label: canType ? "Edit" : "File" },
                ]
              : [
                  { value: "file" as const, label: "File" },
                  { value: "changes" as const, label: CHANGES_LABEL },
                ]
          }
        />
      )}
      {page && (
        <SegmentedControl
          label="Show"
          {...page}
          options={[
            { value: "rendered" as const, label: "Rendered" },
            { value: "source" as const, label: "Source" },
          ]}
        />
      )}
      {markdown && (
        <SegmentedControl
          label="Markdown"
          {...markdown}
          options={[
            { value: "preview" as const, label: "Preview" },
            { value: "source" as const, label: "Source" },
            { value: "split" as const, label: "Split" },
          ]}
        />
      )}
      {zoom && (
        <SegmentedControl
          label="Zoom"
          {...zoom}
          options={[
            { value: "fit" as const, label: "Fit" },
            { value: "actual" as const, label: "100%" },
          ]}
        />
      )}
      {wrap !== null && (
        <Tooltip content={WRAP_LINES}>
          <Button size="icon-sm" variant={wrap ? "secondary" : "ghost"} aria-label={WRAP_LINES} aria-pressed={wrap} onClick={() => rememberCodeWrap(!wrap)}>
            <WrapText />
          </Button>
        </Tooltip>
      )}
      {sideBySide && (
        <Tooltip content={sideBySide.narrow ? "Needs a wider code area" : SIDE_BY_SIDE}>
          <Button
            size="icon-sm"
            variant={two ? "secondary" : "ghost"}
            aria-label={SIDE_BY_SIDE}
            aria-pressed={two}
            aria-disabled={sideBySide.narrow || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => !sideBySide.narrow && rememberDiffLayout(sideBySide.on ? "unified" : "split")}
          >
            <Columns2 />
          </Button>
        </Tooltip>
      )}
      {onFind && (
        <Tooltip content="Find and replace">
          <Button size="icon-sm" variant="ghost" aria-label="Find" onClick={onFind}>
            <Search />
          </Button>
        </Tooltip>
      )}
      {save && (
        <>
          <Button size="xs" variant="ghost" onClick={save.onRevert} disabled={save.saving}>
            {save.dirty ? "Revert" : "Done"}
          </Button>
          <Button size="xs" variant="brand" aria-label="Save" onClick={save.onSave} disabled={!save.dirty || save.saving}>
            {save.saving && <Loader2 className="animate-spin" />} Save <Kbd keys="Mod+S" />
          </Button>
        </>
      )}
      {onEdit && (
        <Tooltip content="Edit (double-click the text, or ⌘E)">
          <Button size="xs" variant="ghost" onClick={onEdit} disabled={loading}>
            <Pencil /> Edit
          </Button>
        </Tooltip>
      )}
      <ViewerMenu opening={opening} actions={menu} />
    </div>
  );
}
