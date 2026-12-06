/**
 * Agent UI's components (design §6.1), drawn with Zwiim's own parts and
 * DESIGN.md tokens. Each reads its props through the surface's data, and
 * inputs write back to the pointer their `value` is bound to.
 */

import { Component, createContext, useContext, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Calendar,
  Camera,
  Check,
  CircleAlert,
  CircleHelp,
  CreditCard,
  Download,
  Ellipsis,
  EllipsisVertical,
  Eye,
  EyeOff,
  Folder,
  Heart,
  House,
  Image as ImageIcon,
  Info,
  Lock,
  Mail,
  MapPin,
  Menu,
  Paperclip,
  Pause,
  Pencil,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Share2,
  ShoppingCart,
  Star,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  X,
  type LucideIcon,
} from "lucide-react";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Tabs as TabsRoot, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { HighlightedCode, languageId } from "@/lib/highlight";
import { cn } from "@/lib/utils";
import { Chart, CHART_KINDS, type ChartSpec } from "./Chart";
import { Avatar, Badge, Gauge, Grid, KeyValue, Link, Sparkline, Timeline } from "./display";
import { Accordion, Carousel, Rating, Switch, Tooltip } from "./interactive";
import { asBoolean, displayValue, type OpenUrlRequest } from "./functions";
import { absolute, getPointer, resolve } from "./store";
import type { A2uiComponent, Scope, SurfaceState } from "./types";

/** A button's event, for the agent: its name, its values now, and what the person sees sent. */
export interface SurfaceAction {
  name: string;
  context: Record<string, unknown>;
  userMessage?: string;
}

interface SurfaceContextValue {
  state: SurfaceState;
  setValue(pointer: string, value: unknown): void;
  onAction(action: SurfaceAction): void;
  onOpenUrl(url: string): void;
}

export const SurfaceContext = createContext<SurfaceContextValue | null>(null);

export function useSurface(): SurfaceContextValue {
  const ctx = useContext(SurfaceContext);
  if (!ctx) throw new Error("An Agent UI part is drawn outside its surface.");
  return ctx;
}

/** Deeper than any real layout; a guard against a reference loop the Host missed. */
const MAX_DEPTH = 64;

class PartBoundary extends Component<{ resetKey: unknown; children: ReactNode }, { failed: boolean; key: unknown }> {
  state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { resetKey: unknown }, state: { failed: boolean; key: unknown }) {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }
  render() {
    return this.state.failed ? <Placeholder /> : this.props.children;
  }
}

function Placeholder() {
  return (
    <div className="text-muted-foreground rounded-control border border-dashed px-3 py-2 text-xs">
      This part couldn't be shown.
    </div>
  );
}

/** Component `id`, in `scope` when it is a template's child. */
export function Node({ id, scope, depth = 0 }: { id: string; scope?: Scope; depth?: number }) {
  const { state } = useSurface();
  const c = state.components.get(id);
  if (!c || depth > MAX_DEPTH) return <Placeholder />;
  return (
    <PartBoundary resetKey={state}>
      <Part c={c} scope={scope} depth={depth} />
    </PartBoundary>
  );
}

/**
 * The nodes a `children` prop names: its ids, or its template's component once per item of the
 * list at its path (each in its item's scope). A template that isn't one names none.
 */
export function childNodes(list: unknown, state: SurfaceState, scope?: Scope): { id: string; scope?: Scope }[] {
  if (Array.isArray(list)) return list.map((id) => ({ id: String(id), scope }));
  if (list && typeof list === "object") {
    const { componentId, path } = list as { componentId?: unknown; path?: unknown };
    if (typeof componentId !== "string" || typeof path !== "string") return [];
    const at = absolute(path, scope);
    const items = getPointer(state.data, at);
    if (!Array.isArray(items)) return [];
    return items.map((_, index) => ({ id: componentId, scope: { path: `${at}/${index}`, index } }));
  }
  return [];
}

export function Children({ list, scope, depth }: { list: unknown; scope?: Scope; depth: number }) {
  const { state } = useSurface();
  return (
    <>
      {childNodes(list, state, scope).map((n, i) => (
        <Node key={`${n.id}-${i}`} id={n.id} scope={n.scope} depth={depth + 1} />
      ))}
    </>
  );
}

const JUSTIFY: Record<string, string> = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  spaceBetween: "justify-between",
  spaceAround: "justify-around",
  spaceEvenly: "justify-evenly",
  stretch: "justify-stretch",
};
const ALIGN: Record<string, string> = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
};

