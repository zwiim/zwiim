import * as React from "react";
import { cn } from "@/lib/utils";
import { fieldClass } from "./input";

const MIN_ROWS = 3;

export function Textarea({
  className,
  invalid,
  rows,
  ...props
}: React.ComponentProps<"textarea"> & { invalid?: boolean }) {
  return (
    <textarea
      rows={Math.max(MIN_ROWS, rows ?? MIN_ROWS)}
      aria-invalid={invalid ? true : undefined}
      className={cn(fieldClass, "min-h-16 resize-y py-1.5", className)}
      {...props}
    />
  );
}
