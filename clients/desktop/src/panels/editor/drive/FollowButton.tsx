import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";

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
