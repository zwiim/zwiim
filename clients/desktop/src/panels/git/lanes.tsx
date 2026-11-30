import type { GitLogRef } from "@zwiim/sdk";
import { Cloud, GitBranch, Tag } from "lucide-react";
import type { GraphRow } from "@/lib/git-graph";

/** A row's height, and the room each lane takes. */
export const ROW = 28;
export const LANE = 14;
/** Lanes drawn at most; a wider graph is cut at the edge, its rows still listed. */
export const MAX_LANES = 10;
const INSET = 10;

/** A lane's color: four theme tokens in turn. Names on the ref pills carry the meaning, never the color alone. */
export const laneColor = (lane: number) => `var(--lane-${(lane % 4) + 1})`;
const x = (lane: number) => INSET + lane * LANE;

/** The graph column's width for `lanes` lanes. */
export const columnWidth = (lanes: number) => INSET * 2 + (Math.min(lanes, MAX_LANES) - 1) * LANE;

/**
 * One row's band of the graph: lanes passing through, lines into and out of
 * the dot, and the dot. `wip` (uncommitted changes) is drawn dashed.
 */
export function LaneBand({ row, width, merge, wip }: { row: GraphRow; width: number; merge: boolean; wip: boolean }) {
  const mid = ROW / 2;
  const curve = (x1: number, y1: number, x2: number, y2: number) =>
    x1 === x2
      ? `M${x1} ${y1}V${y2}`
      : `M${x1} ${y1}C${x1} ${y1 + (y2 - y1) * 0.7} ${x2} ${y1 + (y2 - y1) * 0.3} ${x2} ${y2}`;
  const cx = x(row.lane);
  const color = laneColor(row.lane);
  const edge = columnWidth(width);
  return (
    <svg aria-hidden width={columnWidth(width)} height={ROW} className="shrink-0 overflow-hidden" fill="none" strokeWidth={1.6}>
      {row.through.map((k) => (
        <path key={`t${k}`} d={curve(x(k), 0, x(k), ROW)} stroke={laneColor(k)} />
      ))}
      {row.incoming.map((l) => (
        <path key={`i${l.from}`} d={curve(x(l.from), 0, cx, mid)} stroke={laneColor(Math.max(l.from, l.to))} />
      ))}
      {row.outgoing.map((l) => (
        <path
          key={`o${l.to}`}
          d={curve(cx, mid, x(l.to), ROW)}
          stroke={laneColor(Math.max(l.from, l.to))}
          strokeDasharray={wip ? "3 3" : undefined}
        />
      ))}
      {row.width > MAX_LANES && (
        // More lanes than fit: a chevron at the cut edge, in the row's color when its own dot is past it.
        <path
          data-more-lanes=""
          d={`M${edge - 6} ${mid - 3.5}l3 3.5l-3 3.5`}
          stroke={row.lane >= MAX_LANES ? color : "var(--faint)"}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {row.cut > 0 && <path d={`M${cx} ${mid}v${mid - 3}`} stroke={color} strokeDasharray="2 2" opacity={0.6} />}
      {wip ? (
        <circle cx={cx} cy={mid} r={4.5} fill="var(--background)" stroke={color} strokeDasharray="2.4 2" />
      ) : merge ? (
        <>
          <circle cx={cx} cy={mid} r={4.5} fill="var(--background)" stroke={color} strokeWidth={1.8} />
          <circle cx={cx} cy={mid} r={1.8} fill={color} />
        </>
      ) : (
        <circle cx={cx} cy={mid} r={4} fill={color} stroke="var(--background)" strokeWidth={2} />
      )}
    </svg>
  );
}

const KIND_LABEL: Record<GitLogRef["kind"], string> = {
  head: "Checked out",
  local: "Branch",
  remote: "Remote branch",
  tag: "Tag",
};

/** A branch, remote branch or tag at a commit. The checked-out branch and local branches take the row's lane color. */
export function RefPill({ gitRef, lane }: { gitRef: GitLogRef; lane: number }) {
  const tinted = gitRef.kind === "head" || gitRef.kind === "local";
  const Icon = gitRef.kind === "remote" ? Cloud : gitRef.kind === "tag" ? Tag : GitBranch;
  return (
    <span
      className={
        "text-2xs inline-flex h-4.5 max-w-40 shrink-0 items-center gap-1 rounded-chip px-1.5 font-medium " +
        (tinted ? "" : "text-muted-foreground ring-border ring-1 ring-inset")
      }
      style={
        tinted
          ? { color: laneColor(lane), backgroundColor: `color-mix(in srgb, ${laneColor(lane)} 14%, transparent)` }
          : undefined
      }
      title={`${KIND_LABEL[gitRef.kind]}: ${gitRef.name}`}
    >
      <Icon className="size-2.5 shrink-0" aria-hidden strokeWidth={2.2} />
      <span className="sr-only">{KIND_LABEL[gitRef.kind]}: </span>
      <span className="truncate">{gitRef.name}</span>
    </span>
  );
}
