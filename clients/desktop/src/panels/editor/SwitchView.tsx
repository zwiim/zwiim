import { Code, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BACK_TO_CHAT, EDITOR_LABEL } from "@/constants";
import { hint } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/**
 * Switches a worktree between its two views. The one on screen is always the way to the other, in the same corner
 * (`data-view-switch`, where focus goes after a switch). In a container too narrow for it the text goes; the name stays.
 */
export function SwitchView({ to, className, onClick }: { to: "editor" | "chat"; className?: string; onClick(): void }) {
  const label = to === "editor" ? EDITOR_LABEL : BACK_TO_CHAT;
  const Icon = to === "editor" ? Code : MessageSquare;
  return (
    <Button
      className={cn("h-7 shrink-0 gap-1.5 px-2", className)}
      size="xs"
      variant="outline"
      title={`${label} (${hint("toggle-editor")})`}
      aria-label={label}
      data-view-switch=""
      onClick={onClick}
    >
      <Icon />
      <span className="@max-[340px]/switch:hidden">{label}</span>
    </Button>
  );
}
