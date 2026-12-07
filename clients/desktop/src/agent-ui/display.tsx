/**
 * The Agent UI's display parts (Zwiim's catalog additions): badges, key-value
 * lists, timelines, avatars, grids, gauges, links and the stat sparkline.
 * Hand-built on Zwiim's tokens; none takes a color or a style from the agent.
 */
import { Badge as ZwiimBadge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Children, useSurface } from "./components";
import { displayValue } from "./functions";
import { resolve } from "./store";
import type { A2uiComponent, Scope } from "./types";

type PartProps = { c: A2uiComponent; scope?: Scope; depth: number };

/** A prop's value worked out, and as text ("" when it has none). */
function useProps(c: A2uiComponent, scope?: Scope) {
  const { state } = useSurface();
  const get = (name: string) => resolve(c[name], state, scope);
  const text = (name: string) => {
    const v = get(name);
    return v === undefined || v === null ? "" : displayValue(v);
  };
  return { state, get, text };
}

/** A number written as a plain number, money or a percent (a fraction: 0.75 is 75%), in the person's locale. */
export function formatAs(value: unknown, format: unknown, currency: string | undefined, locale: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return displayValue(value);
  try {
    if (format === "currency" && currency) return new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);
    if (format === "percent") return new Intl.NumberFormat(locale, { style: "percent" }).format(value);
  } catch {
    // An unknown currency code: write the number plainly.
  }
  return new Intl.NumberFormat(locale).format(value);
}

const BADGE: Record<string, { variant?: "secondary" | "outline" | "success" | "destructive"; className?: string }> = {
  neutral: { variant: "secondary" },
  info: { variant: "outline" },
  success: { variant: "success" },
  warning: { className: "bg-warn/15 text-warn-text border-transparent" },
  error: { variant: "destructive" },
  brand: { className: "bg-brand-soft text-brand border-transparent" },
};

export function Badge({ c, scope }: PartProps) {
  const { text } = useProps(c, scope);
  const tone = typeof c.tone === "string" && c.tone in BADGE ? c.tone : "neutral";
  const style = BADGE[tone]!;
  return (
    <ZwiimBadge variant={style.variant} className={cn("w-fit", style.className)} data-tone={tone}>
      {text("text")}
    </ZwiimBadge>
  );
}

/** Rows of `{label, value}`: the label on the left, the value on the right. */
export function KeyValue({ c, scope }: PartProps) {
  const { get } = useProps(c, scope);
  const items = get("items");
  if (!Array.isArray(items)) throw new Error("KeyValue items are a list.");
  return (
    <dl className="text-ui divide-y rounded-control border">
      {items.map((item, i) => {
        const row = (item ?? {}) as { label?: unknown; value?: unknown };
        return (
          <div key={i} className="flex items-baseline justify-between gap-4 px-3 py-2">
            <dt className="text-muted-foreground">{displayValue(row.label ?? "")}</dt>
            <dd className="text-right font-medium tabular-nums">{displayValue(row.value)}</dd>
          </div>
        );
      })}
    </dl>
  );
}

const STEP_DOT: Record<string, string> = {
  done: "bg-done border-done",
  current: "bg-brand border-brand ring-brand-halo ring-4",
  upcoming: "bg-background border-border",
};

