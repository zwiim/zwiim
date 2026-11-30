import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch, GitPullRequest, Search } from "lucide-react";
import type { OpenPullRequest, WorktreeBases } from "@zwiim/sdk";
import { SegmentedControl } from "@/components/ui/segmented";
import { errorMessage, useController } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { relativeTime } from "./git/status";

/** Where a new worktree starts: a branch from `git.branches`, or an open pull request's branch. */
export type WorktreeBase = { kind: "branch"; name: string } | { kind: "pr"; number: number; head: string };

/** A branch row: its name, when it last moved, and whether it is the default. */
export type BranchRow = { name: string; when: string | null; isDefault: boolean };

/** Remote then local branches, each newest first (undated last, by name), the default tagged. */
export function orderedBranches(bases: WorktreeBases, now = Date.now()): { remote: BranchRow[]; local: BranchRow[] } {
  const at = (name: string) => {
    const t = Date.parse(bases.committed_at?.[name] ?? "");
    return Number.isNaN(t) ? null : t;
  };
  const rows = (names: string[]) =>
    [...names]
      .sort((a, b) => (at(b) ?? -Infinity) - (at(a) ?? -Infinity) || a.localeCompare(b))
      .map((name) => {
        const t = at(name);
        return { name, when: t === null ? null : relativeTime(new Date(t).toISOString(), now), isDefault: name === bases.default };
      });
  return { remote: rows(bases.remote), local: rows(bases.local) };
}

/** The chip's words for a base: the branch, `#12 head` for a pull request, `HEAD` for none. */
export function baseText(base: WorktreeBase | null): string {
  if (!base) return "HEAD";
  return base.kind === "branch" ? base.name : `#${base.number} ${base.head}`;
}

type Option =
  | { kind: "caption"; text: string }
  | { kind: "branch"; row: BranchRow }
  | { kind: "pr"; pr: OpenPullRequest };

/**
 * The base chip in the New worktree header and its picker: Branches (remote and local, newest first, the
 * default tagged) and, where the Host can start from one, Pull requests. Typing filters; the arrows move;
 * Enter picks; Escape closes back to the chip.
 */
