// The highlight picker (Host tab → Appearance → +): a saturation/brightness
// square, a hue bar and a hex field. The thumbs follow the finger on the UI
// thread; the app recolors live, at most every HIGHLIGHT_COMMIT_MS.

import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, TextInput, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { hexToHsv, hsvToHex, normalizeHex } from "../appearance/color";
import { useAppearance } from "../app/hooks";
import { COPY, HIGHLIGHT_COMMIT_MS, HIGHLIGHT_PREVIEW } from "../constants";
import { appearance } from "../services";
import { Button, Sheet, StatusDot, T } from "../ui/components";
import { fixed, fonts, HUE_STOPS, radius, space, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";

const SQUARE_HEIGHT = 200;
const BAR_HEIGHT = 26;
const THUMB = 26;
const HUE_MAX = 360;

export function HighlightSheet({ visible, onClose }: { visible: boolean; onClose(): void }) {
  const theme = useTheme();
  const { highlight } = useAppearance();
  const [hex, setHex] = useState(highlight);
  // The hex field: what the person typed, or the color a drag reached.
  const [text, setText] = useState(highlight);
  const [hue, setHue] = useState(0);

  // Where the thumbs sit: the UI thread moves them; JS reads them on commit.
  const h = useSharedValue(0);
  const s = useSharedValue(0);
  const v = useSharedValue(0);
  const squareW = useSharedValue(1);
  const barW = useSharedValue(1);
  const last = useRef(0);

  const seed = useCallback(
    (color: string) => {
      const hsv = hexToHsv(color);
      h.value = hsv.h;
      s.value = hsv.s;
      v.value = hsv.v;
      setHue(hsv.h);
      setHex(color);
    },
    [h, s, v],
  );

  useEffect(() => {
    if (!visible) return;
    seed(appearance.state.highlight);
    setText(appearance.state.highlight);
  }, [visible, seed]);

  const commit = useCallback((hh: number, ss: number, vv: number, final: boolean) => {
    const now = Date.now();
    if (!final && now - last.current < HIGHLIGHT_COMMIT_MS) return;
    last.current = now;
    const color = hsvToHex(hh, ss, vv);
    setHue(hh);
    setHex(color);
    setText(color);
    if (final) appearance.setHighlight(color);
    else appearance.previewHighlight(color);
  }, []);

  const tick = useCallback(() => void Haptics.selectionAsync(), []);

  const square = Gesture.Pan()
    .minDistance(0)
    .onBegin((e) => {
      s.value = Math.min(1, Math.max(0, e.x / squareW.value));
      v.value = 1 - Math.min(1, Math.max(0, e.y / SQUARE_HEIGHT));
      scheduleOnRN(tick);
      scheduleOnRN(commit, h.value, s.value, v.value, false);
    })
    .onUpdate((e) => {
      s.value = Math.min(1, Math.max(0, e.x / squareW.value));
      v.value = 1 - Math.min(1, Math.max(0, e.y / SQUARE_HEIGHT));
      scheduleOnRN(commit, h.value, s.value, v.value, false);
    })
    .onFinalize(() => {
      scheduleOnRN(commit, h.value, s.value, v.value, true);
    });

  const bar = Gesture.Pan()
    .minDistance(0)
    .onBegin((e) => {
      h.value = Math.min(1, Math.max(0, e.x / barW.value)) * HUE_MAX;
      scheduleOnRN(tick);
      scheduleOnRN(commit, h.value, s.value, v.value, false);
    })
    .onUpdate((e) => {
      h.value = Math.min(1, Math.max(0, e.x / barW.value)) * HUE_MAX;
      scheduleOnRN(commit, h.value, s.value, v.value, false);
    })
    .onFinalize(() => {
      scheduleOnRN(commit, h.value, s.value, v.value, true);
    });

  const squareThumb = useAnimatedStyle(() => ({
    transform: [{ translateX: s.value * squareW.value - THUMB / 2 }, { translateY: (1 - v.value) * SQUARE_HEIGHT - THUMB / 2 }],
  }));
  const barThumb = useAnimatedStyle(() => ({
    transform: [{ translateX: (h.value / HUE_MAX) * barW.value - THUMB / 2 }],
  }));

  const typed = (input: string) => {
    setText(input);
    const color = normalizeHex(input);
    if (!color) return;
    seed(color);
    appearance.setHighlight(color);
  };

  return (
    <Sheet visible={visible} onClose={onClose}>
      <GestureHandlerRootView style={styles.body}>
        <View>
          <T variant="title">{COPY.highlightColor}</T>
          <T variant="callout" color={theme.mut}>
            Pick any color for the agents that need you
          </T>
        </View>

        <GestureDetector gesture={square}>
          <View
            style={[styles.square, { backgroundColor: hsvToHex(hue, 1, 1), borderColor: theme.lineStrong }]}
            onLayout={(e: LayoutChangeEvent) => (squareW.value = e.nativeEvent.layout.width)}
            accessibilityLabel="Saturation and brightness"
            testID="highlight-square"
          >
            <Svg style={StyleSheet.absoluteFill}>
              <Defs>
                <LinearGradient id="white" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0" stopColor={fixed.white} stopOpacity="1" />
                  <Stop offset="1" stopColor={fixed.white} stopOpacity="0" />
                </LinearGradient>
                <LinearGradient id="black" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={fixed.black} stopOpacity="0" />
                  <Stop offset="1" stopColor={fixed.black} stopOpacity="1" />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#white)" />
              <Rect width="100%" height="100%" fill="url(#black)" />
            </Svg>
            <Animated.View style={[styles.thumb, { backgroundColor: hex }, squareThumb]} />
          </View>
        </GestureDetector>

        <GestureDetector gesture={bar}>
          <View
            style={[styles.bar, { borderColor: theme.lineStrong }]}
            onLayout={(e: LayoutChangeEvent) => (barW.value = e.nativeEvent.layout.width)}
            accessibilityLabel="Hue"
            testID="highlight-hue"
          >
            <Svg style={StyleSheet.absoluteFill}>
              <Defs>
                <LinearGradient id="hues" x1="0" y1="0" x2="1" y2="0">
                  {HUE_STOPS.map((c, i) => (
                    <Stop key={i} offset={i / (HUE_STOPS.length - 1)} stopColor={c} />
                  ))}
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#hues)" />
            </Svg>
            <Animated.View style={[styles.thumb, styles.barThumb, { backgroundColor: hsvToHex(hue, 1, 1) }, barThumb]} />
          </View>
        </GestureDetector>

        <View style={[styles.hexRow, { backgroundColor: theme.surface, borderColor: theme.lineStrong }]}>
          <View style={[styles.chip, { backgroundColor: hex }]} />
          <TextInput
            value={text}
            onChangeText={typed}
            maxLength={7}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={[styles.hexInput, { color: theme.fg }]}
            accessibilityLabel="Hex color"
            testID="highlight-hex"
          />
        </View>

        <HighlightPreview />
        <Button tall label="Done" onPress={onClose} testID="highlight-done" />
      </GestureHandlerRootView>
    </Sheet>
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
  body: { gap: space.lg },
  square: { height: SQUARE_HEIGHT, borderRadius: radius.xl, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  bar: { height: BAR_HEIGHT, borderRadius: radius.full, borderWidth: StyleSheet.hairlineWidth },
  thumb: {
    position: "absolute",
    left: 0,
    top: 0,
    width: THUMB,
    height: THUMB,
    borderRadius: radius.full,
    borderWidth: 3,
    borderColor: fixed.white,
    shadowColor: fixed.black,
    shadowOpacity: 0.35,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  barThumb: { top: (BAR_HEIGHT - THUMB) / 2 },
  hexRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 46,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chip: { width: 22, height: 22, borderRadius: radius.sm },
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
  hexInput: { flex: 1, fontFamily: fonts.mono, fontSize: type.body.fontSize },
});
