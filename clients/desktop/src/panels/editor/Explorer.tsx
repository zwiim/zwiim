import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ChevronDown, Ellipsis } from "lucide-react";
import type { DiffRequest, WorkspaceInfo } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { popupOpen, useDrawer } from "@/components/ui/drawer";
import { Menu, MenuItem } from "@/components/ui/menu";
import { CHANGES_LABEL, EXPLORER_LABEL, EXPLORER_PANE } from "@/constants";
import type { ExplorerSection } from "@/lib/prefs";
import { EXPLORER } from "@/lib/shell";
import { cn, plural } from "@/lib/utils";
import type { OpenAt, OpenDoc } from "../center/tabs";
import { DiffPanel } from "../DiffPanel";
import { FilesPanel } from "../FilesPanel";
import { focusArea } from "./areas";
import { ColumnEdge } from "./ColumnEdge";
import type { Tool } from "./EditorRail";
import { ReviewList } from "./review/ReviewList";
import type { Review } from "./review/store";
import { ALL_CHANGES, TO_REVIEW } from "./review/words";
import { SearchPane } from "./SearchPane";

/** How the Explorer asks for a file: in its changes, or at a line. */
export interface OpenFrom {
  diff?: DiffRequest;
  view?: "changes";
  line?: number;
  change?: OpenAt["change"];
}

// How tall the changes are for `n` files: their rows and what stands over them, up to a share of the column.
const HEADING = 32;
const ROW = 28;
/** Over every change: the scope's bar and the summary. */
const OVER_ALL = 76;
const changesHeight = (n: number | null, all: boolean) =>
  HEADING + (n === null ? 6 * ROW : Math.max(n, all ? 4 : 1) * ROW) + (all ? OVER_ALL : 0) + 8;

/** What takes the focus of a list that was asked for, best first. */
const FIRST = ['[data-row][tabindex="0"]', "[data-row]", "input", "button"];

