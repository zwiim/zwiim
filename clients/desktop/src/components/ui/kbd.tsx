import { formatShortcut } from "@/lib/platform";

/** A shortcut written `Mod+Shift+F`, shown as this platform's keys (`⌘⇧F` on a Mac). */
export function Kbd({ keys }: { keys: string }) {
  return (
    <kbd className="text-muted-foreground rounded-chip border-border border px-1 font-sans text-2xs">
      {formatShortcut(keys)}
    </kbd>
  );
}
