import type { Connector, ConnectorGrant, HostController } from "@zwiim/sdk";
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

/** What its tools take of their limit, for one agents can use. */
export function usage(c: Connector): string | null {
  if (!usable(c)) return null;
  return `${c.tool_count} tool${c.tool_count === 1 ? "" : "s"} · ${count(c.tools_used)} / ${count(c.tool_budget)}`;
}

export const TONE_TEXT: Record<Tone, string> = {
  ok: "text-done",
  brand: "text-brand",
  bad: "text-destructive",
  faint: "text-faint",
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
        large ? "rounded-control size-10 text-base" : "rounded-control size-8 text-sm",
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

/** A group's caption: small caps, with what it holds on the right. */
export function Caption({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted-foreground flex h-8 items-center gap-2 text-2xs font-semibold tracking-wider uppercase">
      {children}
    </div>
  );
}

/** A setting's row: its name and a line under it, the control on the right. */
export function Row({
  title,
  detail,
  testId,
  children,
}: {
  title: React.ReactNode;
  detail: React.ReactNode;
  testId?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-12 items-center gap-3 px-4 py-2" data-testid={testId}>
      <div className="min-w-0 flex-1">
        <div className="text-ui truncate">{title}</div>
        <div className="text-muted-foreground text-xs">{detail}</div>
      </div>
      {children}
    </div>
  );
}

/** One group of settings on a connector's page: its caption, what it is for, and its rows on a card. */
export function Section({
  title,
  note,
  error,
  children,
}: {
  title: string;
  /** What the group is for, under the caption. */
  note?: React.ReactNode;
  /** Why the last change here failed. */
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title}>
      <Caption>{title}</Caption>
      {note && <p className="text-muted-foreground -mt-1 pb-2 text-xs">{note}</p>}
      <div className="ring-border divide-border bg-muted rounded-card divide-y ring-1 ring-inset">{children}</div>
      {error && (
        <p className="text-destructive pt-2 text-xs" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * What stands between a connector and working, on one card: each thing as a
 * step, most pressing first. Only the first step's button is the primary one.
 */
export function Attention({
  label,
  tone = "warn",
  children,
}: {
  label: string;
  /** `bad` when what leads the card is a failure. */
  tone?: "warn" | "bad";
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        "rounded-card divide-y ring-1 ring-inset",
        tone === "bad" ? "bg-destructive/5 ring-destructive/30 divide-destructive/20" : "bg-warn/10 ring-warn/30 divide-warn/20",
      )}
    >
      {children}
    </section>
  );
}

/** One step on an `Attention` card: what is wrong or under way, a line on it, then what to do. */
export function Step({
  title,
  detail,
  role = "status",
  label,
  children,
}: {
  title: React.ReactNode;
  detail?: React.ReactNode;
  role?: "status" | "alert";
  label?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="space-y-2 p-3" role={role} aria-label={label}>
      <div>
        <p className="text-ui font-semibold">{title}</p>
        {detail && <p className="text-muted-foreground text-xs">{detail}</p>}
      </div>
      {children}
    </div>
  );
}

/** What a local connector is, in the words every place that adds or shows one uses. */
export const LOCAL_LABEL = "Local · sandboxed";
export const LOCAL_NOTE = "Runs on the Host's computer. It reaches only the folders you approve and the hosts you allow.";

/** What a local server is, said once at the top of each place that adds one. */
export function LocalNote() {
  return (
    <p className="text-muted-foreground text-xs">
      <span className="text-foreground font-medium">{LOCAL_LABEL}.</span> {LOCAL_NOTE}
    </p>
  );
}

/** Marks a service in a list that runs on the Host's computer. */
export function LocalTag() {
  return <span className="bg-accent text-muted-foreground rounded-chip shrink-0 px-1.5 text-2xs font-medium">Local</span>;
}

export const INPUT =
  "bg-background ring-input focus:ring-brand text-ui rounded-control h-8 w-full px-2 font-mono ring-1 outline-none ring-inset";

export function Field({
  label,
  hint,
  note,
  children,
}: {
  label: string;
  hint?: string;
  /** What a list of rows is for, said before its rows rather than after its Add button. */
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 space-y-2">
      <div>
        <div className="text-muted-foreground text-xs">{label}</div>
        {note && <p className="text-muted-foreground text-xs">{note}</p>}
      </div>
      {children}
      {hint && <p className="text-faint text-xs">{hint}</p>}
    </div>
  );
}
