import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { basename } from "@/lib/diff";
import type { Changed } from "./follow";

/** The file that changed last, and its line: seen even while it is not followed. */
export function ChangedPlace({ at, onOpen }: { at: Changed; onOpen(at: Changed): void }) {
  const place = at.line ? `${basename(at.path)}:${at.line}` : basename(at.path);
  return (
    <Tooltip content={`Changed last: ${at.path}`}>
      <Button className="text-muted-foreground h-7 shrink-0 px-2 font-mono @max-[400px]/switch:hidden" size="xs" variant="ghost" aria-label={`${place}, changed last`} onClick={() => onOpen(at)}>
        <span className="max-w-48 truncate" data-testid="follow-place">
          {place}
        </span>
      </Button>
    </Tooltip>
  );
}

/** Goes along with the agent from file to file, while it works. In a bar too narrow the text goes; the name stays. */
export function FollowButton({ agent, on, onChange }: { agent: string; on: boolean; onChange(on: boolean): void }) {
  const label = `Follow ${agent}`;
  return (
    <Tooltip content={on ? "Shows each file as it changes. Click, scroll or type in the code to stop." : `Show each file as ${agent} changes it`}>
      <Button
        className="h-7 shrink-0 gap-1.5 px-2"
        size="xs"
        variant={on ? "secondary" : "ghost"}
        aria-label={label}
        aria-pressed={on}
        onClick={() => onChange(!on)}
      >
        <Eye className={on ? "text-brand" : undefined} />
        <span className="@max-[560px]/switch:hidden">{label}</span>
      </Button>
    </Tooltip>
  );
}
