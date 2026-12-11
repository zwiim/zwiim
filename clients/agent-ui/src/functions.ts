/**
 * The Agent UI catalog's functions (design §6.1): A2UI's basic catalog plus
 * `calc`, `series` and `filter`. They only compute values; `openUrl` comes back as a
 * request the renderer acts on when the person clicks.
 */

import { CalcError, evalCalc, parseCalc, type CalcNode, type CalcValue } from "./calc";

/** The most rows one `series` makes. */
export const MAX_SERIES = 1000;
/** How deep `@call`s may nest in one value (A2UI's maximum evaluation depth). */
export const MAX_CALL_DEPTH = 8;

/** The longest `regex` pattern run, and the longest value it is run on. */
const MAX_PATTERN = 200;
const MAX_REGEX_VALUE = 1000;
/** A repeated group that itself repeats (`(a+)+`): backtracking can take seconds. */
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]/;

/** A value that couldn't be worked out; A2UI's error codes. */
export class A2uiEvalError extends Error {
  constructor(
    readonly code: "EXECUTION_ERROR" | "EXPRESSION_ERROR",
    message: string,
  ) {
    super(message);
    this.name = "A2uiEvalError";
  }
}

/** What a function reads besides its args: the data, for `formatString`, and the locale. */
export interface FunctionContext {
  locale: string;
  /** Reads a pointer, absolute (`/a`) or relative to the template item. */
  read(pointer: string): unknown;
}

/** A link the person may open, from `openUrl`. Never opened while resolving. */
export interface OpenUrlRequest {
  openUrl: string;
}

const parsed = new Map<string, CalcNode | CalcError>();

/** One calc, over its named args; `null` when it can't be worked out. */
function calc(expression: unknown, args: Record<string, unknown>): CalcValue | null {
  if (typeof expression !== "string") return null;
  let node = parsed.get(expression);
  if (node === undefined) {
    try {
      node = parseCalc(expression);
    } catch (e) {
      node = e instanceof CalcError ? e : new CalcError("PARSE", String(e));
    }
    if (parsed.size > 500) parsed.clear();
    parsed.set(expression, node);
  }
  if (node instanceof CalcError) return null;
  try {
    const out = evalCalc(node, args);
    return typeof out === "number" && Number.isNaN(out) ? null : out;
  } catch (e) {
    if (e instanceof CalcError) return null;
    throw e;
  }
}

const WHOLE = /^\$\{([^{}]*)\}$/;
const PART = /\$\{([^{}]*)\}/g;

/** A `series` item for one row: each `${expr}` worked out over the row's values. */
function fillItem(item: unknown, vars: Record<string, unknown>): unknown {
  if (typeof item === "string") {
    const whole = WHOLE.exec(item);
    if (whole) return calc(whole[1], vars);
    return item.replace(PART, (_, expr: string) => String(calc(expr, vars) ?? ""));
  }
  if (Array.isArray(item)) return item.map((x) => fillItem(x, vars));
  if (item && typeof item === "object") {
    return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, fillItem(v, vars)]));
  }
  return item;
}

function series(args: Record<string, unknown>): unknown[] {
  const { count, item, variable, start, ...rest } = args;
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 0) return [];
  if (n > MAX_SERIES) throw new A2uiEvalError("EXECUTION_ERROR", `series makes at most ${MAX_SERIES} rows.`);
  const name = typeof variable === "string" && variable ? variable : "i";
  const first = start === undefined || start === null ? 1 : Number(start);
  return Array.from({ length: n }, (_, k) => fillItem(item, { ...rest, [name]: first + k }));
}

/** A value's text for `filter`: strings and numbers only; anything else has none. */
const searchText = (v: unknown): string | null =>
  typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : null;

/** The rows where one of `keys` (else any field) holds `query`, as plain text, ignoring case. */
function filter(args: Record<string, unknown>, locale: string): unknown[] {
  const { rows, query, keys } = args;
  if (!Array.isArray(rows)) return [];
  if (rows.length > MAX_SERIES) throw new A2uiEvalError("EXECUTION_ERROR", `filter takes at most ${MAX_SERIES} rows.`);
  const lower = (s: string) => s.toLocaleLowerCase(locale);
  const needle = lower(query === undefined || query === null ? "" : String(query).trim());
  if (needle === "") return rows;
  const fields = Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : null;
  const holds = (v: unknown) => {
    const text = searchText(v);
    return text !== null && lower(text).includes(needle);
  };
  return rows.filter((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return holds(row);
    const values = fields
      ? fields.filter((k) => Object.prototype.hasOwnProperty.call(row, k)).map((k) => (row as Record<string, unknown>)[k])
      : Object.values(row);
    return values.some(holds);
  });
}

