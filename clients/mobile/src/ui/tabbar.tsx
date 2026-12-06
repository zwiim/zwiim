// The floating tab bar (DESIGN.md, Information Architecture): a frosted pill
// over the tab's content, centered above the home indicator. The selected tab
// sits on a raised fill; Sessions carries the count of waiting requests. It
// steps aside while the keyboard is up.

import { useEffect, useState } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { BlurView } from "expo-blur";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { withAlpha } from "../appearance/color";
import { tabBarBottom } from "./floating";
import { FLOATING_SHADOW, fonts, radius, space, tabBar, type } from "./tokens";
import { useScheme, useTheme } from "./theme";

const ICON_SIZE = 22;
/** Android draws no blur without an experimental method; there the bar is solid, so text behind never shows through. */
const BLURS = Platform.OS === "ios";

/** Whether the keyboard is up; the bar hides so it never sits on top of it. */
function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => setShown(true));
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}

export function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const theme = useTheme();
  const scheme = useScheme();
  const insets = useSafeAreaInsets();
  if (useKeyboardShown()) return null;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { bottom: tabBarBottom(insets.bottom) }]}>
      <View accessibilityRole="tablist" style={[styles.bar, { borderColor: theme.lineStrong }]}>
        {/* Clipped apart from the bar, so the bar keeps its shadow on iOS. */}
        <View style={styles.clip}>
          {BLURS ? <BlurView tint={scheme} intensity={tabBar.blur} style={StyleSheet.absoluteFill} /> : null}
          <View
            style={[StyleSheet.absoluteFill, { backgroundColor: BLURS ? withAlpha(theme.raised, tabBar.alpha) : theme.raised }]}
          />
        </View>
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key]!;
          const selected = state.index === index;
          const color = selected ? theme.fg : theme.mut;
          const label = options.title ?? route.name;
          const badge = options.tabBarBadge;
          const press = () => {
            const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
            if (!selected && !event.defaultPrevented) navigation.navigate(route.name, route.params);
          };
          return (
            <Pressable
              key={route.key}
              // iOS has no tab trait; React Navigation's own bar uses button there too.
              accessibilityRole={Platform.OS === "ios" ? "button" : "tab"}
              accessibilityState={{ selected }}
              accessibilityLabel={badge ? `${label}, ${badge}` : label}
              testID={options.tabBarButtonTestID}
              onPress={press}
              onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
              style={[styles.item, selected && { backgroundColor: withAlpha(theme.fg, tabBar.selected) }]}
            >
              {options.tabBarIcon?.({ focused: selected, color, size: ICON_SIZE })}
              <Text style={[styles.label, { color }]} numberOfLines={1}>
                {label}
              </Text>
              {badge !== undefined ? (
                <View style={[styles.badge, { backgroundColor: theme.need }]}>
                  <Text style={[styles.badgeText, { color: theme.needInk }]}>{badge}</Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const BADGE = 17;

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  bar: {
    flexDirection: "row",
    gap: tabBar.gap,
    padding: tabBar.pad,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    ...FLOATING_SHADOW,
  },
  clip: { ...StyleSheet.absoluteFill, borderRadius: radius.full, overflow: "hidden" },
  item: {
    width: tabBar.itemWidth,
    height: tabBar.itemHeight,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    gap: space.xxs,
  },
  label: { fontFamily: fonts.sansSemi, fontSize: type.caption.fontSize },
  badge: {
    position: "absolute",
    top: space.xs,
    left: tabBar.itemWidth / 2 + space.xs,
    minWidth: BADGE,
    height: BADGE,
    borderRadius: BADGE / 2,
    paddingHorizontal: space.xs,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontFamily: fonts.mono, fontSize: type.monoSm.fontSize },
});
