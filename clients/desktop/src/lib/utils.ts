// Modified from upstream Apache-2.0 source; see NOTICE.
import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Our `@theme` names that Tailwind does not have. Without them the merger reads `text-ui` as a text color
 * (and drops it next to `text-foreground`) and treats `rounded-control` as unrelated to `rounded-card`.
 * design-lint checks this list against styles.css.
 */
export const mergeTheme = {
  text: ["2xs", "ui", "body", "code"],
  radius: ["chip", "control", "popover", "card", "dialog", "composer", "bubble", "pip"],
};

const twMerge = extendTailwindMerge({ extend: { theme: mergeTheme } });

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** "1 change", "3 changes": `n` and the word for it. */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
