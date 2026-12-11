// Agent UI's Chart on the phone: bar, line, area, pie, donut, scatter or
// radar over a list of row objects, drawn with react-native-svg in the
// phone's series colors. A tap picks the nearest point and writes its values
// under the chart; screen readers hear the numbers. Data that isn't rows
// draws an empty chart, not an error.

import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Circle, G, Line, Path, Polygon, Rect, Text as SvgText } from "react-native-svg";
import { chartPoints, chartSpec, formatValue, type ChartPoint, type ChartSeries, type ChartSpec } from "@zwiim/agent-ui";
import { T } from "../ui/components";
import { fonts, radius, seriesColors, space } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { niceTicks, valueRange } from "./scale";
import { useProps, type PartProps } from "./surface";

const HEIGHT = 200;
/** Room for the value axis's labels on the left, and the category labels under the plot. */
const GUTTER = { left: 44, bottom: 22, top: 8, right: 8 };
/** About this many value ticks; a category label needs about this much width. */
const TICKS = 4;
const LABEL_WIDTH = 56;
const AXIS_FONT = 10;
/** The most rows read out to a screen reader. */
const SPOKEN_ROWS = 20;
/** An area's fill under its line. */
const AREA_OPACITY = 0.18;
/** The share of a category's band its bars take, and how far the unpicked ones dim. */
const BAR_SHARE = 0.7;
const UNPICKED_OPACITY = 0.5;
/** A category label longer than this is cut, with an ellipsis. */
const LABEL_CHARS = 10;

