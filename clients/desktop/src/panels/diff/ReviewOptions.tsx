import { useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuSwitch } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";

/** The review's ⋯: how lines show, and every card at once. */
export function ReviewOptions({
  hideWhitespace,
  wrap,
  whole,
  onHideWhitespace,
  onWrap,
  onWhole,
  onExpandAll,
  onCollapseAll,
  onAllViewed,
}: {
  hideWhitespace: boolean;
  wrap: boolean;
  whole: boolean;
  onHideWhitespace(on: boolean): void;
  onWrap(on: boolean): void;
  onWhole(on: boolean): void;
  onExpandAll(): void;
  onCollapseAll(): void;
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
        {toggle("Hide whitespace changes", hideWhitespace, onHideWhitespace)}
        {toggle("Wrap long lines", wrap, onWrap)}
        {toggle("Show whole files", whole, onWhole)}
        <div className="bg-border my-1 h-px" role="separator" />
        <MenuItem onSelect={onExpandAll}>Expand all files</MenuItem>
        <MenuItem onSelect={onCollapseAll}>Collapse all files</MenuItem>
        <MenuItem onSelect={onAllViewed}>Mark all as viewed</MenuItem>
      </Menu>
    </div>
  );
}