export function BasePicker({
  repo,
  bases,
  value,
  prs: canPr,
  disabled,
  onChange,
}: {
  repo: string;
  bases: WorktreeBases | null;
  value: WorktreeBase | null;
  /** The Host can start a worktree from a pull request. */
  prs: boolean;
  disabled: boolean;
  onChange(base: WorktreeBase): void;
}) {
  const controller = useController();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"branches" | "prs">("branches");
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [prs, setPrs] = useState<OpenPullRequest[] | null>(null);
  const [prError, setPrError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // Pull requests load the first time their tab shows, once per repository.
  useEffect(() => {
    setPrs(null);
    setPrError(null);
  }, [repo]);
  useEffect(() => {
    if (!open || tab !== "prs" || prs !== null || prError !== null) return;
    let live = true;
    controller.client.request("git.prs", { workspace_id: repo }).then(
      (r) => live && setPrs(r.pull_requests),
      (e: unknown) => live && setPrError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [controller, repo, open, tab, prs, prError]);

  const q = query.trim().toLowerCase();
  const hit = (s: string) => s.toLowerCase().includes(q);
  const options: Option[] = [];
  if (tab === "branches" && bases) {
    const { remote, local } = orderedBranches(bases);
    for (const [caption, rows] of [
      ["Remote", remote],
      ["Local", local],
    ] as const) {
      const shown = rows.filter((r) => hit(r.name));
      if (shown.length === 0) continue;
      options.push({ kind: "caption", text: caption }, ...shown.map((row) => ({ kind: "branch" as const, row })));
    }
  } else if (tab === "prs" && prs) {
    for (const pr of prs) if (hit(`#${pr.number} ${pr.title} ${pr.head}`)) options.push({ kind: "pr", pr });
  }
  const picks = options.flatMap((o, i) => (o.kind === "caption" || (o.kind === "pr" && o.pr.fork) ? [] : [i]));
  const active = picks.includes(at) ? at : (picks[0] ?? -1);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  // The chosen row starts active when the picker opens or the tab changes.
  useEffect(() => {
    if (!open) return;
    const chosen = options.findIndex((o) =>
      o.kind === "branch"
        ? value?.kind === "branch" && o.row.name === value.name
        : o.kind === "pr" && value?.kind === "pr" && o.pr.number === value.number,
    );
    setAt(chosen >= 0 ? chosen : (picks[0] ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, prs]);

  useEffect(() => {
    root.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function close() {
    setOpen(false);
    chip.current?.focus();
  }

  function pick(o: Option | undefined) {
    if (!o || o.kind === "caption") return;
    if (o.kind === "branch") onChange({ kind: "branch", name: o.row.name });
    else if (!o.pr.fork) onChange({ kind: "pr", number: o.pr.number, head: o.pr.head });
    else return;
    close();
  }

  const move = (by: 1 | -1) => {
    if (picks.length === 0) return;
    const i = picks.indexOf(active);
    setAt(picks[(i + by + picks.length) % picks.length]!);
  };

  return (
    <div ref={root} className="relative min-w-0">
      <button
        ref={chip}
        type="button"
        className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring/50 flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-sm transition-colors outline-none focus-visible:ring-2 disabled:opacity-60 disabled:hover:bg-transparent"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Start from: ${bases === null ? "loading" : baseText(value)}`}
        title="What the worktree starts from"
        disabled={disabled || bases === null}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {value?.kind === "pr" ? <GitPullRequest className="size-3.5 shrink-0" /> : <GitBranch className="size-3.5 shrink-0" />}
        <span className="truncate font-mono text-xs">{bases === null ? "…" : baseText(value)}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      {open && (
        <div
          className="bg-popover text-foreground shadow-pop animate-popover-in absolute top-full left-0 z-20 mt-1 flex w-80 origin-top-left flex-col rounded-xl border"
          role="dialog"
          aria-label="Start from"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
        >
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="text-muted-foreground size-3.5 shrink-0" />
            <input
              ref={input}
              className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
              placeholder={canPr ? "Search branches and pull requests" : "Search branches"}
              aria-label={tab === "prs" ? "Search pull requests" : "Search branches"}
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-list`}
              aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setAt(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  move(e.key === "ArrowDown" ? 1 : -1);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  pick(options[active]);
                }
              }}
            />
          </div>
          {canPr && (
            <div className="px-2 pt-2">
              <SegmentedControl
                label="Start from"
                value={tab}
                onChange={(t) => {
                  setTab(t);
                  input.current?.focus();
                }}
                options={[
                  { value: "branches", label: "Branches" },
                  { value: "prs", label: "Pull requests" },
                ]}
              />
            </div>
          )}
          <ul
            id={`${id}-list`}
            className="max-h-72 overflow-y-auto p-1"
            role="listbox"
            aria-label={tab === "prs" ? "Pull requests" : "Branches"}
          >
            {tab === "prs" && prs === null && prError === null && (
              <li className="text-muted-foreground px-2 py-2 text-xs">Loading pull requests…</li>
            )}
            {tab === "prs" && prError !== null && (
              <li className="text-destructive px-2 py-2 text-xs" role="alert">
                {prError}
              </li>
            )}
            {options.length === 0 && (tab === "branches" || prs !== null) && (
              <li className="text-muted-foreground px-2 py-2 text-xs">
                {tab === "prs" && !q ? "No open pull requests" : tab === "prs" ? "No matching pull request" : "No matching branch"}
              </li>
            )}
            {options.map((o, i) =>
              o.kind === "caption" ? (
                <li key={`c-${o.text}`} role="presentation" className="text-muted-foreground px-2 pt-2 pb-1 text-2xs font-medium">
                  {o.text}
                </li>
              ) : o.kind === "branch" ? (
                <li
                  key={o.row.name}
                  id={`${id}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={value?.kind === "branch" && value.name === o.row.name}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs",
                    i === active && "bg-muted",
                  )}
                  onPointerEnter={() => setAt(i)}
                  onClick={() => pick(o)}
                >
                  <GitBranch className="text-muted-foreground size-3.5 shrink-0" />
                  <span className="min-w-0 truncate font-mono">{o.row.name}</span>
                  {o.row.isDefault && <span className="bg-muted text-muted-foreground shrink-0 rounded px-1 text-2xs">default</span>}
                  <span className="text-muted-foreground ml-auto shrink-0">{o.row.when}</span>
                  <Check
                    className={cn(
                      "size-3.5 shrink-0",
                      !(value?.kind === "branch" && value.name === o.row.name) && "invisible",
                    )}
                  />
                </li>
              ) : (
                <li
                  key={o.pr.number}
                  id={`${id}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={value?.kind === "pr" && value.number === o.pr.number}
                  aria-disabled={o.pr.fork || undefined}
                  title={o.pr.fork ? "From a fork: its branch isn't on this repository's remote" : undefined}
                  className={cn(
                    "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs",
                    o.pr.fork ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                    i === active && "bg-muted",
                  )}
                  onPointerEnter={() => !o.pr.fork && setAt(i)}
                  onClick={() => pick(o)}
                >
                  <GitPullRequest className="text-muted-foreground size-3.5 shrink-0" />
                  <span className="text-muted-foreground shrink-0 tabular-nums">#{o.pr.number}</span>
                  <span className="min-w-0 truncate">{o.pr.title}</span>
                  {o.pr.draft && <span className="bg-muted text-muted-foreground shrink-0 rounded px-1 text-2xs">draft</span>}
                  {o.pr.fork && <span className="bg-muted text-muted-foreground shrink-0 rounded px-1 text-2xs">fork</span>}
                  <span className="text-muted-foreground ml-auto max-w-28 shrink-0 truncate font-mono text-2xs">{o.pr.head}</span>
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
