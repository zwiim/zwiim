// Git's status codes and dates, in words.

const STATUS: Record<string, { label: string; className: string }> = {
  // Only additions and deletions carry colour; brand stays reserved for "needs you".
  M: { label: "Modified", className: "text-foreground" },
  A: { label: "Added", className: "text-done" },
  D: { label: "Deleted", className: "text-destructive" },
  R: { label: "Renamed", className: "text-muted-foreground" },
  C: { label: "Copied", className: "text-muted-foreground" },
  T: { label: "Type changed", className: "text-foreground" },
  U: { label: "Conflict", className: "text-destructive" },
  "??": { label: "Untracked", className: "text-muted-foreground" },
};

/** A porcelain status code (`M`, `MM`, `??`, `UU` …) in words. */
export function statusLabel(code: string): { letter: string; label: string; className: string } {
  if (code === "??") return { letter: "U", ...STATUS["??"]! };
  if (code.includes("U") || code === "AA" || code === "DD") return { letter: "!", ...STATUS.U! };
  const letter = code.trim()[0] ?? "?";
  return { letter, ...(STATUS[letter] ?? { label: code, className: "text-muted-foreground" }) };
}

/** "3 min ago", "yesterday", or the date for anything older than a week. */
export function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(then).toLocaleDateString();
}
