import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Where find stands: the match shown (1-based) of how many; `index` 0 when there are too many to count. */
export interface FindResults {
  index: number;
  count: number;
}

/**
 * Find in the terminal (⌘F), over its top-right corner: Enter goes to the
 * next match, Shift+Enter the previous, Esc closes and gives the terminal its focus back.
 */
export function FindBar({
  results,
  onFind,
  onClose,
}: {
  results: FindResults | null;
  onFind(query: string, backwards: boolean, incremental: boolean): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const said = !query
    ? ""
    : !results || results.count === 0
      ? "No results"
      : results.index > 0
        ? `${results.index} of ${results.count}`
        : `${results.count}+`;
  return (
    <div
      role="search"
      aria-label="Find in terminal"
      className="bg-popover border-border rounded-popover shadow-pop absolute top-2 right-2 z-10 flex h-8 items-center gap-1 border pr-1 pl-2"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
      <input
        ref={field}
        aria-label="Find in terminal"
        className="text-ui w-32 bg-transparent outline-none"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          onFind(e.target.value, false, true);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          onFind(query, e.shiftKey, false);
        }}
      />
      <span className="text-muted-foreground min-w-10 text-xs tabular-nums" aria-live="polite">
        {said}
      </span>
      <Button size="icon-sm" variant="ghost" aria-label="Previous match" disabled={!query} onClick={() => onFind(query, true, false)}>
        <ChevronUp />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Next match" disabled={!query} onClick={() => onFind(query, false, false)}>
        <ChevronDown />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Close find" onClick={onClose}>
        <X />
      </Button>
    </div>
  );
}
