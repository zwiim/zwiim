import { useState } from "react";
import { Check, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import type { Connector, ConnectorGrant, HostController } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { count, usable, type Tone } from "@/lib/connectors";
import { cn } from "@/lib/utils";

/** The connectors and each one's grants, as the Host last reported them. */
export interface Loaded {
  connectors: Connector[];
  grants: Record<string, ConnectorGrant[]>;
}

export async function load(controller: HostController): Promise<Loaded> {
  const { connectors } = await controller.listConnectors();
  const shown = connectors.filter((c) => c.status !== "revoked");
  const pairs = await Promise.all(
    shown.map(async (c) => [c.connector_id, (await controller.listConnectorGrants(c.connector_id)).grants] as const),
  );
  return { connectors: shown, grants: Object.fromEntries(pairs) };
}

/** "Linear", or "Linear (Work)" when the user named it. */
export const display = (c: Connector) => (c.label === "Default" ? c.name : `${c.name} (${c.label})`);

/** `mcp.linear.app` for its URL. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** "3 tools", for one agents can use. */
export function usage(c: Connector): string | null {
  if (!usable(c)) return null;
  return `${count(c.tool_count)} tool${c.tool_count === 1 ? "" : "s"}`;
}

/** "Claude Code", "Claude Code and Codex", "A, B and C". */
export const joined = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export const TONE_TEXT: Record<Tone, string> = {
  ok: "text-done",
  brand: "text-brand",
  bad: "text-destructive",
  faint: "text-muted-foreground",
};
export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-done",
  brand: "bg-brand",
  bad: "bg-destructive",
  faint: "bg-faint",
};

/** A connector's initial on a tile; `dot` marks its state on the corner. */
export function Logo({ name, large, dot }: { name: string; large?: boolean; dot?: Tone | null }) {
  return (
    <span
      className={cn(
        "bg-secondary text-foreground relative grid shrink-0 place-items-center font-semibold",
        large ? "rounded-card size-10 text-base" : "rounded-control size-8 text-sm",
      )}
      aria-hidden="true"
    >
      {name.charAt(0).toUpperCase()}
      {dot && (
        <span className={cn("ring-sidebar absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2", TONE_DOT[dot])} />
      )}
    </span>
  );
}

/** A group's heading in sentence case, its count beside it and an action at the end. */
export function GroupHeading({
  title,
  count: n,
  busy,
  children,
}: {
  title: string;
  count?: number;
  /** Something in the group is still arriving. */
  busy?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex h-8 items-center gap-2">
      <h4 className="text-ui font-semibold">{title}</h4>
      {n !== undefined && <span className="text-muted-foreground text-xs tabular-nums">{n}</span>}
      {busy && <Loader2 className="text-muted-foreground size-3.5 animate-spin" aria-hidden />}
      {children && <div className="ml-auto flex items-center gap-2">{children}</div>}
    </div>
  );
}

/** Marks a service in a list that runs on the Host's computer. */
export function LocalTag() {
  return (
    <span className="bg-accent text-muted-foreground rounded-chip shrink-0 px-1.5 text-2xs font-medium">
      On this computer
    </span>
  );
}

/** What a local connector is, in the words every place that adds or shows one uses. */
export const LOCAL_NOTE = "Runs in Zwiim's sandbox on the Host's computer. It sees only the folders and sites you allow.";

export const INPUT =
  "bg-background ring-input focus:ring-brand text-ui rounded-control h-8 w-full min-w-0 px-2 ring-1 outline-none ring-inset placeholder:text-faint disabled:opacity-60";
/** For what a machine reads: paths, addresses, names of variables. */
export const MONO_INPUT = `${INPUT} font-mono`;

/** A labelled field: its label above, a hint under it. */
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 flex-1 space-y-1.5", className)}>
      <div className="text-muted-foreground text-xs font-medium">{label}</div>
      {children}
      {hint && <div className="text-muted-foreground text-xs">{hint}</div>}
    </div>
  );
}

