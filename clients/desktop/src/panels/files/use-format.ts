// Format file: the open file set out by the formatter for its language, as something the person typed: one step to take
// back, not saved. What an agent changed and nobody has looked at yet comes first: laid out anew it could not be told apart.

import { useEffect, useRef, useState } from "react";
import { hasCapability } from "@zwiim/sdk";
import { useController, useHost } from "@/lib/host-context";
import { useShortcut } from "@/lib/shortcuts";
import { plural } from "@/lib/utils";
import { formatJson, isJson } from "../editor/code/json";
import { indentOf, toDoc } from "../editor/code/text";
import { languageFor } from "@/lib/highlight";

/** How long what it did, or why it did not, stands in the status bar. */
const SAID_MS = 6_000;

/** There is a formatter for the file at `path`. */
export const canFormat = (path: string): boolean => isJson(path);

export function useFormat({
  workspaceId,
  path,
  on,
  canType,
  text,
  onFormatted,
}: {
  workspaceId: string;
  path: string;
  /** The file is on screen. */
  on: boolean;
  /** It can be typed into. */
  canType: boolean;
  /** As it is typed. */
  text: string | null;
  onFormatted(next: string): void;
}): { said: string | null; run(): void } {
  const controller = useController();
  const reviewed = useHost((s) => hasCapability(s.connection.compat, "workspace.review") && !!s.workspaces?.find((w) => w.workspace_id === workspaceId)?.is_git_repo);
  const [said, setSaid] = useState<string | null>(null);
  const now = useRef({ text, on: on && canType, onFormatted });
  now.current = { text, on: on && canType, onFormatted };
  /** Asked for again while it is under way, it goes on. */
  const running = useRef(false);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  /** Why it has to wait; null when nothing of the file is left to review. */
  async function toReview(): Promise<string | null> {
    if (!reviewed) return null;
    try {
      const { changes, kept_id, now_id } = await controller.client.request("review.file", { workspace_id: workspaceId, file: path });
      if (kept_id === now_id) return null;
      return `Review the ${changes.length ? plural(changes.length, "change", "changes") : "changes"} first`;
    } catch {
      return "Couldn’t see what is left to review. Try again";
    }
  }

  async function format() {
    const from = text;
    if (!on || from === null) return;
    if (!canFormat(path)) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const dot = name.lastIndexOf(".");
      return setSaid(dot > 0 ? `No formatter for ${name.slice(dot)} files` : `No formatter for ${name}`);
    }
    if (!canType) return setSaid("This file can’t be edited here");
    setSaid(null);
    const wait = await toReview();
    if (wait) return setSaid(wait);
    // Laid out for what is not there any more, it would take back what was typed since.
    if (!now.current.on || now.current.text !== from) return setSaid("The file changed while it was being formatted. Try again");
    const done = formatJson(from, indentOf(toDoc(from), languageFor(path)));
    if ("why" in done) return setSaid(`Couldn’t format: line ${done.line}, ${done.why.charAt(0).toLowerCase()}${done.why.slice(1)}`);
    if (done.text === from) return setSaid("Already formatted");
    now.current.onFormatted(done.text);
    setSaid("Formatted");
  }
  const run = () => {
    if (running.current) return;
    running.current = true;
    void format().finally(() => (running.current = false));
  };
  // With no formatter the key still answers (`run`), but the palette does not offer it.
  useShortcut("format-file", run, on && canType && canFormat(path));
  return { said, run };
}
