/** Numbers written for the person, in their locale. */

import { displayValue } from "./functions";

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