const ICONS: Record<string, LucideIcon> = {
  accountCircle: User,
  person: User,
  add: Plus,
  arrowBack: ArrowLeft,
  arrowForward: ArrowRight,
  attachFile: Paperclip,
  calendarToday: Calendar,
  event: Calendar,
  call: Phone,
  phone: Phone,
  camera: Camera,
  photo: ImageIcon,
  check: Check,
  close: X,
  delete: Trash2,
  download: Download,
  upload: Upload,
  edit: Pencil,
  error: CircleAlert,
  warning: TriangleAlert,
  info: Info,
  help: CircleHelp,
  favorite: Heart,
  folder: Folder,
  home: House,
  locationOn: MapPin,
  lock: Lock,
  mail: Mail,
  menu: Menu,
  moreHoriz: Ellipsis,
  moreVert: EllipsisVertical,
  notifications: Bell,
  pause: Pause,
  play: Play,
  payment: CreditCard,
  refresh: RefreshCw,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shoppingCart: ShoppingCart,
  star: Star,
  visibility: Eye,
  visibilityOff: EyeOff,
};

/** A prop's binding pointer, when its value is `{"@path"}`. */
export function pointerOf(value: unknown, scope?: Scope): string | null {
  return value && typeof value === "object" && typeof (value as { "@path"?: unknown })["@path"] === "string"
    ? absolute((value as { "@path": string })["@path"], scope)
    : null;
}

/** The messages of the `@checks` that fail now. */
export function failedChecks(c: A2uiComponent, state: SurfaceState, scope?: Scope): string[] {
  const checks = c["@checks"];
  if (!Array.isArray(checks)) return [];
  return checks.flatMap((check: { condition?: unknown; message?: unknown }) =>
    asBoolean(resolve(check.condition, state, scope)) ? [] : [displayValue(resolve(check.message, state, scope))],
  );
}

export function Problems({ messages }: { messages: string[] }) {
  if (messages.length === 0) return null;
  return (
    <ul className="text-destructive text-xs">
      {messages.map((m, i) => (
        <li key={i}>{m}</li>
      ))}
    </ul>
  );
}

