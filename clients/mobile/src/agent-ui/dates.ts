/**
 * A DateTimeInput's value as A2UI keeps it (the desktop's form-field text:
 * `2026-12-11`, `09:05`, `2026-12-11T09:05`, in the phone's time zone) and as
 * the native picker takes it (a `Date`).
 */

export type DateMode = "date" | "time" | "datetime";

const pad = (n: number) => String(n).padStart(2, "0");

/** `date` written the way the surface keeps it. */
export function dateText(date: Date, mode: DateMode): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return mode === "date" ? day : mode === "time" ? time : `${day}T${time}`;
}

const PATTERNS: Record<DateMode, RegExp> = {
  date: /^(\d{4})-(\d{2})-(\d{2})$/,
  time: /^()()()(\d{2}):(\d{2})$/,
  datetime: /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/,
};

/** The date a surface's text names, or null when it names none (a time alone is today). */
export function parseDateText(text: string, mode: DateMode): Date | null {
  const m = PATTERNS[mode].exec(text);
  if (!m) return null;
  const today = new Date();
  const [y, mo, d] = mode === "time" ? [today.getFullYear(), today.getMonth() + 1, today.getDate()] : [+m[1]!, +m[2]!, +m[3]!];
  const [h, mi] = mode === "date" ? [0, 0] : [+m[4]!, +m[5]!];
  const date = new Date(y, mo - 1, d, h, mi);
  const same = date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d && date.getHours() === h && date.getMinutes() === mi;
  return same ? date : null;
}
