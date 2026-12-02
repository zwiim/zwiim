import * as React from "react";
import { cn } from "@/lib/utils";

/** The shared field surface (32px, 8px radius); `Textarea` reuses it. */
export const fieldClass =
  "border-input bg-background text-ui placeholder:text-muted-foreground w-full min-w-0 rounded-control border px-3 transition-[border-color,box-shadow] duration-120 ease-std disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive";

export function Input({
  className,
  invalid,
  ...props
}: React.ComponentProps<"input"> & { invalid?: boolean }) {
  return (
    <input
      aria-invalid={invalid ? true : undefined}
      className={cn(fieldClass, "h-8", className)}
      {...props}
    />
  );
}
