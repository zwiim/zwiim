// Agent UI's containers on the phone: tabs, a sheet a button opens, folding
// sections, a carousel and a tooltip (a long press, as phones have no hover).

import { createContext, useContext, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { childNodes, displayValue, resolve } from "@zwiim/agent-ui";
import { Sheet, T } from "../ui/components";
import { ChevronDown, ChevronLeft, ChevronRight, Icon } from "../ui/icons";
import { DISABLED_OPACITY, PRESSED_OPACITY, radius, space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { Node, useProps, type PartProps } from "./surface";

/** Set inside a Modal's trigger: a button there opens the Modal too. */
const OpensModal = createContext<(() => void) | null>(null);

/** What a tap on a Modal's trigger button opens, if it is one. */
export function useOpensModal(): (() => void) | null {
  return useContext(OpensModal);
}

/**
 * Set inside a Tooltip around a button or link: their own long press shows
 * its text (an outer one never gets the touch), and screen readers hear it as
 * their hint.
 */
const ShowsTip = createContext<{ text: string; toggle(): void } | null>(null);

export function useTip(): { text: string; toggle(): void } | null {
  return useContext(ShowsTip);
}

/** Parts that take their own presses, so a Tooltip around one hands it its long press. */
const PRESSABLE = new Set(["Button", "Link"]);

/** A row of tab titles and the chosen tab's content under it; the first is chosen at first. */
export function Tabs({ c, scope, depth }: PartProps) {
  const theme = useTheme();
  const { state } = useProps(c, scope);
  const [at, setAt] = useState(0);
  const tabs = (Array.isArray(c.tabs) ? c.tabs : []) as { title?: unknown; child?: unknown }[];
  if (tabs.length === 0) return null;
  const shown = Math.min(at, tabs.length - 1);
  return (
    <View style={styles.stack}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" style={[styles.tabBar, { borderBottomColor: theme.line }]}>
        {tabs.map((tab, i) => {
          const on = i === shown;
          return (
            <Pressable
              key={i}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => setAt(i)}
              style={[styles.tab, on && { borderBottomColor: theme.accent }]}
            >
              <T variant="callout" color={on ? theme.fg : theme.mut}>
                {displayValue(resolve(tab.title, state, scope))}
              </T>
            </Pressable>
          );
        })}
      </ScrollView>
      <Node id={String(tabs[shown]!.child)} scope={scope} depth={depth + 1} />
    </View>
  );
}

/** Its trigger, which opens its content in a sheet. */
export function Modal({ c, scope, depth }: PartProps) {
  const [open, setOpen] = useState(false);
  const show = () => setOpen(true);
  return (
    <>
      <OpensModal.Provider value={show}>
        <Pressable onPress={show} style={styles.trigger}>
          <Node id={String(c.trigger)} scope={scope} depth={depth + 1} />
        </Pressable>
      </OpensModal.Provider>
      <Sheet visible={open} onClose={() => setOpen(false)}>
        {/* A sheet is its own window: gestures (a slider) need their own root there. */}
        <GestureHandlerRootView>
          <ScrollView contentContainerStyle={styles.sheet}>
            <Node id={String(c.content)} scope={scope} depth={depth + 1} />
          </ScrollView>
        </GestureHandlerRootView>
      </Sheet>
    </>
  );
}

/** Folding sections, `[{title, child}]`, all shut at first; one open at a time unless `multiple`. */
export function Accordion({ c, scope, depth }: PartProps) {
  const theme = useTheme();
  const { state } = useProps(c, scope);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const items = (Array.isArray(c.items) ? c.items : []) as { title?: unknown; child?: unknown }[];
  const toggle = (i: number) =>
    setOpen((was) => {
      if (was.has(i)) return new Set([...was].filter((x) => x !== i));
      return c.multiple === true ? new Set([...was, i]) : new Set([i]);
    });
  return (
    <View style={[styles.box, { borderColor: theme.lineStrong }]}>
      {items.map((item, i) => {
        const on = open.has(i);
        return (
          <View key={i} style={i > 0 && { borderTopColor: theme.line, borderTopWidth: StyleSheet.hairlineWidth }}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: on }}
              onPress={() => toggle(i)}
              style={({ pressed }) => [styles.fold, pressed && { opacity: PRESSED_OPACITY }]}
            >
              <T style={styles.flex}>{displayValue(resolve(item.title, state, scope) ?? "")}</T>
              <View style={!on && styles.turned}>
                <Icon icon={ChevronDown} color={theme.mut} size={18} />
              </View>
            </Pressable>
            {on && (
              <View style={styles.foldBody}>
                <Node id={String(item.child)} scope={scope} depth={depth + 1} />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** Its children one slide each, swiped or stepped with previous and next; nothing when there are none. */
export function Carousel({ c, scope, depth }: PartProps) {
  const theme = useTheme();
  const { state } = useProps(c, scope);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState(0);
  const [list, setList] = useState<ScrollView | null>(null);
  const nodes = childNodes(c.children, state, scope);
  if (nodes.length === 0) return null;
  // The agent may take slides away under the one shown.
  const shown = Math.min(at, nodes.length - 1);
  const go = (i: number) => {
    const next = Math.min(Math.max(i, 0), nodes.length - 1);
    setAt(next);
    list?.scrollTo({ x: next * width, animated: true });
  };
  return (
    <View style={styles.stack} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        ref={setList}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => width > 0 && setAt(Math.round(e.nativeEvent.contentOffset.x / width))}
      >
        {nodes.map((n, i) => (
          <View key={i} style={{ width }} accessibilityLabel={`Slide ${i + 1} of ${nodes.length}`}>
            <Node id={n.id} scope={n.scope} depth={depth + 1} />
          </View>
        ))}
      </ScrollView>
      {nodes.length > 1 && (
        <View style={styles.pager}>
          <T variant="callout" color={theme.mut} style={styles.flex}>
            {`${shown + 1} / ${nodes.length}`}
          </T>
          {[
            { icon: ChevronLeft, label: "Previous slide", to: shown - 1, off: shown === 0 },
            { icon: ChevronRight, label: "Next slide", to: shown + 1, off: shown === nodes.length - 1 },
          ].map((b) => (
            <Pressable
              key={b.label}
              accessibilityRole="button"
              accessibilityLabel={b.label}
              accessibilityState={{ disabled: b.off }}
              disabled={b.off}
              onPress={() => go(b.to)}
              style={({ pressed }) => [styles.step, { borderColor: theme.lineStrong }, b.off ? { opacity: DISABLED_OPACITY } : pressed && { opacity: PRESSED_OPACITY }]}
            >
              <Icon icon={b.icon} color={b.off ? theme.faint : theme.fg} size={18} />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

/** Its child; a long press shows `text` under it (and screen readers hear it as a hint). */
export function Tooltip({ c, scope, depth }: PartProps) {
  const theme = useTheme();
  const { state, text } = useProps(c, scope);
  const [shown, setShown] = useState(false);
  const tip = text("text");
  const toggle = () => setShown((s) => !s);
  const child = <Node id={String(c.child)} scope={scope} depth={depth + 1} />;
  return (
    <View style={styles.tooltip}>
      {PRESSABLE.has(state.components.get(String(c.child))?.component ?? "") ? (
        <ShowsTip.Provider value={{ text: tip, toggle }}>{child}</ShowsTip.Provider>
      ) : (
        <Pressable accessibilityHint={tip} onLongPress={toggle}>
          {child}
        </Pressable>
      )}
      {shown && (
        <Pressable onPress={() => setShown(false)} style={[styles.tip, { backgroundColor: theme.raised }]}>
          <T variant="callout">{tip}</T>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: space.sm },
  tabBar: { borderBottomWidth: StyleSheet.hairlineWidth, flexGrow: 0 },
  tab: { minHeight: TAP, justifyContent: "center", paddingHorizontal: space.md, borderBottomWidth: 2, borderBottomColor: "transparent" },
  trigger: { alignSelf: "flex-start" },
  sheet: { padding: space.lg, gap: space.md },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md },
  fold: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md },
  turned: { transform: [{ rotate: "-90deg" }] },
  foldBody: { paddingHorizontal: space.md, paddingBottom: space.md },
  pager: { flexDirection: "row", alignItems: "center", gap: space.sm },
  step: { width: TAP, height: TAP, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  tooltip: { alignSelf: "flex-start", gap: space.xs },
  tip: { borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: space.xs },
});
