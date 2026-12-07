/**
 * The Agent UI's interactive and layout parts (Zwiim's catalog additions):
 * switches, ratings, accordions, carousels and tooltips. Inputs bound with
 * `@path` write the person's value back, as the basic catalog's do.
 */
import { Star } from "lucide-react";
import { Accordion as AccordionRoot, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Carousel as CarouselRoot, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "@/components/ui/carousel";
import { Switch as ZwiimSwitch } from "@/components/ui/switch";
import { Tooltip as ZwiimTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { childNodes, failedChecks, Node, pointerOf, Problems, useSurface } from "./components";
import { asBoolean, displayValue } from "./functions";
import { resolve } from "./store";
import type { A2uiComponent, Scope } from "./types";

type PartProps = { c: A2uiComponent; scope?: Scope; depth: number };

export function Switch({ c, scope }: PartProps) {
  const { state, setValue } = useSurface();
  const pointer = pointerOf(c.value, scope);
  const label = displayValue(resolve(c.label, state, scope) ?? "");
  return (
    <div className="flex flex-col gap-1">
      <label className="text-ui flex items-center justify-between gap-3">
        <span>{label}</span>
        <ZwiimSwitch
          checked={asBoolean(resolve(c.value, state, scope))}
          onChange={(on) => pointer && setValue(pointer, on)}
          label={label}
          disabled={!pointer}
        />
      </label>
      <Problems messages={failedChecks(c, state, scope)} />
    </div>
  );
}

/**
 * Stars out of `max` (1–10, default 5). Editable and bound, a radio per star; otherwise a picture of
 * the score, its value clamped to the stars there are.
 */
export function Rating({ c, scope }: PartProps) {
  const { state, setValue } = useSurface();
  const pointer = pointerOf(c.value, scope);
  const maxRaw = typeof c.max === "number" ? Math.round(c.max) : 5;
  const max = Math.min(Math.max(maxRaw, 1), 10);
  const raw = Number(resolve(c.value, state, scope));
  const value = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), max) : 0;
  const label = displayValue(resolve(c.label, state, scope) ?? "");
  const stars = Array.from({ length: max }, (_, i) => i + 1);
  const star = (n: number) => (
    <Star
      className={cn("size-4", n <= Math.round(value) ? "fill-warn stroke-warn" : "stroke-muted-foreground")}
      aria-hidden
    />
  );
  const editable = c.editable === true && pointer !== null;
  return (
    <div className="flex flex-col gap-1">
      {label && <span className="text-ui font-medium">{label}</span>}
      {editable ? (
        <div role="radiogroup" aria-label={label || undefined} className="flex gap-0.5">
          {stars.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={n === Math.round(value)}
              aria-label={`${n} of ${max}`}
              className="rounded-control p-0.5 transition-[scale] duration-120 hover:scale-110"
              onClick={() => setValue(pointer, n)}
            >
              {star(n)}
            </button>
          ))}
        </div>
      ) : (
        <span role="img" aria-label={`${label ? `${label}: ` : ""}${value} of ${max}`} className="flex gap-0.5">
          {stars.map((n) => (
            <span key={n}>{star(n)}</span>
          ))}
        </span>
      )}
      <Problems messages={failedChecks(c, state, scope)} />
    </div>
  );
}

/** Folding sections, `[{title, child}]`, all shut at first; one open at a time unless `multiple`. */
export function Accordion({ c, scope, depth }: PartProps) {
  const { state } = useSurface();
  const items = (Array.isArray(c.items) ? c.items : []) as { title?: unknown; child?: unknown }[];
  const body = items.map((item, i) => (
    <AccordionItem key={i} value={String(i)}>
      <AccordionTrigger>{displayValue(resolve(item.title, state, scope) ?? "")}</AccordionTrigger>
      <AccordionContent>
        <Node id={String(item.child)} scope={scope} depth={depth + 1} />
      </AccordionContent>
    </AccordionItem>
  ));
  return (
    <div className="rounded-control border px-1">
      {c.multiple === true ? (
        <AccordionRoot type="multiple">{body}</AccordionRoot>
      ) : (
        <AccordionRoot type="single" collapsible>
          {body}
        </AccordionRoot>
      )}
    </div>
  );
}

/** Its children one slide each, with previous and next under them; nothing when there are none. */
export function Carousel({ c, scope, depth }: PartProps) {
  const { state } = useSurface();
  const nodes = childNodes(c.children, state, scope);
  if (nodes.length === 0) return null;
  return (
    <CarouselRoot>
      <CarouselContent>
        {nodes.map((n, i) => (
          <CarouselItem key={i}>
            <Node id={n.id} scope={n.scope} depth={depth + 1} />
          </CarouselItem>
        ))}
      </CarouselContent>
      {nodes.length > 1 && (
        <div className="flex justify-end gap-1.5">
          <CarouselPrevious />
          <CarouselNext />
        </div>
      )}
    </CarouselRoot>
  );
}

/** Its child, with `text` shown on hover or keyboard focus. */
export function Tooltip({ c, scope, depth }: PartProps) {
  const { state } = useSurface();
  return (
    <ZwiimTooltip content={displayValue(resolve(c.text, state, scope) ?? "")}>
      <span tabIndex={0} data-a2ui-tooltip className="w-fit rounded-control">
        <Node id={String(c.child)} scope={scope} depth={depth + 1} />
      </span>
    </ZwiimTooltip>
  );
}