/** Steps down a line, each with a dot for done, current or upcoming. */
export function Timeline({ c, scope }: PartProps) {
  const { get } = useProps(c, scope);
  const items = get("items");
  if (!Array.isArray(items)) throw new Error("Timeline items are a list.");
  return (
    <ol className="flex flex-col">
      {items.map((item, i) => {
        const step = (item ?? {}) as { title?: unknown; text?: unknown; time?: unknown; status?: unknown };
        const status = typeof step.status === "string" && step.status in STEP_DOT ? step.status : "upcoming";
        const last = i === items.length - 1;
        return (
          <li key={i} className="relative flex gap-3 pb-4 last:pb-0" aria-current={status === "current" ? "step" : undefined}>
            {!last && <span className="bg-border absolute top-4 bottom-0 left-1.5 w-px" aria-hidden />}
            <span className={cn("relative mt-1 size-3 shrink-0 rounded-full border-2", STEP_DOT[status])} aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className={cn("text-ui font-medium", status === "upcoming" && "text-muted-foreground")}>
                  {displayValue(step.title ?? "")}
                </span>
                {step.time !== undefined && <span className="text-muted-foreground text-xs">{displayValue(step.time)}</span>}
              </div>
              {step.text !== undefined && <span className="text-muted-foreground text-xs">{displayValue(step.text)}</span>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const AVATAR_TONES = [
  "bg-brand-soft text-brand",
  "bg-done/15 text-done",
  "bg-merged/15 text-merged",
  "bg-warn/15 text-warn-text",
];
const AVATAR_SIZE: Record<string, string> = { sm: "size-6 text-2xs", md: "size-8 text-xs", lg: "size-10 text-sm" };

/** Initials on a tone picked from the name, so one name always gets the same one. Never an image. */
export function Avatar({ c, scope }: PartProps) {
  const { text } = useProps(c, scope);
  const name = text("name").trim();
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toLocaleUpperCase())
    .join("");
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  const size = typeof c.size === "string" && c.size in AVATAR_SIZE ? c.size : "md";
  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-medium select-none",
        AVATAR_SIZE[size],
        AVATAR_TONES[hash % AVATAR_TONES.length],
      )}
    >
      <span aria-hidden>{initials}</span>
    </span>
  );
}

/** Cards side by side, as many columns as fit at `minColumnWidth` (120–480px, default 200). */
export function Grid({ c, scope, depth }: PartProps) {
  const width = Math.min(Math.max(typeof c.minColumnWidth === "number" ? c.minColumnWidth : 200, 120), 480);
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${width}px, 100%), 1fr))` }}>
      <Children list={c.children} scope={scope} depth={depth} />
    </div>
  );
}

/** A half ring filled to the value's share of min..max, the value written under it. */
export function Gauge({ c, scope }: PartProps) {
  const { state, get, text } = useProps(c, scope);
  const min = Number(get("min") ?? 0) || 0;
  const maxRaw = Number(get("max") ?? 100);
  const max = Number.isFinite(maxRaw) && maxRaw > min ? maxRaw : min + 100;
  const raw = Number(get("value"));
  const value = Number.isFinite(raw) ? Math.min(Math.max(raw, min), max) : min;
  const share = ((value - min) / (max - min)) * 100;
  const label = text("label");
  const currency = c.currency === undefined ? undefined : text("currency");
  return (
    <div
      role="meter"
      aria-label={label || undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      className="flex w-36 flex-col items-center gap-1"
    >
      <svg viewBox="0 0 100 56" className="w-full" aria-hidden>
        <path d="M 8 50 A 42 42 0 0 1 92 50" fill="none" strokeWidth="8" strokeLinecap="round" className="stroke-muted" />
        <path
          d="M 8 50 A 42 42 0 0 1 92 50"
          fill="none"
          strokeWidth="8"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${share} 100`}
          className="stroke-brand"
        />
      </svg>
      <span className="-mt-6 text-lg font-semibold tabular-nums">{formatAs(get("value"), c.format, currency, state.locale)}</span>
      {label && <span className="text-muted-foreground text-xs">{label}</span>}
    </div>
  );
}

/** A web link the person opens through the "This UI wants to open" ask; any other link is only text. */
export function Link({ c, scope }: PartProps) {
  const { onOpenUrl } = useSurface();
  const { text } = useProps(c, scope);
  const label = text("text");
  const url = text("url");
  let web = false;
  try {
    web = ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    // Not a URL at all.
  }
  if (!web) return <span className="text-ui">{label}</span>;
  return (
    <button
      type="button"
      className="text-ui text-brand w-fit text-left underline-offset-2 hover:underline"
      title={url}
      onClick={() => onOpenUrl(url)}
    >
      {label}
    </button>
  );
}

/** A stat's trend: a small line over its numbers, scaled to fit. Decoration; the value says it. */
export function Sparkline({ values }: { values: unknown }) {
  if (!Array.isArray(values)) return null;
  const nums = values.map(Number).filter(Number.isFinite);
  if (nums.length < 2) return null;
  const lo = Math.min(...nums);
  const span = Math.max(...nums) - lo || 1;
  const points = nums.map((n, i) => `${(i / (nums.length - 1)) * 100},${28 - ((n - lo) / span) * 24}`).join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-6 w-20" aria-hidden>
      <polyline points={points} fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" className="stroke-brand" />
    </svg>
  );
}