/** A quiet button that reads as a link, for the ways out of a list. */
export function LinkButton({ onClick, children }: { onClick(): void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      className="text-brand rounded-chip underline-offset-2 transition-colors duration-120 hover:underline"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function ErrorLine({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p className="text-destructive text-xs" role="alert">
      {children}
    </p>
  );
}

/* ── Setup: one sheet, real steps ─────────────────────────────────────── */

/**
 * One thing to settle before a connector is added. `auto` steps are settled by
 * Zwiim (Node or uv arriving, a version looked up): they show as one line with
 * their own action, and never hold the person up. The others are fields: the
 * first not yet confirmed is open, a confirmed one folds to its summary.
 */
export interface SetupStep {
  key: string;
  title: string;
  /** Everything it needs is there. */
  ready: boolean;
  /** The one line it folds to. */
  summary?: React.ReactNode;
  /** Zwiim settles it: one line, never folded or opened. */
  auto?: boolean;
  body: React.ReactNode;
}

/**
 * The steps of a setup sheet. Numbered only when there are two or more (then
 * they are a real sequence). Continue folds the open step and opens the next;
 * Change opens a folded one again. The last step has no Continue: the sheet's
 * own Add button finishes it.
 */
export function Steps({ steps }: { steps: SetupStep[] }) {
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  if (steps.length === 0) return null;
  const fields = steps.filter((s) => !s.auto);
  const done = (s: SetupStep) => s.ready && (s.auto || confirmed.has(s.key));
  const active = opened ?? fields.find((s) => !done(s))?.key ?? null;
  const numbered = steps.length > 1;
  const lastField = fields[fields.length - 1]?.key;

  if (!numbered) {
    const only = steps[0]!;
    return <section aria-label={only.title} className="space-y-3">{only.body}</section>;
  }
  return (
    <ol className="space-y-1" aria-label="Steps">
      {steps.map((s, i) => {
        const open = !s.auto && s.key === active;
        const finished = done(s) && !open;
        const later = !s.auto && !open && !finished;
        return (
          <li
            key={s.key}
            aria-current={open ? "step" : undefined}
            className={cn("rounded-card px-3 py-2.5", open && "bg-card ring-border ring-1 ring-inset")}
            data-testid={`step-${s.key}`}
          >
            <div className="flex min-h-7 items-center gap-3">
              <span
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums",
                  finished ? "bg-done/15 text-done" : open ? "bg-foreground text-background" : "ring-border text-muted-foreground ring-1 ring-inset",
                )}
                aria-hidden
              >
                {finished ? <Check className="size-3.5" strokeWidth={2.5} /> : i + 1}
              </span>
              <span className={cn("text-sm shrink-0 font-medium", later && "text-muted-foreground")}>{s.title}</span>
              {(s.auto || finished) && (
                <span className="text-muted-foreground min-w-0 flex-1 truncate text-ui">{s.summary}</span>
              )}
              {finished && !s.auto && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  aria-label={`Change: ${s.title}`}
                  onClick={() => setOpened(s.key)}
                >
                  Change
                </Button>
              )}
            </div>
            {s.auto && s.body && <div className="pt-2 pl-9">{s.body}</div>}
            {open && (
              <div className="space-y-3 pt-3 pl-9">
                {s.body}
                {s.key !== lastField && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!s.ready}
                    onClick={() => {
                      setConfirmed((c) => new Set([...c, s.key]));
                      setOpened(null);
                    }}
                  >
                    Continue
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The sheet every way of adding a connector shares: back to the search, the
 * service's tile and name with where it comes from, then its steps; at the
 * foot one primary button that keeps the name of what it does.
 */
export function SetupSheet({
  name,
  title,
  description,
  meta,
  notice,
  onBack,
  onClose,
  onSubmit,
  ready,
  busy,
  action,
  footnote,
  error,
  children,
}: {
  /** The service's name, for its tile. */
  name: string;
  title: string;
  description?: React.ReactNode;
  /** A package or an address, in mono. */
  meta?: React.ReactNode;
  /** One line on where it comes from, when that matters (the Registry is unchecked). */
  notice?: React.ReactNode;
  onBack: (() => void) | null;
  onClose(): void;
  onSubmit(): void;
  ready: boolean;
  busy: boolean;
  /** The button's words: "Add Filesystem". */
  action: string;
  footnote: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <>
      <header className="flex shrink-0 items-start gap-3 pt-5 pr-3 pb-4 pl-6">
        {onBack && (
          <Tooltip content="Back to search">
            <Button type="button" size="icon-sm" variant="ghost" className="-ml-2 mt-1.5" aria-label="Back to search" onClick={onBack}>
              <ChevronLeft />
            </Button>
          </Tooltip>
        )}
        <Logo name={name} large />
        <div className="min-w-0 flex-1">
          <h3 className="text-lg leading-tight font-semibold">{title}</h3>
          {description && <p className="text-muted-foreground text-ui">{description}</p>}
          {meta && <p className="text-muted-foreground truncate font-mono text-xs">{meta}</p>}
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      <form
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 pb-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) onSubmit();
        }}
      >
        {notice && <p className="text-muted-foreground text-xs">{notice}</p>}
        {children}
        <ErrorLine>{error}</ErrorLine>
        <button type="submit" hidden />
      </form>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{footnote}</span>
        <Button size="sm" disabled={!ready || busy} onClick={onSubmit}>
          {busy && <Loader2 className="animate-spin" />}
          {action}
        </Button>
      </footer>
    </>
  );
}

/** A fold for what most people leave as it is. */
export function More({ label = "More options", open: initial = false, children }: { label?: string; open?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="space-y-3">
      <button
        type="button"
        aria-expanded={open}
        className="text-muted-foreground hover:text-foreground rounded-chip -ml-1 flex items-center gap-1 px-1 text-xs transition-colors duration-120"
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRight className={cn("size-3.5 transition-[rotate] duration-200", open && "rotate-90")} aria-hidden />
        {label}
      </button>
      {open && <div className="space-y-3">{children}</div>}
    </div>
  );
}
