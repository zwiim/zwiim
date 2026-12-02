// The file changed on disk under unsaved typing: a banner asks what to keep,
// and nothing is replaced until the person says.

import { useState } from "react";
import type { FileContent } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import type { Typed } from "./use-file-load";
import { Banner } from "./ViewerParts";

export function useConflict({
  conflict,
  setConflict,
  typed,
  setTyped,
  show,
}: {
  conflict: { theirs: FileContent } | null;
  setConflict(c: null): void;
  typed: Typed | null;
  setTyped(t: Typed | null): void;
  /** Show this as the file. */
  show(file: FileContent): void;
}) {
  const [comparing, setComparing] = useState(false);
  const settle = (file: FileContent, next: Typed | null) => {
    show(file);
    setTyped(next);
    setConflict(null);
    setComparing(false);
  };
  return {
    comparing,
    setComparing,
    /** Keep the typed text over what the file is now: Save will write it. */
    keepMine() {
      if (!conflict || !typed) return;
      const { theirs } = conflict;
      settle(theirs, typed.text === theirs.content ? null : { source: theirs.content, etag: theirs.etag, text: typed.text });
    },
    /** Drop the typing for what the file is now. */
    useTheirs() {
      if (conflict) settle(conflict.theirs, null);
    },
    /** Leaving editing during a conflict shows the file as it is now, not as it was read. */
    revert() {
      if (conflict) settle(conflict.theirs, null);
      else setComparing(false);
    },
  };
}

export function ConflictBanner({
  comparing,
  onCompare,
  onKeepMine,
  onUseTheirs,
}: {
  comparing: boolean;
  onCompare(): void;
  onKeepMine(): void;
  onUseTheirs(): void;
}) {
  return (
    <Banner
      tone="warn"
      actions={
        <>
          <Button size="xs" variant="ghost" aria-pressed={comparing} onClick={onCompare}>
            Compare
          </Button>
          <Button size="xs" variant="outline" onClick={onKeepMine}>
            Keep mine
          </Button>
          <Button size="xs" variant="outline" onClick={onUseTheirs}>
            Use agent's version
          </Button>
        </>
      }
    >
      <span className="font-medium">The agent changed this file while you were editing.</span> Your edits are not saved yet.
    </Banner>
  );
}
