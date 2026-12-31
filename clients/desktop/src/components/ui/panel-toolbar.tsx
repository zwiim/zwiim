import type { ReactNode } from "react";

/** The strip at the top of a panel: its tools in a row, a hairline below. 36px. */
export function PanelToolbar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="toolbar" aria-label={label} className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-2">
      {children}
    </div>
  );
}
