// Agent UI's display parts on the phone: pictures as their description,
// icons, stats, progress, alerts, badges, key-value rows, timelines,
// avatars, grids, gauges, links and code. Hand-built on the phone's tokens;
// none takes a color or a style from the agent.

import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Calendar,
  Camera,
  Check,
  CircleAlert,
  CircleHelp,
  CreditCard,
  Download,
  Ellipsis,
  EllipsisVertical,
  Eye,
  EyeOff,
  Folder,
  Heart,
  House,
  Image as ImageIcon,
  Info,
  Lock,
  Mail,
  MapPin,
  Menu,
  Paperclip,
  Pause,
  Pencil,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Share2,
  ShoppingCart,
  Star,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import Svg, { Path, Polyline } from "react-native-svg";
import {
  avatarOf,
  childNodes,
  displayValue,
  formatAs,
  gaugeOf,
  gridColumnWidth,
  isWebUrl,
  sparklinePoints,
  SPARKLINE,
  type IconName,
} from "@zwiim/agent-ui";
import { withAlpha } from "../appearance/color";
import { highlight } from "../files/model";
import { syntaxColor } from "../ui/code";
import { T } from "../ui/components";
import { Icon } from "../ui/icons";
import { radius, seriesColors, space, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { useTip } from "./containers";
import { Node, useInk, useProps, type PartProps } from "./surface";

/** A tinted fill behind a series color: avatars, badges. */
const TINT = 0.15;

/** An image is shown as its description: the phone loads no outside images (an agent's URL would tell a site the person's address). */
export function Picture({ description }: { description: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.picture, { backgroundColor: theme.raised }]}>
      <T variant="callout" color={theme.mut}>
        {description || "Image"}
      </T>
    </View>
  );
}

/** The A2UI icon names Zwiim's catalog takes, as Lucide icons. */
const ICONS: Record<IconName, LucideIcon> = {
  accountCircle: User,
  person: User,
  add: Plus,
  arrowBack: ArrowLeft,
  arrowForward: ArrowRight,
  attachFile: Paperclip,
  calendarToday: Calendar,
  event: Calendar,
  call: Phone,
  phone: Phone,
  camera: Camera,
  photo: ImageIcon,
  check: Check,
  close: X,
  delete: Trash2,
  download: Download,
  upload: Upload,
  edit: Pencil,
  error: CircleAlert,
  warning: TriangleAlert,
  info: Info,
  help: CircleHelp,
  favorite: Heart,
  folder: Folder,
  home: House,
  locationOn: MapPin,
  lock: Lock,
  mail: Mail,
  menu: Menu,
  moreHoriz: Ellipsis,
  moreVert: EllipsisVertical,
  notifications: Bell,
  pause: Pause,
  play: Play,
  payment: CreditCard,
  refresh: RefreshCw,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shoppingCart: ShoppingCart,
  star: Star,
  visibility: Eye,
  visibilityOff: EyeOff,
};

export function PartIcon({ name }: { name: string }) {
  const theme = useTheme();
  const ink = useInk(theme.mut);
  return <Icon icon={ICONS[name as IconName] ?? Info} color={ink} size={18} />;
}

/** A label, a big number with its trend, a caption and a sparkline. */
export function Stat({ c, scope }: PartProps) {
  const theme = useTheme();
  const { get, text } = useProps(c, scope);
  const trend = c.trend === "up" ? "↑" : c.trend === "down" ? "↓" : null;
  return (
    <View style={styles.stat}>
      <T variant="callout" color={theme.mut}>
        {text("label")}
      </T>
      <T variant="title" style={styles.tabular}>
        {displayValue(get("value"))}
        {trend && (
          <T variant="headline" color={c.trend === "up" ? theme.done : theme.err}>
            {` ${trend}`}
          </T>
        )}
      </T>
      {c.caption !== undefined && (
        <T variant="callout" color={theme.mut}>
          {text("caption")}
        </T>
      )}
      {c.trendData !== undefined && <Sparkline values={get("trendData")} />}
    </View>
  );
}