function Part({ c, scope, depth }: { c: A2uiComponent; scope?: Scope; depth: number }) {
  const ctx = useSurface();
  const { state, setValue } = ctx;
  const get = (name: string) => resolve(c[name], state, scope);
  const text = (name: string) => {
    const v = get(name);
    return v === undefined || v === null ? "" : displayValue(v);
  };
  const flex = (dir: "row" | "col") =>
    cn(
      "flex min-w-0 gap-3",
      dir === "row" ? "flex-row flex-wrap" : "flex-col",
      JUSTIFY[String(c.justify)],
      ALIGN[String(c.align)] ?? (dir === "col" ? "items-stretch" : "items-start"),
    );

  switch (c.component) {
    case "Text":
      return (
        <p className={cn("whitespace-pre-wrap", c.variant === "caption" ? "text-muted-foreground text-xs" : "text-ui")}>
          {text("text")}
        </p>
      );
    case "Image":
      // Shown as its description this phase: the window loads no outside images (design §6.1).
      return (
        <div className="bg-muted text-muted-foreground flex min-h-16 items-center justify-center rounded-control px-3 py-2 text-xs">
          {text("description") || "Image"}
        </div>
      );
    case "Icon": {
      const Icon = ICONS[String(c.name)] ?? Info;
      return <Icon className="text-muted-foreground size-4" aria-hidden />;
    }
    case "Row":
      return (
        <div className={flex("row")}>
          <Children list={c.children} scope={scope} depth={depth} />
        </div>
      );
    case "Column":
      return (
        <div className={flex("col")}>
          <Children list={c.children} scope={scope} depth={depth} />
        </div>
      );
    case "List":
      return (
        <div className={flex(c.direction === "horizontal" ? "row" : "col")} role="list">
          <Children list={c.children} scope={scope} depth={depth} />
        </div>
      );
    case "Card":
      return (
        <div className="bg-card rounded-card border p-4">
          <Node id={String(c.child)} scope={scope} depth={depth + 1} />
        </div>
      );
    case "Divider":
      return c.axis === "vertical" ? <div className="bg-border w-px self-stretch" /> : <hr className="border-border" />;
    case "Tabs":
      return <Tabs tabs={Array.isArray(c.tabs) ? c.tabs : []} scope={scope} depth={depth} />;
    case "Modal":
      return <Modal trigger={String(c.trigger)} content={String(c.content)} scope={scope} depth={depth} />;
    case "Button": {
      const problems = failedChecks(c, state, scope);
      const action = (c.action ?? {}) as { event?: Record<string, unknown>; functionCall?: unknown };
      const onClick = () => {
        if (action.event) {
          const event = action.event;
          const userMessage = event.userMessage === undefined ? undefined : displayValue(resolve(event.userMessage, state, scope));
          ctx.onAction({
            name: String(event.name),
            context: (resolve(event.context ?? {}, state, scope) ?? {}) as Record<string, unknown>,
            ...(userMessage !== undefined && { userMessage }),
          });
        } else if (action.functionCall) {
          const out = resolve(action.functionCall, state, scope) as OpenUrlRequest | unknown;
          if (out && typeof out === "object" && typeof (out as OpenUrlRequest).openUrl === "string") {
            ctx.onOpenUrl((out as OpenUrlRequest).openUrl);
          }
        }
      };
      const variant = c.variant === "primary" ? "default" : c.variant === "borderless" ? "ghost" : "outline";
      return (
        <Button type="button" size="sm" variant={variant} disabled={problems.length > 0} onClick={onClick} className="self-start">
          <Node id={String(c.child)} scope={scope} depth={depth + 1} />
        </Button>
      );
    }
    case "TextField": {
      const pointer = pointerOf(c.value, scope);
      const label = text("label");
      const value = text("value");
      const problems = failedChecks(c, state, scope);
      const common = {
        "aria-label": label,
        placeholder: text("placeholder") || undefined,
        value,
        readOnly: !pointer,
        invalid: problems.length > 0,
      };
      return (
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">{label}</span>
          {c.variant === "longText" ? (
            <Textarea {...common} onChange={(e) => pointer && setValue(pointer, e.target.value)} />
          ) : c.variant === "search" ? (
            <span className="relative flex items-center">
              <Search className="text-muted-foreground pointer-events-none absolute left-2.5 size-3.5" aria-hidden />
              <Input
                {...common}
                type="search"
                className="pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
                onChange={(e) => pointer && setValue(pointer, e.target.value)}
              />
              {value !== "" && pointer && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="absolute right-0.5"
                  aria-label="Clear search"
                  onClick={() => setValue(pointer, "")}
                >
                  <X className="size-3.5" />
                </Button>
              )}
            </span>
          ) : (
            <Input
              {...common}
              type={c.variant === "number" ? "number" : c.variant === "obscured" ? "password" : "text"}
              onChange={(e) =>
                pointer &&
                setValue(pointer, c.variant === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value)
              }
            />
          )}
          <Problems messages={problems} />
        </label>
      );
    }
    case "CheckBox": {
      const pointer = pointerOf(c.value, scope);
      return (
        <label className="text-ui flex items-center gap-2">
          <input
            type="checkbox"
            className="accent-brand size-4"
            checked={asBoolean(get("value"))}
            readOnly={!pointer}
            onChange={(e) => pointer && setValue(pointer, e.target.checked)}
          />
          {text("label")}
          <Problems messages={failedChecks(c, state, scope)} />
        </label>
      );
    }
    case "ChoicePicker": {
      const pointer = pointerOf(c.value, scope);
      const chosen = new Set(([] as unknown[]).concat(get("value") ?? []).map(String));
      const single = c.variant === "mutuallyExclusive";
      const options = (Array.isArray(c.options) ? c.options : []) as { label: unknown; value: unknown }[];
      const pick = (v: string) => {
        if (!pointer) return;
        if (single) setValue(pointer, [v]);
        else setValue(pointer, chosen.has(v) ? [...chosen].filter((x) => x !== v) : [...chosen, v]);
      };
      const label = text("label");
      if (c.displayStyle === "dropdown") {
        const none = "";
        const current = [...chosen][0] ?? none;
        const choices = options.map((o) => ({ value: String(o.value), label: displayValue(resolve(o.label, state, scope)) }));
        return (
          <label className="flex flex-col gap-1.5">
            {label && <span className="text-ui font-medium">{label}</span>}
            <Select
              label={label || "Choose"}
              value={current}
              options={current === none ? [{ value: none, label: "Choose…", disabled: true }, ...choices] : choices}
              onChange={(v) => pointer && v !== none && setValue(pointer, [v])}
              disabled={!pointer}
            />
            <Problems messages={failedChecks(c, state, scope)} />
          </label>
        );
      }
      return (
        <fieldset className="flex flex-col gap-1.5">
          {label && <legend className="text-ui mb-1.5 font-medium">{label}</legend>}
          <div className={cn("flex gap-x-4 gap-y-1.5", c.displayStyle === "chips" ? "flex-row flex-wrap" : "flex-col")}>
            {options.map((o) => {
              const v = String(o.value);
              return (
                <label key={v} className="text-ui flex items-center gap-2">
                  <input
                    type={single ? "radio" : "checkbox"}
                    className="accent-brand size-4"
                    checked={chosen.has(v)}
                    onChange={() => pick(v)}
                  />
                  {displayValue(resolve(o.label, state, scope))}
                </label>
              );
            })}
          </div>
          <Problems messages={failedChecks(c, state, scope)} />
        </fieldset>
      );
    }
    case "Slider": {
      const pointer = pointerOf(c.value, scope);
      const min = Number(get("min") ?? 0);
      const max = Number(get("max"));
      const steps = Number(get("steps"));
      // Radix needs a step. With no divisions: whole numbers over a range of 10 or more, else a hundredth.
      const step = Number.isFinite(steps) && steps > 0 ? (max - min) / steps : max - min >= 10 ? 1 : (max - min) / 100 || 1;
      const value = Number(get("value") ?? min);
      const label = text("label");
      return (
        <div className="flex flex-col gap-1.5">
          <span className="text-ui flex items-baseline justify-between gap-3">
            <span className="font-medium">{label}</span>
            <span className="text-muted-foreground tabular-nums">{new Intl.NumberFormat(state.locale).format(value)}</span>
          </span>
          <Slider
            aria-label={label}
            min={min}
            max={max}
            step={step}
            value={[value]}
            disabled={!pointer}
            onValueChange={([v]) => pointer && v !== undefined && setValue(pointer, v)}
          />
          <Problems messages={failedChecks(c, state, scope)} />
        </div>
      );
    }
    case "DateTimeInput": {
      const pointer = pointerOf(c.value, scope);
      const date = c.enableDate !== false;
      const time = c.enableTime === true;
      const label = text("label");
      return (
        <label className="flex flex-col gap-1.5">
          {label && <span className="text-ui font-medium">{label}</span>}
          <Input
            aria-label={label || undefined}
            type={date && time ? "datetime-local" : time ? "time" : "date"}
            value={text("value")}
            readOnly={!pointer}
            onChange={(e) => pointer && setValue(pointer, e.target.value)}
          />
          <Problems messages={failedChecks(c, state, scope)} />
        </label>
      );
    }
    case "Stat": {
      const trend = c.trend === "up" ? "↑" : c.trend === "down" ? "↓" : null;
      return (
        <div className="flex min-w-32 flex-1 flex-col gap-0.5" data-testid={`stat-${c.id}`}>
          <span className="text-muted-foreground text-xs">{text("label")}</span>
          <span className="text-lg font-semibold tabular-nums">
            {displayValue(get("value"))}
            {trend && <span className={cn("ml-1 text-sm", c.trend === "up" ? "text-done" : "text-destructive")}>{trend}</span>}
          </span>
          {c.caption !== undefined && <span className="text-muted-foreground text-xs">{text("caption")}</span>}
          {c.trendData !== undefined && <Sparkline values={get("trendData")} />}
        </div>
      );
    }
    case "Chart":
      return (
        <Chart
          spec={{
            kind: (CHART_KINDS.includes(c.kind as ChartSpec["kind"]) ? c.kind : "bar") as ChartSpec["kind"],
            title: c.title === undefined ? undefined : text("title"),
            x: String(c.x),
            series: c.series as ChartSpec["series"],
            format: c.format as ChartSpec["format"],
            currency: c.currency === undefined ? undefined : text("currency"),
            stacked: c.stacked === true,
          }}
          data={get("data")}
          locale={state.locale}
        />
      );
    case "Table":
      return <Table c={c} scope={scope} />;
    case "Markdown":
      return <Markdown text={text("text")} />;
    case "CodeBlock":
      return (
        <pre className="bg-code overflow-x-auto rounded-control p-3 font-mono text-xs">
          <HighlightedCode code={text("code")} lang={languageId(c.language === undefined ? undefined : text("language"))} />
        </pre>
      );
    case "Progress": {
      const max = Number(get("max") ?? 100) || 100;
      const value = Math.min(Math.max(Number(get("value")) || 0, 0), max);
      const label = text("label");
      return (
        <div className="flex flex-col gap-1.5">
          {label && <span className="text-ui">{label}</span>}
          <div
            role="progressbar"
            aria-label={label || undefined}
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={value}
            className="bg-muted h-1.5 overflow-hidden rounded-full"
          >
            <div className="bg-brand h-full rounded-full" style={{ width: `${(value / max) * 100}%` }} />
          </div>
        </div>
      );
    }
    case "Alert": {
      const tone = String(c.tone ?? "info");
      const Icon = tone === "error" ? CircleAlert : tone === "warning" ? TriangleAlert : tone === "success" ? Check : Info;
      return (
        <div
          role={tone === "error" || tone === "warning" ? "alert" : "status"}
          className={cn(
            "text-ui flex gap-2 rounded-control border px-3 py-2",
            tone === "error" && "border-destructive/40 text-destructive",
            tone === "warning" && "border-warn/40 text-warn-text",
            tone === "success" && "border-done/40",
          )}
        >
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="flex flex-col gap-0.5">
            {c.title !== undefined && <span className="font-medium">{text("title")}</span>}
            <span>{text("text")}</span>
          </div>
        </div>
      );
    }
    case "Badge":
      return <Badge c={c} scope={scope} depth={depth} />;
    case "KeyValue":
      return <KeyValue c={c} scope={scope} depth={depth} />;
    case "Timeline":
      return <Timeline c={c} scope={scope} depth={depth} />;
    case "Avatar":
      return <Avatar c={c} scope={scope} depth={depth} />;
    case "Grid":
      return <Grid c={c} scope={scope} depth={depth} />;
    case "Gauge":
      return <Gauge c={c} scope={scope} depth={depth} />;
    case "Link":
      return <Link c={c} scope={scope} depth={depth} />;
    case "Switch":
      return <Switch c={c} scope={scope} depth={depth} />;
    case "Rating":
      return <Rating c={c} scope={scope} depth={depth} />;
    case "Accordion":
      return <Accordion c={c} scope={scope} depth={depth} />;
    case "Carousel":
      return <Carousel c={c} scope={scope} depth={depth} />;
    case "Tooltip":
      return <Tooltip c={c} scope={scope} depth={depth} />;
  }
  return <Placeholder />;
}

