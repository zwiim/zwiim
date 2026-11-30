import type { PageBlock } from "@/lib/page-handoff";

/** The most of a terminal's output one hand-off carries: lines, and UTF-8 bytes. */
export const EXCERPT_MAX_LINES = 80;
export const EXCERPT_MAX_BYTES = 8_000;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** The start (or end) of `line` that fits in `max` UTF-8 bytes, whole characters only. */
function cut(line: string, max: number, keep: "start" | "end"): string {
  const chars = [...line];
  if (keep === "end") chars.reverse();
  let out = "";
  let size = 0;
  for (const ch of chars) {
    size += bytes(ch);
    if (size > max) break;
    out = keep === "end" ? ch + out : out + ch;
  }
  return out;
}

/**
 * Raw terminal output as the text it shows: escape sequences (colours, cursor
 * moves, titles, hyperlinks) dropped, and a line a carriage return rewrote
 * read as its last version.
 */
export function plainText(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()][0-9A-Za-z]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .split("\n")
    .map((line) => {
      const parts = line.replace(/\r+$/, "").split("\r");
      return parts[parts.length - 1]!.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    })
    .join("\n");
}

/**
 * Lines of `text` within both caps: its last ones (`from: "end"`, what led to
 * a failure) or its first (a selection). Never the whole scrollback.
 */
export function excerpt(text: string, from: "start" | "end" = "end"): { text: string; cut: boolean } {
  const all = text.replace(/\s+$/, "").split("\n");
  const lines = from === "end" ? [...all].reverse() : all;
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    const next = bytes(line) + 1;
    if (kept.length >= EXCERPT_MAX_LINES || size + next > EXCERPT_MAX_BYTES) break;
    kept.push(line);
    size += next;
  }
  // One line over the byte cap on its own still goes, cut to fit, rather than nothing.
  if (kept.length === 0 && lines.length > 0) kept.push(cut(lines[0]!, EXCERPT_MAX_BYTES, from === "end" ? "end" : "start"));
  if (from === "end") kept.reverse();
  const whole = kept.length === all.length && kept[kept.length - 1] === all[all.length - 1] && kept[0] === all[0];
  return { text: kept.join("\n"), cut: !whole };
}

const fenced = (text: string) => {
  const fence = text.includes("```") ? "~~~" : "```";
  return `${fence}\n${text}\n${fence}`;
};

/** Selected terminal output, for a chat's next message. */
export function selectionBlock(name: string, selection: string): Omit<PageBlock, "id"> {
  const { text, cut } = excerpt(selection, "start");
  return {
    kind: "terminal",
    label: `Terminal · ${name}`,
    text: `From the terminal \`${name}\`${cut ? " (the start of what was selected)" : ""}:\n${fenced(text)}`,
  };
}

/** A failed terminal's last lines and a request to fix it, for a chat's next message. */
export function fixBlock(name: string, code: number, output: string): Omit<PageBlock, "id"> {
  // Not the "[process exited]" line the view adds: the program never printed it.
  const { text, cut } = excerpt(output.replace(/\n?\[process exited\]\s*$/, ""), "end");
  return {
    kind: "terminal",
    label: `${name} · exit ${code}`,
    text: `\`${name}\` failed with exit code ${code}. Its ${cut ? "last " : ""}output:\n${fenced(text)}\nCan you fix it?`,
  };
}