const axisLabel = (text: string) => (text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS - 1)}…` : text);

/** A scatter's x: each row's number on a round axis; rows without one aren't drawn. */
function scatterAxis(points: readonly ChartPoint[], width: number) {
  const xs = points.flatMap((p) => (p.xValue === null ? [] : [p.xValue]));
  if (xs.length === 0) return null;
  const ticks = niceTicks(Math.min(...xs), Math.max(...xs), TICKS, false);
  const lo = ticks[0]!;
  const hi = ticks.at(-1)!;
  const plot = width - GUTTER.left - GUTTER.right;
  return { ticks, at: (v: number) => GUTTER.left + ((v - lo) / (hi - lo)) * plot };
}

type Draw = {
  spec: ChartSpec;
  points: ChartPoint[];
  series: ChartSeries[];
  width: number;
  colors: readonly string[];
  short: (v: unknown) => string;
  picked: number | null;
};

const num = (p: ChartPoint | undefined, key: string) => (p && typeof p[key] === "number" ? (p[key] as number) : null);

export function AgentChart({ c, scope }: PartProps) {
  const theme = useTheme();
  const { state, get } = useProps(c, scope);
  const spec = chartSpec(c, state, scope);
  const { series, points } = chartPoints(spec, get("data"));
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const full = formatValue(spec, state.locale);
  const short = formatValue(spec, state.locale, true);
  const colors = seriesColors(theme);
  const empty = points.length === 0 || series.length === 0;
  const round = spec.kind === "pie" || spec.kind === "donut";
  const at = picked !== null && picked < points.length ? picked : null;

  const spoken = [
    spec.title || "Chart",
    ...points.slice(0, SPOKEN_ROWS).map((p) => `${p.x}: ${series.map((s) => `${s.label} ${full(p[s.key])}`).join(", ")}`),
  ].join(". ");

  // A tap picks the nearest category (by angle on a pie, by position elsewhere).
  const pick = (x: number, y: number) => {
    if (empty || width <= 0) return;
    if (round || spec.kind === "radar") {
      const angle = (Math.atan2(y - HEIGHT / 2, x - width / 2) + Math.PI / 2 + 2 * Math.PI) % (2 * Math.PI);
      if (spec.kind === "radar") return setPicked(Math.round((angle / (2 * Math.PI)) * points.length) % points.length);
      const values = points.map((p) => Math.max(0, num(p, series[0]!.key) ?? 0));
      const total = values.reduce((a, b) => a + b, 0) || 1;
      let sum = 0;
      const slice = values.findIndex((v) => (sum += v) / total >= angle / (2 * Math.PI));
      return setPicked(slice < 0 ? values.length - 1 : slice);
    }
    const scatter = spec.kind === "scatter" ? scatterAxis(points, width) : null;
    if (scatter) {
      let best: number | null = null;
      points.forEach((p, i) => {
        if (p.xValue !== null && (best === null || Math.abs(scatter.at(p.xValue) - x) < Math.abs(scatter.at(points[best]!.xValue!) - x))) best = i;
      });
      return setPicked(best);
    }
    const plot = width - GUTTER.left - GUTTER.right;
    const share = (x - GUTTER.left) / plot;
    const index = spec.kind === "bar" ? Math.floor(share * points.length) : Math.round(share * (points.length - 1));
    setPicked(Math.min(Math.max(index, 0), points.length - 1));
  };

  const draw: Draw = { spec, points, series, width, colors, short, picked: at };
  return (
    <View style={styles.stack}>
      {spec.title ? <T variant="callout">{spec.title}</T> : null}
      {empty ? (
        <View style={[styles.empty, { borderColor: theme.lineStrong }]}>
          <T variant="callout" color={theme.mut}>
            No data to chart.
          </T>
        </View>
      ) : (
        <Pressable
          accessible
          accessibilityRole="image"
          accessibilityLabel={spoken}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          onPress={(e) => pick(e.nativeEvent.locationX, e.nativeEvent.locationY)}
          style={{ height: HEIGHT }}
        >
          {width > 0 && (
            <Svg width={width} height={HEIGHT}>
              {round ? <Pie {...draw} /> : spec.kind === "radar" ? <Radar {...draw} /> : <Cartesian {...draw} />}
            </Svg>
          )}
        </Pressable>
      )}
      {!empty && (round || series.length > 1) && (
        <View style={styles.legend}>
          {(round ? points.map((p, i) => ({ label: p.x, color: colors[i % colors.length]! })) : series.map((s, i) => ({ label: s.label, color: colors[i % colors.length]! }))).map(
            (item, i) => (
              <View key={i} style={styles.legendItem}>
                <View style={[styles.swatch, { backgroundColor: item.color }]} />
                <T variant="callout" color={theme.mut}>
                  {item.label}
                </T>
              </View>
            ),
          )}
        </View>
      )}
      {at !== null && (
        <View style={[styles.readout, { backgroundColor: theme.raised }]}>
          <T variant="callout" style={styles.medium}>
            {points[at]!.x}
          </T>
          {series.map((s, i) => (
            <View key={s.key} style={styles.legendItem}>
              <View style={[styles.swatch, { backgroundColor: colors[i % colors.length] }]} />
              <T variant="callout" color={theme.mut} style={styles.flex}>
                {s.label}
              </T>
              <T variant="callout" style={styles.tabular}>
                {full(points[at]![s.key])}
              </T>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** Bars, lines, areas or dots over categories, with a value axis on the left. */
function Cartesian({ spec, points, series, width, colors, short, picked }: Draw) {
  const theme = useTheme();
  const keys = series.map((s) => s.key);
  const stacked = !!spec.stacked && (spec.kind === "bar" || spec.kind === "area");
  const [lo, hi] = valueRange(points, keys, stacked);
  const ticks = niceTicks(lo, hi, TICKS);
  const min = ticks[0]!;
  const max = ticks.at(-1)!;
  const plotW = width - GUTTER.left - GUTTER.right;
  const plotH = HEIGHT - GUTTER.top - GUTTER.bottom;
  const y = (v: number) => GUTTER.top + (1 - (v - min) / (max - min)) * plotH;
  const band = plotW / points.length;
  const scatter = spec.kind === "scatter" ? scatterAxis(points, width) : null;
  const x = (i: number) =>
    scatter
      ? scatter.at(points[i]!.xValue ?? NaN)
      : spec.kind === "bar"
        ? GUTTER.left + band * (i + 0.5)
        : GUTTER.left + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2);
  const every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(plotW / LABEL_WIDTH))));

  // Where each series sits on each point: its own value, or on top of the ones before it when stacked.
  const base = points.map(() => ({ up: 0, down: 0 }));
  const spans = keys.map((k) =>
    points.map((p, i) => {
      const v = num(p, k);
      if (v === null) return null;
      if (!stacked) return { from: 0, to: v };
      const side = v >= 0 ? "up" : "down";
      const from = base[i]![side];
      base[i]![side] += v;
      return { from, to: from + v };
    }),
  );

  const linePath = (ys: ({ from: number; to: number } | null)[]) => {
    let d = "";
    let open = false;
    ys.forEach((s, i) => {
      if (!s) return void (open = false);
      d += `${open ? "L" : "M"} ${x(i)} ${y(s.to)} `;
      open = true;
    });
    return d;
  };
  const areaPath = (ys: ({ from: number; to: number } | null)[]) => {
    const runs: { i: number; s: { from: number; to: number } }[][] = [[]];
    ys.forEach((s, i) => (s ? runs.at(-1)!.push({ i, s }) : runs.push([])));
    return runs
      .filter((r) => r.length > 1)
      .map(
        (r) =>
          `M ${x(r[0]!.i)} ${y(r[0]!.s.from)} ` +
          r.map(({ i, s }) => `L ${x(i)} ${y(s.to)}`).join(" ") +
          " " +
          [...r].reverse().map(({ i, s }) => `L ${x(i)} ${y(s.from)}`).join(" ") +
          " Z",
      )
      .join(" ");
  };

  const barWidth = (band * BAR_SHARE) / (stacked ? 1 : keys.length);
  return (
    <G>
      {ticks.map((t) => (
        <G key={t}>
          <Line x1={GUTTER.left} x2={width - GUTTER.right} y1={y(t)} y2={y(t)} stroke={theme.line} strokeWidth={1} />
          <SvgText x={GUTTER.left - 6} y={y(t) + 3} fontSize={AXIS_FONT} fontFamily={fonts.sans} fill={theme.mut} textAnchor="end">
            {short(t)}
          </SvgText>
        </G>
      ))}
      {picked !== null && (!scatter || points[picked]!.xValue !== null) && (
        <Line x1={x(picked)} x2={x(picked)} y1={GUTTER.top} y2={GUTTER.top + plotH} stroke={theme.lineStrong} strokeWidth={1} />
      )}
      {spans.map((ys, si) => {
        const color = colors[si % colors.length]!;
        if (spec.kind === "bar")
          return (
            <G key={si}>
              {ys.map((s, i) =>
                s ? (
                  <Rect
                    key={i}
                    x={x(i) - (band * BAR_SHARE) / 2 + (stacked ? 0 : si * barWidth)}
                    y={y(Math.max(s.from, s.to))}
                    width={Math.max(1, barWidth - 1)}
                    height={Math.max(1, Math.abs(y(s.from) - y(s.to)))}
                    rx={2}
                    fill={color}
                    opacity={picked === null || picked === i ? 1 : UNPICKED_OPACITY}
                  />
                ) : null,
              )}
            </G>
          );
        if (spec.kind === "scatter")
          return (
            <G key={si}>
              {ys.map((s, i) =>
                s && points[i]!.xValue !== null ? <Circle key={i} cx={x(i)} cy={y(s.to)} r={picked === i ? 5 : 3.5} fill={color} /> : null,
              )}
            </G>
          );
        return (
          <G key={si}>
            {spec.kind === "area" && <Path d={areaPath(ys)} fill={color} opacity={AREA_OPACITY} />}
            <Path d={linePath(ys)} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {picked !== null && ys[picked] && <Circle cx={x(picked)} cy={y(ys[picked]!.to)} r={4} fill={color} />}
          </G>
        );
      })}
      {scatter
        ? scatter.ticks.map((t) => (
            <SvgText key={t} x={scatter.at(t)} y={HEIGHT - 6} fontSize={AXIS_FONT} fontFamily={fonts.sans} fill={theme.mut} textAnchor="middle">
              {short(t)}
            </SvgText>
          ))
        : points.map((p, i) =>
            i % every === 0 ? (
              <SvgText key={i} x={x(i)} y={HEIGHT - 6} fontSize={AXIS_FONT} fontFamily={fonts.sans} fill={theme.mut} textAnchor="middle">
                {axisLabel(p.x)}
              </SvgText>
            ) : null,
          )}
    </G>
  );
}

/** The first series' shares, one slice per row; a donut leaves its middle open. */
function Pie({ spec, points, series, width, colors, picked }: Draw) {
  const theme = useTheme();
  const values = points.map((p) => Math.max(0, num(p, series[0]!.key) ?? 0));
  const total = values.reduce((a, b) => a + b, 0);
  const cx = width / 2;
  const cy = HEIGHT / 2;
  const r = HEIGHT / 2 - 6;
  const inner = spec.kind === "donut" ? r * 0.6 : 0;
  if (total <= 0) return <Circle cx={cx} cy={cy} r={r} fill={theme.raised} />;
  let start = -Math.PI / 2;
  const at = (radius: number, angle: number) => `${cx + radius * Math.cos(angle)} ${cy + radius * Math.sin(angle)}`;
  return (
    <G>
      {values.map((v, i) => {
        if (v <= 0) return null;
        const sweep = Math.min((v / total) * 2 * Math.PI, 2 * Math.PI - 1e-4);
        const end = start + sweep;
        const large = sweep > Math.PI ? 1 : 0;
        const d =
          `M ${at(r, start)} A ${r} ${r} 0 ${large} 1 ${at(r, end)} ` +
          (inner > 0 ? `L ${at(inner, end)} A ${inner} ${inner} 0 ${large} 0 ${at(inner, start)} Z` : `L ${cx} ${cy} Z`);
        start = end;
        return (
          <Path
            key={i}
            d={d}
            fill={colors[i % colors.length]}
            stroke={theme.surface}
            strokeWidth={1.5}
            opacity={picked === null || picked === i ? 1 : UNPICKED_OPACITY}
          />
        );
      })}
    </G>
  );
}

/** Each series as a shape over one spoke per row, on rings from zero to the top tick. */
function Radar({ points, series, width, colors, picked }: Draw) {
  const theme = useTheme();
  const keys = series.map((s) => s.key);
  const [, hi] = valueRange(points, keys, false);
  const top = niceTicks(0, hi, TICKS).at(-1)!;
  const cx = width / 2;
  const cy = HEIGHT / 2;
  const r = HEIGHT / 2 - 18;
  const n = points.length;
  const spoke = (i: number, share: number) => {
    const a = -Math.PI / 2 + (i / n) * 2 * Math.PI;
    return `${cx + r * share * Math.cos(a)},${cy + r * share * Math.sin(a)}`;
  };
  return (
    <G>
      {[0.25, 0.5, 0.75, 1].map((ring) => (
        <Polygon key={ring} points={points.map((_, i) => spoke(i, ring)).join(" ")} fill="none" stroke={theme.line} strokeWidth={1} />
      ))}
      {points.map((p, i) => {
        const [lx, ly] = spoke(i, 1.12).split(",").map(Number);
        return (
          <SvgText
            key={i}
            x={lx}
            y={ly! + 3}
            fontSize={AXIS_FONT}
            fontFamily={fonts.sans}
            fill={picked === i ? theme.fg : theme.mut}
            textAnchor="middle"
          >
            {axisLabel(p.x)}
          </SvgText>
        );
      })}
      {keys.map((k, si) => (
        <Polygon
          key={k}
          points={points.map((p, i) => spoke(i, Math.max(0, num(p, k) ?? 0) / top)).join(" ")}
          fill={colors[si % colors.length]}
          fillOpacity={AREA_OPACITY}
          stroke={colors[si % colors.length]}
          strokeWidth={2}
        />
      ))}
    </G>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: space.sm },
  medium: { fontFamily: fonts.sansMedium },
  tabular: { fontVariant: ["tabular-nums"] },
  empty: { borderWidth: StyleSheet.hairlineWidth, borderStyle: "dashed", borderRadius: radius.md, paddingVertical: space.xl, alignItems: "center" },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: space.md, rowGap: space.xs },
  legendItem: { flexDirection: "row", alignItems: "center", gap: space.xs },
  swatch: { width: 8, height: 8, borderRadius: radius.full },
  readout: { borderRadius: radius.md, padding: space.sm, gap: space.xxs },
});
