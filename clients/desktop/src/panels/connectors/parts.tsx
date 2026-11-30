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
export function Row({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-3 px-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-ui">{title}</div>
        <div className="text-muted-foreground text-xs">{detail}</div>
      </div>
      {children}
    </div>
  );
}

export const INPUT =
  "bg-background ring-input focus:ring-brand text-ui rounded-control h-8 w-full px-2 font-mono ring-1 outline-none ring-inset";

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1 space-y-2">
      <div className="text-muted-foreground text-xs">{label}</div>
      {children}
      {hint && <p className="text-faint text-xs">{hint}</p>}
    </div>
  );
}