/** One of the column's two lists, under a heading that folds it. Folded it stays mounted, so its scroll and its count go on. */
function Section({
  id,
  title,
  count = null,
  folded,
  onFold,
  actions,
  className,
  style,
  ref,
  children,
}: {
  id: ExplorerSection;
  title: string;
  count?: number | null;
  folded: boolean;
  onFold(folded: boolean): void;
  actions?: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  const body = useId();
  return (
    <section ref={ref} data-explorer-section={id} aria-label={title} className={cn("flex min-h-0 flex-col", folded ? "flex-none" : className)} style={folded ? undefined : style}>
      <div className="flex h-8 shrink-0 items-center gap-1 pr-1.5 pl-1">
        <h2 className="min-w-0 flex-1">
          <button
            type="button"
            className="hover:bg-sidebar-accent flex h-7 w-full items-center gap-1 rounded-control px-1 text-left text-xs font-semibold transition-colors"
            aria-expanded={!folded}
            aria-controls={body}
            onClick={() => onFold(!folded)}
          >
            <ChevronDown className={cn("text-muted-foreground size-3.5 shrink-0", folded && "-rotate-90")} aria-hidden />
            <span className="truncate">{title}</span>
            {!!count && (
              <span className="text-muted-foreground ml-1 tabular-nums">
                <span aria-hidden>{count}</span>
                <span className="sr-only">, {plural(count, "file", "files")}</span>
              </span>
            )}
          </button>
        </h2>
        {!folded && actions}
      </div>
      <div id={body} className={folded ? "hidden" : "relative min-h-0 flex-1"} hidden={folded}>
        {children}
      </div>
    </section>
  );
}

/**
 * The Editor's side pane: the worktree's files over its changes, or a search in the files, as the rail picks. A column beside
 * the code, or in a narrow window a drawer over it. Its panes stay mounted while it is folded, so the rail's count goes on.
 */
export function Explorer({
  workspace,
  tool,
  mode,
  shown,
  width,
  maxWidth,
  onWidth,
  searchAsk,
  folded,
  onFold,
  ask,
  showing,
  reveal,
  onOpen,
  onUnviewed,
  review,
  onAddToChat,
  onMoved,
  onClose,
}: {
  workspace: WorkspaceInfo;
  tool: Tool;
  mode: "docked" | "drawer";
  shown: boolean;
  width: number;
  /** The widest its edge takes it. */
  maxWidth: number;
  onWidth(width: number): void;
  /** Each new number puts focus in the search box. */
  searchAsk: number;
  folded: Record<ExplorerSection, boolean>;
  onFold(section: ExplorerSection, folded: boolean): void;
  /** A list that was asked for takes the focus; a new `n` asks again. */
  ask: { section: ExplorerSection; n: number } | null;
  /** The file in the code area, to mark in the lists. */
  showing: OpenDoc | null;
  /** A path to show in Files; a new `n` shows it again. */
  reveal: { path: string; n: number } | null;
  onOpen(path: string, from?: OpenFrom): void;
  /** Changed files not marked viewed; null while not known. */
  onUnviewed(n: number | null): void;
  /** What is left to keep or undo; null on a Host without it, where files are marked viewed instead. */
  review: Review | null;
  onAddToChat?(path: string): void;
  onMoved(from: string, to: string): void;
  /** Close it, as a drawer. */
  onClose(): void;
}) {
  const docked = mode === "docked";
  const [searched, setSearched] = useState(tool === "search");
  useEffect(() => setSearched((s) => s || tool === "search"), [tool]);
  const sheet = useDrawer({ open: shown, enabled: !docked, side: "left", width, label: EXPLORER_LABEL, onClose });
  // Folded, or left without its column, with focus in it: the rail that shows it again takes the focus.
  useLayoutEffect(() => {
    if (!shown && sheet.ref.current?.contains(document.activeElement)) focusArea("rail");
  }, [shown, docked, sheet.ref]);
  // Two lists of the same files, one at a time: what is left to keep or undo, or every change. With nothing left there is
  // only the second; when something comes, it shows, unless the person is in the other list.
  const left = review?.files?.length ?? 0;
  const [all, setAll] = useState(false);
  const every = useRef<HTMLDivElement>(null);
  const some = left > 0;
  // Before it is painted: a list that hides drops the focus in it.
  useLayoutEffect(() => setAll(some && !!every.current?.contains(document.activeElement)), [some]);
  const toReview = some && !all;
  const [changed, setChanged] = useState<number | null>(null);
  const counted = useCallback((c: { count: number } | null) => setChanged(c && c.count), []);

  const files = useRef<HTMLElement>(null);
  const changes = useRef<HTMLElement>(null);
  // The last file decided on takes its row, and the focus, with it: the heading, which now counts none, has it next.
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (hadFocus.current && (!at || at === document.body)) changes.current?.querySelector<HTMLElement>("h2 button")?.focus();
    hadFocus.current = false;
  }, [left]);
  const asked = useRef(ask?.n ?? 0);
  useEffect(() => {
    if (!ask || ask.n === asked.current) return;
    asked.current = ask.n;
    const list = (ask.section === "files" ? files : changes).current;
    for (const selector of FIRST) {
      const to = [...(list?.querySelectorAll<HTMLElement>(`[id] ${selector}`) ?? [])].find((el) => !el.closest(".invisible, [hidden]"));
      if (to) return to.focus();
    }
    list?.querySelector<HTMLElement>("h2 button")?.focus();
  }, [ask]);

  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const pane = (t: Tool, children: ReactNode) => (
    <div className={cn("absolute inset-0", tool !== t && "invisible")} aria-hidden={tool !== t || undefined}>
      {children}
    </div>
  );
  return (
    <>
      {sheet.scrim}
      <aside
        ref={sheet.ref}
        aria-label={EXPLORER_LABEL}
        {...sheet.props}
        id={EXPLORER_PANE}
        data-editor-area="explorer"
        className={cn(
          "bg-sidebar border-sidebar-border",
          docked ? (shown ? "relative shrink-0 border-r" : "hidden") : sheet.props.className,
        )}
        style={docked ? { width } : sheet.props.style}
        {...(docked && !shown ? { hidden: true } : {})}
        // Beside the code, Esc is the way back to it; a drawer's Esc closes the drawer.
        {...(docked && {
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            if (!e.currentTarget.contains(e.target as Node) || popupOpen(e.currentTarget)) return;
            e.preventDefault();
            focusArea("code");
          },
        })}
      >
        <div className={cn("absolute inset-0", docked && "animate-fade-in")}>
          {pane(
            "explorer",
            <div className="flex h-full flex-col">
              <Section ref={files} id="files" title="Files" folded={folded.files} onFold={(on) => onFold("files", on)} className="min-h-30 flex-1">
                <FilesPanel
                  workspaceId={workspace.workspace_id}
                  isGitRepo={workspace.is_git_repo}
                  selected={showing?.path ?? null}
                  onOpen={(path) => onOpen(path)}
                  onAddToChat={onAddToChat}
                  onMoved={onMoved}
                  reveal={reveal}
                  place="editor"
                  active={shown && tool === "explorer" && !folded.files}
                />
              </Section>
              <div className="border-sidebar-border shrink-0 border-t" />
              <Section
                ref={changes}
                id="changes"
                title={toReview ? TO_REVIEW : CHANGES_LABEL}
                count={toReview ? left : changed}
                folded={folded.changes}
                onFold={(on) => onFold("changes", on)}
                // Alone in the column it has all of it.
                className={folded.files ? "flex-1" : "flex-none"}
                style={folded.files ? undefined : { height: changesHeight(toReview ? left : changed, !toReview), maxHeight: "45%" }}
                actions={
                  some && (
                    <div className="relative flex">
                      <Button ref={more} size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label="Which changes" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
                        <Ellipsis />
                      </Button>
                      <Menu open={menu} anchor={more} onClose={() => setMenu(false)} side={folded.files ? "bottom" : "top"} align="end" className="w-max" label="Which changes">
                        <MenuItem checked={!all} onSelect={() => setAll(false)}>
                          {`${TO_REVIEW} ${left}`}
                        </MenuItem>
                        <MenuItem checked={all} onSelect={() => setAll(true)}>
                          {ALL_CHANGES}
                        </MenuItem>
                      </Menu>
                    </div>
                  )
                }
              >
                <div
                  className="absolute inset-0"
                  onFocus={() => (hadFocus.current = true)}
                  onBlur={(e) => e.relatedTarget && (hadFocus.current = false)}
                >
                  {toReview && <ReviewList review={review!} showing={showing?.path ?? null} onOpen={(path) => onOpen(path, { view: "changes" })} />}
                  <div ref={every} className={cn("absolute inset-0", toReview && "invisible")} aria-hidden={toReview || undefined}>
                    <DiffPanel
                      workspace={workspace}
                      place="editor"
                      active={shown && tool === "explorer" && !folded.changes && !toReview}
                      showing={showing?.path ?? null}
                      reviewing={!!review}
                      onCount={counted}
                      onUnviewed={onUnviewed}
                      onOpenFile={(path, diff) => onOpen(path, { diff, view: "changes" })}
                    />
                  </div>
                </div>
              </Section>
            </div>,
          )}
          {searched &&
            pane("search", <SearchPane workspaceId={workspace.workspace_id} ask={searchAsk} onOpen={(path, line) => onOpen(path, { line })} />)}
        </div>
        {docked && (
          <ColumnEdge
            label="Resize Explorer"
            className="absolute top-0 -right-1 z-20 h-full"
            grows="right"
            value={width}
            min={EXPLORER.min}
            max={maxWidth}
            onChange={onWidth}
          />
        )}
      </aside>
    </>
  );
}