const toNumber = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** A2UI's `DynamicBoolean` coercion: a check result counts by its `valid`. */
export function asBoolean(v: unknown): boolean {
  if (v && typeof v === "object" && "valid" in v) return Boolean((v as { valid: unknown }).valid);
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

const isEmpty = (v: unknown) =>
  v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

function formatString(template: unknown, ctx: FunctionContext): string {
  if (typeof template !== "string") return "";
  return template.replace(/(\\?)\$\{([^{}]*)\}/g, (match, escaped: string, pointer: string) => {
    if (escaped) return match.slice(1);
    const value = ctx.read(pointer.trim());
    return value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  });
}

function formatDate(value: unknown, format: unknown, locale: string): string | null {
  const date = new Date(value as string | number);
  if (Number.isNaN(date.getTime()) || typeof format !== "string") return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const month = (style: "short" | "long") => new Intl.DateTimeFormat(locale, { month: style }).format(date);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
  const h12 = date.getHours() % 12 || 12;
  const tokens: Record<string, string> = {
    yyyy: String(date.getFullYear()),
    YYYY: String(date.getFullYear()),
    MMMM: month("long"),
    MMM: month("short"),
    MM: pad(date.getMonth() + 1),
    M: String(date.getMonth() + 1),
    dd: pad(date.getDate()),
    d: String(date.getDate()),
    E: weekday,
    HH: pad(date.getHours()),
    H: String(date.getHours()),
    hh: pad(h12),
    h: String(h12),
    mm: pad(date.getMinutes()),
    ss: pad(date.getSeconds()),
    a: date.getHours() < 12 ? "AM" : "PM",
  };
  return format.replace(/yyyy|YYYY|MMMM|MMM|MM|M|dd|d|E|HH|H|hh|h|mm|ss|a/g, (t) => tokens[t]!);
}

/** Calls catalog function `name` with its args already resolved. */
export function callFunction(name: string, args: Record<string, unknown>, ctx: FunctionContext): unknown {
  switch (name) {
    case "calc": {
      const { expression, ...rest } = args;
      return calc(expression, rest);
    }
    case "series":
      return series(args);
    case "filter":
      return filter(args, ctx.locale);
    case "required":
      return !isEmpty(args.value);
    case "regex": {
      const pattern = String(args.pattern);
      const value = String(args.value ?? "");
      // The Host refuses these; never run one that could hang the window.
      if (pattern.length > MAX_PATTERN || value.length > MAX_REGEX_VALUE || NESTED_REPEAT.test(pattern)) return false;
      try {
        return new RegExp(pattern).test(value);
      } catch {
        return false;
      }
    }
    case "length": {
      const n = String(args.value ?? "").length;
      return (args.min === undefined || n >= Number(args.min)) && (args.max === undefined || n <= Number(args.max));
    }
    case "numeric": {
      const n = toNumber(args.value);
      return n !== null && (args.min === undefined || n >= Number(args.min)) && (args.max === undefined || n <= Number(args.max));
    }
    case "email":
      return /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(String(args.value ?? ""));
    case "formatString":
      return formatString(args.value, ctx);
    case "formatNumber":
    case "formatCurrency": {
      const value = toNumber(args.value);
      if (value === null) return null;
      const decimals = toNumber(args.decimals);
      const options: Intl.NumberFormatOptions = { useGrouping: args.grouping === undefined ? true : asBoolean(args.grouping) };
      if (name === "formatCurrency") Object.assign(options, { style: "currency", currency: String(args.currency) });
      if (decimals !== null) Object.assign(options, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      try {
        return new Intl.NumberFormat(ctx.locale, options).format(value);
      } catch {
        return new Intl.NumberFormat(ctx.locale).format(value);
      }
    }
    case "formatDate":
      return formatDate(args.value, args.format, ctx.locale);
    case "pluralize": {
      const n = toNumber(args.value) ?? 0;
      if (n === 0 && args.zero !== undefined) return args.zero;
      const form = new Intl.PluralRules(ctx.locale).select(n);
      return args[form] ?? args.other;
    }
    case "openUrl":
      return { openUrl: String(args.url ?? "") } satisfies OpenUrlRequest;
    case "and":
      return Array.isArray(args.values) && args.values.every(asBoolean);
    case "or":
      return Array.isArray(args.values) && args.values.some(asBoolean);
    case "not":
      return !asBoolean(args.value);
  }
  throw new A2uiEvalError("EXECUTION_ERROR", `${name} is not an Agent UI function.`);
}

/** A value as text in the UI: a dash for one that couldn't be worked out. */
export function displayValue(value: unknown): string {
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
