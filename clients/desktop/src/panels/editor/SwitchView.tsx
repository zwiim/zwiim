import { Code } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EDITOR_LABEL } from "@/constants";
import { hint } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/**
 * Opens a worktree in the Editor, from its Chat view; the Editor's title row leads back. `data-view-switch` is where focus
 * goes after a switch. In a container too narrow for it the text goes; the name stays.
 */
export function SwitchView({ className, onClick }: { className?: string; onClick(): void }) {
  return (
    <Button
      className={cn("h-7 shrink-0 gap-1.5 px-2", className)}
      size="xs"
      variant="outline"
      title={`${EDITOR_LABEL} (${hint("toggle-editor")})`}
      aria-label={EDITOR_LABEL}
      data-view-switch=""
      onClick={onClick}
    >
      <Code />
      <span className="@max-[340px]/switch:hidden">{EDITOR_LABEL}</span>
    </Button>
  );
}