function Tabs({ tabs, scope, depth }: { tabs: { title?: unknown; child?: unknown }[]; scope?: Scope; depth: number }) {
  const { state } = useSurface();
  if (tabs.length === 0) return null;
  return (
    <TabsRoot defaultValue="0">
      <TabsList>
        {tabs.map((tab, i) => (
          <TabsTrigger key={i} value={String(i)}>
            {displayValue(resolve(tab.title, state, scope))}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab, i) => (
        <TabsContent key={i} value={String(i)}>
          <Node id={String(tab.child)} scope={scope} depth={depth + 1} />
        </TabsContent>
      ))}
    </TabsRoot>
  );
}

function Modal({ trigger, content, scope, depth }: { trigger: string; content: string; scope?: Scope; depth: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div onClickCapture={() => setOpen(true)} className="self-start">
        <Node id={trigger} scope={scope} depth={depth + 1} />
      </div>
      {open && (
        <Dialog onClose={() => setOpen(false)} className="max-w-lg p-5">
          <Node id={content} scope={scope} depth={depth + 1} />
        </Dialog>
      )}
    </>
  );
}

function Table({ c, scope }: { c: A2uiComponent; scope?: Scope }) {
  const { state } = useSurface();
  const columns = (resolve(c.columns, state, scope) ?? []) as { field: string; label?: string; format?: string }[];
  const rows = resolve(c.rows, state, scope);
  if (!Array.isArray(columns) || !Array.isArray(rows)) throw new Error("A table has columns and rows.");
  const currency = c.currency === undefined ? undefined : displayValue(resolve(c.currency, state, scope));
  const cell = (value: unknown, format?: string) => {
    if (typeof value !== "number" || !format || format === "text") return displayValue(value);
    try {
      if (format === "currency" && currency) {
        return new Intl.NumberFormat(state.locale, { style: "currency", currency }).format(value);
      }
      if (format === "percent") return new Intl.NumberFormat(state.locale, { style: "percent" }).format(value);
    } catch {
      // An unknown currency code: write the number plainly.
    }
    return new Intl.NumberFormat(state.locale).format(value);
  };
  return (
    <div className="overflow-x-auto rounded-control border">
      <table className="text-ui w-full border-collapse">
        <thead className="bg-muted/50">
          <tr>
            {columns.map((col) => (
              <th key={col.field} className="border-b px-3 py-2 text-left font-medium">
                {col.label ?? col.field}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(rows as Record<string, unknown>[]).map((row, i) => (
            <tr key={i} className="border-b last:border-b-0">
              {columns.map((col) => (
                <td
                  key={col.field}
                  className={cn("px-3 py-2", typeof row?.[col.field] === "number" && "text-right tabular-nums")}
                >
                  {cell(row?.[col.field], col.format)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
