import type { ReactNode } from "react";

/** The strip at the top of a panel: its tools in a row, a hairline below. 36px, or what the column it is in asks for (`--toolbar`). */
export function PanelToolbar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="toolbar" aria-label={label} className="border-border flex h-(--toolbar,2.25rem) shrink-0 items-center gap-2 border-b px-2">
      {children}
    </div>
  );
}
