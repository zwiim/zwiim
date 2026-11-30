// An image's two sides, before and after, each with its size.

import { useState } from "react";
import type { DiffFile } from "@zwiim/sdk";
import { imageMime } from "@zwiim/preview";
import { cn } from "@/lib/utils";

/** Bytes in base64 `data`. */
function decodedSize(data: string): number {
  const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - pad;
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function Side({ label, data, mime, missing, tone }: { label: string; data: string | null; mime: string; missing: string; tone: string }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const caption = [label, size && `${size.w} × ${size.h}`, data && bytes(decodedSize(data))].filter(Boolean).join(" · ");
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <figcaption className="text-faint text-xs">{caption}</figcaption>
      <div className={cn("bg-muted grid min-h-24 place-items-center overflow-hidden rounded-sm", data && cn("ring-2", tone))}>
        {data ? (
          <img
            className="max-h-72 max-w-full object-contain"
            src={`data:${mime};base64,${data}`}
            alt={label}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          />
        ) : (
          <span className="text-faint p-4 text-xs">{missing}</span>
        )}
      </div>
    </figure>
  );
}

export function ImageDiff({
  path,
  change,
  images,
}: {
  path: string;
  change: DiffFile["change"];
  images: { before: string | null; after: string | null };
}) {
  const mime = imageMime(path) || "application/octet-stream";
  return (
    <div className="grid grid-cols-2 gap-3 p-3.5" data-testid="image-diff">
      <Side label="Before" data={images.before} mime={mime} tone="ring-destructive" missing={change === "added" ? "New image" : "Too large to show"} />
      <Side label="After" data={images.after} mime={mime} tone="ring-done" missing={change === "deleted" ? "Deleted" : "Too large to show"} />
    </div>
  );
}