/** A stat's trend: a small line over its numbers, scaled to fit. Decoration; the value says it. */
function Sparkline({ values }: { values: unknown }) {
  const theme = useTheme();
  const line = sparklinePoints(values);
  if (!line) return null;
  return (
    <Svg width={80} height={24} viewBox={`0 0 ${SPARKLINE.width} ${SPARKLINE.height}`} preserveAspectRatio="none" accessible={false}>
      <Polyline
        points={line.map(([x, y]) => `${x},${y}`).join(" ")}
        fill="none"
        stroke={seriesColors(theme)[0]}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    </Svg>
  );
}

export function Progress({ value, max, label }: { value: unknown; max: unknown; label: string }) {
  const theme = useTheme();
  const top = Number(max ?? 100) || 100;
  const now = Math.min(Math.max(Number(value) || 0, 0), top);
  return (
    <View style={styles.stack}>
      {label !== "" && <T variant="callout">{label}</T>}
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={label || undefined}
        accessibilityValue={{ min: 0, max: top, now }}
        style={[styles.bar, { backgroundColor: theme.raised }]}
      >
        <View style={[styles.barFill, { width: `${(now / top) * 100}%`, backgroundColor: theme.accent }]} />
      </View>
    </View>
  );
}

/** A note in a tone: info, success, warning or error, each with its icon. The phone has no amber: a warning is an outlined error. */
export function Alert({ c, scope }: PartProps) {
  const theme = useTheme();
  const { text } = useProps(c, scope);
  const tone = String(c.tone ?? "info");
  const look = {
    error: { icon: CircleAlert, ink: theme.err, edge: theme.err },
    warning: { icon: TriangleAlert, ink: theme.fg, edge: theme.err },
    success: { icon: Check, ink: theme.fg, edge: theme.done },
    info: { icon: Info, ink: theme.fg, edge: theme.lineStrong },
  }[tone] ?? { icon: Info, ink: theme.fg, edge: theme.lineStrong };
  return (
    <View
      accessibilityRole={tone === "error" || tone === "warning" ? "alert" : undefined}
      style={[styles.alert, { borderColor: look.edge }]}
    >
      <Icon icon={look.icon} color={tone === "info" ? theme.mut : look.edge} size={18} />
      <View style={styles.flex}>
        {c.title !== undefined && <T color={look.ink} style={styles.medium}>{text("title")}</T>}
        <T color={look.ink}>{text("text")}</T>
      </View>
    </View>
  );
}

/** A pill in a tone. `brand` is ink, as the phone's primary actions are. */
export function Badge({ c, scope }: PartProps) {
  const theme = useTheme();
  const { text } = useProps(c, scope);
  const look = {
    neutral: { bg: theme.raised, fg: theme.fg, edge: "transparent" },
    info: { bg: "transparent", fg: theme.fg, edge: theme.lineStrong },
    success: { bg: withAlpha(theme.done, TINT), fg: theme.done, edge: "transparent" },
    warning: { bg: "transparent", fg: theme.err, edge: theme.err },
    error: { bg: withAlpha(theme.err, TINT), fg: theme.err, edge: "transparent" },
    brand: { bg: theme.accent, fg: theme.accentInk, edge: "transparent" },
  }[String(c.tone)] ?? { bg: theme.raised, fg: theme.fg, edge: "transparent" };
  return (
    <View style={[styles.badge, { backgroundColor: look.bg, borderColor: look.edge }]}>
      <T variant="callout" color={look.fg}>
        {text("text")}
      </T>
    </View>
  );
}

/** Rows of `{label, value}`: the label on the left, the value on the right. */
export function KeyValue({ c, scope }: PartProps) {
  const theme = useTheme();
  const { get } = useProps(c, scope);
  const items = get("items");
  if (!Array.isArray(items)) throw new Error("KeyValue items are a list.");
  return (
    <View style={[styles.rows, { borderColor: theme.lineStrong }]}>
      {items.map((item, i) => {
        const row = (item ?? {}) as { label?: unknown; value?: unknown };
        return (
          <View key={i} style={[styles.kv, i > 0 && { borderTopColor: theme.line, borderTopWidth: StyleSheet.hairlineWidth }]}>
            <T color={theme.mut} style={styles.flex}>
              {displayValue(row.label ?? "")}
            </T>
            <T style={[styles.medium, styles.tabular, styles.right]}>{displayValue(row.value)}</T>
          </View>
        );
      })}
    </View>
  );
}

