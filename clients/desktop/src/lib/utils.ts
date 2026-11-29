// Modified from upstream Apache-2.0 source; see NOTICE.
import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach the merger our `@theme` names, or it reads `text-ui` as a text color (and drops it next to
// `text-foreground`) and treats `rounded-control` as unrelated to `rounded-card`.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["2xs", "ui", "body"],
      radius: ["chip", "control", "popover", "card", "dialog", "composer", "bubble"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
