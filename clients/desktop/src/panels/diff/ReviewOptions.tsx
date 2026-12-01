import { useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuSwitch } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";

/** The review's ⋯: how lines show, and marking every file viewed. */
export function ReviewOptions({
  hideWhitespace,
  wrap,
  whole,
  split,
  onSplit,
  onHideWhitespace,
  onWrap,
  onWhole,
  onAllViewed,
}: {
  hideWhitespace: boolean;
  wrap: boolean;
  whole: boolean;
  /** Split side by side; the header's own switch for it shows only where it has room. */
  split: boolean;
  onSplit(on: boolean): void;
  onHideWhitespace(on: boolean): void;
  onWrap(on: boolean): void;
  onWhole(on: boolean): void;
  onAllViewed(): void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const toggle = (label: string, on: boolean, set: (on: boolean) => void, className?: string) => (
    <MenuItem aria-label={`${label}: ${on ? "on" : "off"}`} className={className} onSelect={() => set(!on)}>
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
        {toggle("Split side by side", split, onSplit, "@xl:hidden")}
        {toggle("Hide whitespace changes", hideWhitespace, onHideWhitespace)}
        {toggle("Wrap long lines", wrap, onWrap)}
        {toggle("Show whole files", whole, onWhole)}
        <div className="bg-border my-1 h-px" role="separator" />
        <MenuItem onSelect={onAllViewed}>Mark all as viewed</MenuItem>
      </Menu>
    </div>
  );
}
