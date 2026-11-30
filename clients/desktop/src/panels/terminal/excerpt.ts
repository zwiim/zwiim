import type { PageBlock } from "@/lib/page-handoff";

/** The most of a terminal's output one hand-off carries: lines, and UTF-8 bytes. */
export const EXCERPT_MAX_LINES = 80;
export const EXCERPT_MAX_BYTES = 8_000;

const bytes = (s: string) => new TextEncoder().encode(s).length;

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
  if (from === "end") kept.reverse();
  return { text: kept.join("\n"), cut: kept.length < all.length };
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
