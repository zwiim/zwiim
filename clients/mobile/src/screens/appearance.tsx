// The Host tab's Appearance section (DESIGN.md, Appearance): Dark, Light or
// the phone's setting, and the needs-you highlight, from presets or any color.

import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Stop } from "react-native-svg";
import { swatchRow } from "../appearance/color";
import { useAppearance } from "../app/hooks";
import type { ThemeChoice } from "../platform/capabilities";
import { COPY, HIGHLIGHT_PREVIEW } from "../constants";
import { appearance } from "../services";
import { Button, StatusDot, T } from "../ui/components";
import { Icon, Plus } from "../ui/icons";
import { SlideSwitch } from "../ui/slide-switch";
import { fixed, HUE_STOPS, radius, space } from "../ui/tokens";
import { useTheme } from "../ui/theme";

const THEMES: { key: ThemeChoice; label: string }[] = [
  { key: "system", label: "System" },
  { key: "dark", label: "Dark" },
  { key: "light", label: "Light" },
];

const SWATCH = 32;
const RING = 2;

export function AppearanceSection() {
  const theme = useTheme();
  const { theme: choice, highlight } = useAppearance();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <T variant="caption" color={theme.mut}>
        Appearance
      </T>
      <SlideSwitch
        segments={THEMES}
        value={THEMES.findIndex((t) => t.key === choice)}
        onChange={(i) => appearance.setTheme(THEMES[i]!.key)}
        tone="plain"
        testID="appearance-theme"
      />
      <View style={[styles.group, { backgroundColor: theme.surface }]}>
        <T variant="headline">{COPY.highlightColor}</T>
        <T variant="callout" color={theme.mut}>
          Marks the agents that need you. Everything else stays neutral.
        </T>
        <View style={styles.swatches}>
          {swatchRow(highlight).map((s) => (
            <Pressable
              key={s.name}
              accessibilityRole="radio"
              accessibilityLabel={s.name}
              accessibilityState={{ selected: s.selected }}
              onPress={() => appearance.setHighlight(s.hex)}
              style={styles.hit}
              testID={`appearance-swatch-${s.name}`}
            >
              <View
                style={[
                  styles.swatch,
                  { backgroundColor: s.hex },
                  s.selected && { borderWidth: RING, borderColor: theme.surface, outlineWidth: RING, outlineColor: theme.fg },
                ]}
              />
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Custom color"
            onPress={() => setPicking(true)}
            style={styles.hit}
            testID="appearance-custom"
          >
            <HueSwatch />
          </Pressable>
        </View>
        <HighlightPreview />
      </View>
    </>
  );
}

/** A round swatch of the whole hue wheel with a plus: pick any color. */
function HueSwatch() {
  return (
    <View style={styles.swatch}>
      <Svg width={SWATCH} height={SWATCH}>
        <Defs>
          <LinearGradient id="hue" x1="0" y1="0" x2="1" y2="1">
            {HUE_STOPS.map((c, i) => (
              <Stop key={i} offset={i / (HUE_STOPS.length - 1)} stopColor={c} />
            ))}
          </LinearGradient>
        </Defs>
        <Circle cx={SWATCH / 2} cy={SWATCH / 2} r={SWATCH / 2} fill="url(#hue)" />
      </Svg>
      <View style={styles.plus}>
        <Icon icon={Plus} color={fixed.white} size={16} />
      </View>
    </View>
  );
}

/** A sample request in the current highlight, as the Sessions tab draws one. */
export function HighlightPreview() {
  const theme = useTheme();
  return (
    <View style={[styles.preview, { backgroundColor: theme.needSoft, borderColor: theme.needLine }]} testID="appearance-preview">
      <StatusDot state="need" />
      <T variant="callout" color={theme.needText} style={styles.flex} numberOfLines={1}>
        {HIGHLIGHT_PREVIEW.title}
      </T>
      <View pointerEvents="none">
        <Button kind="need" label={HIGHLIGHT_PREVIEW.action} onPress={() => {}} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  group: { borderRadius: radius.lg, padding: space.lg, gap: space.sm, marginBottom: space.lg },
  swatches: { flexDirection: "row", alignItems: "center", marginVertical: space.xs },
  // Equal slots across the row: 44pt tall, as wide as the row allows (about 42pt), with no gaps between.
  hit: { flex: 1, height: 44, alignItems: "center", justifyContent: "center" },
  swatch: { width: SWATCH, height: SWATCH, borderRadius: radius.full, overflow: "hidden" },
  plus: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  preview: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 52,
    paddingLeft: space.md,
    paddingRight: space.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
});