/** Steps down a line, each with a dot for done, current or upcoming. */
export function Timeline({ c, scope }: PartProps) {
  const theme = useTheme();
  const { get } = useProps(c, scope);
  const items = get("items");
  if (!Array.isArray(items)) throw new Error("Timeline items are a list.");
  return (
    <View>
      {items.map((item, i) => {
        const step = (item ?? {}) as { title?: unknown; text?: unknown; time?: unknown; status?: unknown };
        const status = step.status === "done" || step.status === "current" ? step.status : "upcoming";
        const last = i === items.length - 1;
        const dot =
          status === "done"
            ? { backgroundColor: theme.done, borderColor: theme.done }
            : status === "current"
              ? { backgroundColor: theme.accent, borderColor: theme.accent }
              : { backgroundColor: theme.surface, borderColor: theme.lineStrong };
        return (
          <View key={i} style={styles.step} accessibilityState={{ selected: status === "current" }}>
            <View style={styles.stepRail}>
              <View style={[styles.stepDot, dot]} />
              {!last && <View style={[styles.stepLine, { backgroundColor: theme.line }]} />}
            </View>
            <View style={[styles.flex, !last && styles.stepGap]}>
              <View style={styles.stepHead}>
                <T color={status === "upcoming" ? theme.mut : theme.fg} style={[styles.flex, styles.medium]}>
                  {displayValue(step.title ?? "")}
                </T>
                {step.time !== undefined && (
                  <T variant="callout" color={theme.mut}>
                    {displayValue(step.time)}
                  </T>
                )}
              </View>
              {step.text !== undefined && (
                <T variant="callout" color={theme.mut}>
                  {displayValue(step.text)}
                </T>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const AVATAR_SIZE: Record<string, number> = { sm: 24, md: 32, lg: 40 };

/** Initials on a tone picked from the name, so one name always gets the same one. Never an image. */
export function Avatar({ c, scope }: PartProps) {
  const theme = useTheme();
  const { text } = useProps(c, scope);
  const name = text("name").trim();
  const colors = seriesColors(theme).slice(0, 4);
  const { initials, tone } = avatarOf(name, colors.length);
  const size = AVATAR_SIZE[String(c.size)] ?? AVATAR_SIZE.md!;
  const color = colors[tone]!;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      style={[styles.avatar, { width: size, height: size, backgroundColor: withAlpha(color, TINT) }]}
    >
      <T variant="callout" color={color} style={{ fontSize: size * 0.4, lineHeight: size * 0.5 }}>
        {initials}
      </T>
    </View>
  );
}

/** Cards side by side, as many columns as fit at `minColumnWidth` (one on a narrow phone). */
export function Grid({ c, scope, depth }: PartProps) {
  const { state } = useProps(c, scope);
  const [width, setWidth] = useState(0);
  const min = gridColumnWidth(c.minColumnWidth);
  const columns = Math.max(1, Math.floor((width + space.md) / (min + space.md)));
  const cell = width > 0 ? (width - space.md * (columns - 1)) / columns : "100%";
  return (
    <View style={styles.grid} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {childNodes(c.children, state, scope).map((n, i) => (
        <View key={`${n.id}-${i}`} style={{ width: cell }}>
          <Node id={n.id} scope={n.scope} depth={depth + 1} />
        </View>
      ))}
    </View>
  );
}

/** The gauge's half ring: its radius in a 100×56 box, the path, its length, and the size it draws at. */
const GAUGE = { radius: 42, size: 144 } as const;
const ARC = `M 8 50 A ${GAUGE.radius} ${GAUGE.radius} 0 0 1 92 50`;
const ARC_LENGTH = GAUGE.radius * Math.PI;

/** A half ring filled to the value's share of min..max, the value written under it. */
export function Gauge({ c, scope }: PartProps) {
  const theme = useTheme();
  const { state, get, text } = useProps(c, scope);
  const { min, max, value, share } = gaugeOf(get("value"), get("min"), get("max"));
  const label = text("label");
  const currency = c.currency === undefined ? undefined : text("currency");
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label || undefined}
      accessibilityValue={{ min, max, now: value }}
      style={styles.gauge}
    >
      <Svg width={GAUGE.size} height={(GAUGE.size * 56) / 100} viewBox="0 0 100 56">
        <Path d={ARC} fill="none" strokeWidth={8} strokeLinecap="round" stroke={theme.raised} />
        <Path
          d={ARC}
          fill="none"
          strokeWidth={8}
          strokeLinecap="round"
          stroke={theme.accent}
          // The dash covers the value's share of the arc.
          strokeDasharray={`${(share / 100) * ARC_LENGTH} ${ARC_LENGTH}`}
        />
      </Svg>
      <T variant="title" style={[styles.gaugeValue, styles.tabular]}>
        {formatAs(get("value"), c.format, currency, state.locale)}
      </T>
      {label !== "" && (
        <T variant="callout" color={theme.mut}>
          {label}
        </T>
      )}
    </View>
  );
}

/** A web link the person opens after an ask; any other link is only text. */
export function Link({ c, scope }: PartProps) {
  const theme = useTheme();
  const { onOpenUrl, text } = useProps(c, scope);
  const tip = useTip();
  const label = text("text");
  const url = text("url");
  if (!isWebUrl(url)) return <T>{label}</T>;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityHint={tip?.text ?? url}
      onPress={() => onOpenUrl(url)}
      onLongPress={tip?.toggle}
      hitSlop={space.sm}
    >
      <T color={theme.accent} style={styles.underline}>
        {label}
      </T>
    </Pressable>
  );
}

/** Code in mono on the code surface, colored by its language as files are; long lines scroll sideways. */
export function CodeBlock({ code, language }: { code: string; language: string }) {
  const theme = useTheme();
  const ext = language.toLowerCase();
  return (
    <ScrollView horizontal style={[styles.code, { backgroundColor: theme.code }]} contentContainerStyle={styles.codeBody}>
      <T variant="mono" selectable>
        {code.split("\n").map((line, i) => (
          <T key={i} variant="mono">
            {i > 0 ? "\n" : ""}
            {highlight(line, ext).map((span, j) => (
              <T key={j} variant="mono" color={syntaxColor(span.kind, theme)}>
                {span.text}
              </T>
            ))}
          </T>
        ))}
      </T>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: space.xs },
  medium: { fontFamily: type.callout.fontFamily },
  tabular: { fontVariant: ["tabular-nums"] },
  right: { textAlign: "right" },
  underline: { textDecorationLine: "underline" },
  picture: { minHeight: 64, borderRadius: radius.md, alignItems: "center", justifyContent: "center", padding: space.sm },
  stat: { minWidth: 128, flexGrow: 1, gap: space.xxs },
  bar: { height: 6, borderRadius: radius.full, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: radius.full },
  alert: { flexDirection: "row", gap: space.sm, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: space.md },
  badge: { alignSelf: "flex-start", borderRadius: radius.full, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.sm, paddingVertical: space.xxs },
  rows: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md },
  kv: { flexDirection: "row", alignItems: "baseline", gap: space.lg, paddingHorizontal: space.md, paddingVertical: space.sm },
  step: { flexDirection: "row", gap: space.md },
  stepRail: { width: 12, alignItems: "center" },
  stepDot: { width: 12, height: 12, borderRadius: radius.full, borderWidth: 2, marginTop: 5 },
  stepLine: { flex: 1, width: StyleSheet.hairlineWidth, marginTop: space.xs },
  stepGap: { paddingBottom: space.lg },
  stepHead: { flexDirection: "row", alignItems: "baseline", gap: space.md },
  avatar: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  grid: { alignSelf: "stretch", flexDirection: "row", flexWrap: "wrap", gap: space.md },
  gauge: { width: GAUGE.size, alignItems: "center" },
  gaugeValue: { marginTop: -space.xl },
  code: { borderRadius: radius.md },
  codeBody: { padding: space.md },
});
