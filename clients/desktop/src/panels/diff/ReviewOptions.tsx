import { useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuSwitch } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";

/** The review's ⋯: Split (where the header has no room for it), whitespace, and marking every file viewed. */
export function ReviewOptions({
  hideWhitespace,
  split,
  onSplit,
  narrow,
  onHideWhitespace,
  onAllViewed,
}: {
  hideWhitespace: boolean;
  /** Split side by side; the header's own switch for it shows only where it has room. */
  split: boolean;
  onSplit(on: boolean): void;
  /** The header has no room for its Split switch, so the menu carries it. */
  narrow: boolean;
  onHideWhitespace(on: boolean): void;
  onAllViewed(): void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const toggle = (label: string, on: boolean, set: (on: boolean) => void) => (
    <MenuItem aria-label={`${label}: ${on ? "on" : "off"}`} onSelect={() => set(!on)}>
      {label}
      <MenuSwitch on={on} />
    </MenuItem>
  );
  return (
    <div className="relative">
      <Tooltip content="View options">
        <Button
          ref={anchor}
          size="icon-sm"
          variant="ghost"
          aria-label="View options"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <MoreHorizontal />
        </Button>
      </Tooltip>
      <Menu open={open} anchor={anchor} side="bottom" align="end" label="View options" className="w-60" onClose={() => setOpen(false)}>
        {narrow && toggle("Split side by side", split, onSplit)}
        {toggle("Hide whitespace changes", hideWhitespace, onHideWhitespace)}
        <div className="bg-border my-1 h-px" role="separator" />
        <MenuItem onSelect={onAllViewed}>Mark all as viewed</MenuItem>
      </Menu>
    </div>
  );
}
