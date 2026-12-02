// Lane layout for the Git tab's commit graph. Pure: rows in, lanes out.
//
// Rows come newest first, as `git.log` lists them (with `all_branches`, never
// a parent before its children). Each row gets a lane for its dot and the
// lines it draws inside its own band: lines coming in from the row above,
// lines leaving for the row below, and lanes passing straight through. A row
// draws only its own band, so a long list can be drawn a window at a time.

/** One commit as the layout needs it. */
export interface GraphCommit {
  id: string;
  /** First parent first. */
  parents: readonly string[];
}

/** A line inside one row's band, from lane `from` to lane `to`. Its color is the outer lane's. */
export interface GraphLine {
  from: number;
  to: number;
}

export interface GraphRow {
  /** The dot's lane. */
  lane: number;
  /** Lines from the top edge to the dot (`to` is the dot's lane). */
  incoming: GraphLine[];
  /** Lines from the dot to the bottom edge (`from` is the dot's lane). */
  outgoing: GraphLine[];
  /** Lanes drawn straight from the top edge to the bottom edge. */
  through: number[];
  /** Parents outside the list (past its end, or listed above their child): their line stops just under the dot. */
  cut: number;
  /** Lanes the band needs. */
  width: number;
}

export interface GraphLayout {
  rows: GraphRow[];
  /** Lanes the widest row needs. */
  width: number;
}

/**
 * Lays `commits` out in lanes. A commit takes the lane its child left for it,
 * else the first free lane. Its first parent continues its lane, so lines
 * meet at the commit their branch started from; each other parent joins a
 * lane already waiting for it or takes the first free one. Lanes free up when their line
 * ends and are reused from the left, so the graph is only as wide as the
 * lines open at once. A parent not in the list, or listed above its child,
 * holds no lane.
 */
export function layoutGraph(commits: readonly GraphCommit[]): GraphLayout {
  const index = new Map<string, number>();
  commits.forEach((c, i) => {
    if (!index.has(c.id)) index.set(c.id, i);
  });
  /** What each lane waits for: a commit id, or null when free. */
  let lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  let width = 0;

  commits.forEach((commit, i) => {
    const before = lanes;
    // Every lane waiting for this commit ends at its dot.
    const waiting = before.flatMap((id, k) => (id === commit.id ? [k] : []));
    const lane = waiting[0] ?? firstFree(before);
    const incoming = waiting.map((k) => ({ from: k, to: lane }));

    const after = before.map((id) => (id === commit.id ? null : id));
    while (after.length <= lane) after.push(null);

    const outgoing: GraphLine[] = [];
    let cut = 0;
    commit.parents.forEach((parent, p) => {
      const at = index.get(parent);
      if (at === undefined || at <= i) {
        cut++;
        return;
      }
      // The first parent continues this lane down to it, even when another
      // lane already leads there: the lines meet at the parent, where the
      // branch started. Another parent joins a lane already leading there.
      const already = p === 0 ? -1 : after.indexOf(parent);
      if (already >= 0) {
        outgoing.push({ from: lane, to: already });
        return;
      }
      const to = after[lane] === null ? lane : firstFree(after);
      if (to === after.length) after.push(null);
      after[to] = parent;
      outgoing.push({ from: lane, to });
    });

    // Lanes neither ending nor starting here pass straight through.
    const through = before.flatMap((id, k) => (id !== null && id !== commit.id ? [k] : []));

    while (after.length > 0 && after[after.length - 1] === null) after.pop();
    lanes = after;

    const used = Math.max(lane, ...incoming.map((l) => l.from), ...outgoing.map((l) => l.to), ...through);
    rows.push({ lane, incoming, outgoing, through, cut, width: used + 1 });
    width = Math.max(width, used + 1);
  });
  return { rows, width };
}

function firstFree(lanes: readonly (string | null)[]): number {
  const i = lanes.indexOf(null);
  return i < 0 ? lanes.length : i;
}
