// Agent UI's inputs on the phone: text fields, check boxes, choices, sliders,
// dates, switches and ratings. Each writes the person's value through its
// `@path` binding; one without a binding is shown but can't change.

import type { DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useState } from "react";
import { Platform, Pressable, Switch as NativeSwitch, StyleSheet, TextInput, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { asBoolean, displayValue, failedChecks, pickChoice, pointerOf, ratingOf, resolve, sliderStep } from "@zwiim/agent-ui";
import { Sheet, T } from "../ui/components";
import { ChoiceList } from "../ui/choices";
import { Star } from "lucide-react-native";
import { Check, ChevronsUpDown, Icon, Search, X } from "../ui/icons";
import { PRESSED_OPACITY, radius, space, TAP, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { COPY } from "../constants";
import { dateText, parseDateText, type DateMode } from "./dates";
import { Problems, useProps, type PartProps } from "./surface";

type PickerModule = typeof import("@react-native-community/datetimepicker");
let picker: PickerModule | null | undefined;

/**
 * The native date picker, or null in an app built before it was added: its
 * native code isn't there, and loading it would stop the whole app. Such a
 * build takes a typed date instead.
 */
function datePicker(): PickerModule | null {
  if (picker === undefined) {
    try {
      picker = require("@react-native-community/datetimepicker") as PickerModule;
    } catch {
      picker = null;
    }
  }
  return picker;
}

/** An input's label over it, in the body's medium weight. */
function Label({ text }: { text: string }) {
  if (!text) return null;
  return <T variant="callout">{text}</T>;
}

/** The box an input's value sits in. */
function useFieldStyle() {
  const theme = useTheme();
  return [styles.field, { backgroundColor: theme.bg, borderColor: theme.lineStrong }];
}

export function TextField({ c, scope }: PartProps) {
  const theme = useTheme();
  const field = useFieldStyle();
  const { state, setValue, text } = useProps(c, scope);
  const pointer = pointerOf(c.value, scope);
  const label = text("label");
  const value = text("value");
  const problems = failedChecks(c, state, scope);
  const search = c.variant === "search";
  const write = (t: string) => pointer && setValue(pointer, c.variant === "number" && t !== "" && Number.isFinite(Number(t)) ? Number(t) : t);
  return (
    <View style={styles.stack}>
      <Label text={label} />
      <View style={[field, styles.inputRow, problems.length > 0 && { borderColor: theme.err }]}>
        {search && <Icon icon={Search} color={theme.mut} size={16} />}
        <TextInput
          value={value}
          onChangeText={write}
          editable={!!pointer}
          placeholder={text("placeholder") || undefined}
          placeholderTextColor={theme.faint}
          accessibilityLabel={label}
          multiline={c.variant === "longText"}
          secureTextEntry={c.variant === "obscured"}
          keyboardType={c.variant === "number" ? "decimal-pad" : "default"}
          returnKeyType={search ? "search" : undefined}
          style={[type.body, styles.input, c.variant === "longText" && styles.long, { color: theme.fg }]}
        />
        {search && value !== "" && pointer && (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={space.sm} onPress={() => setValue(pointer, "")}>
            <Icon icon={X} color={theme.mut} size={16} />
          </Pressable>
        )}
      </View>
      <Problems messages={problems} />
    </View>
  );
}

/** A square box and its label; the whole row toggles it. */
export function CheckBox({ c, scope }: PartProps) {
  const { state, setValue, get, text } = useProps(c, scope);
  const pointer = pointerOf(c.value, scope);
  const on = asBoolean(get("value"));
  return (
    <View style={styles.stack}>
      <Mark
        kind="checkbox"
        on={on}
        label={text("label")}
        disabled={!pointer}
        onPress={() => pointer && setValue(pointer, !on)}
      />
      <Problems messages={failedChecks(c, state, scope)} />
    </View>
  );
}

/** A check box or radio row: its mark, then its label. */
function Mark({
  kind,
  on,
  label,
  disabled,
  onPress,
}: {
  kind: "checkbox" | "radio";
  on: boolean;
  label: string;
  disabled?: boolean;
  onPress(): void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole={kind}
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.mark, pressed && { opacity: PRESSED_OPACITY }]}
    >
      <View
        style={[
          kind === "radio" ? styles.radio : styles.box,
          { borderColor: on ? theme.accent : theme.lineStrong, backgroundColor: on && kind === "checkbox" ? theme.accent : "transparent" },
        ]}
      >
        {on && (kind === "checkbox" ? <Icon icon={Check} color={theme.accentInk} size={14} /> : <View style={[styles.radioDot, { backgroundColor: theme.accent }]} />)}
      </View>
      <T style={styles.flex}>{label}</T>
    </Pressable>
  );
}

/** One or many of a few options: chips, a list of rows, or a dropdown that opens a sheet. */
export function ChoicePicker({ c, scope }: PartProps) {
  const theme = useTheme();
  const field = useFieldStyle();
  const { state, setValue, get, text } = useProps(c, scope);
  const [open, setOpen] = useState(false);
  const pointer = pointerOf(c.value, scope);
  const chosen = new Set(([] as unknown[]).concat(get("value") ?? []).map(String));
  const single = c.variant === "mutuallyExclusive";
  const options = ((Array.isArray(c.options) ? c.options : []) as { label: unknown; value: unknown }[]).map((o) => ({
    value: String(o.value),
    label: displayValue(resolve(o.label, state, scope)),
  }));
  const pick = (v: string) => pointer && setValue(pointer, pickChoice(chosen, v, single));
  const label = text("label");
  const problems = <Problems messages={failedChecks(c, state, scope)} />;

  if (c.displayStyle === "dropdown") {
    const current = options.find((o) => chosen.has(o.value));
    return (
      <View style={styles.stack}>
        <Label text={label} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label || "Choose"}: ${current?.label ?? "none"}`}
          disabled={!pointer}
          onPress={() => setOpen(true)}
          style={({ pressed }) => [field, styles.inputRow, pressed && { opacity: PRESSED_OPACITY }]}
        >
          <T color={current ? theme.fg : theme.faint} style={styles.flex} numberOfLines={1}>
            {current?.label ?? COPY.choose}
          </T>
          <Icon icon={ChevronsUpDown} color={theme.mut} size={16} />
        </Pressable>
        {problems}
        <Sheet visible={open} onClose={() => setOpen(false)}>
          <ChoiceList
            items={options}
            current={current?.value ?? null}
            onChoose={(v) => {
              pick(v);
              setOpen(false);
            }}
          />
        </Sheet>
      </View>
    );
  }

  if (c.displayStyle === "chips") {
    return (
      <View style={styles.stack} accessibilityRole={single ? "radiogroup" : undefined} accessibilityLabel={label || undefined}>
        <Label text={label} />
        <View style={styles.chips}>
          {options.map((o) => {
            const on = chosen.has(o.value);
            return (
              <Pressable
                key={o.value}
                accessibilityRole={single ? "radio" : "checkbox"}
                accessibilityState={{ checked: on, disabled: !pointer }}
                disabled={!pointer}
                onPress={() => pick(o.value)}
                style={({ pressed }) => [
                  styles.chip,
                  { borderColor: on ? theme.accent : theme.lineStrong, backgroundColor: on ? theme.accent : "transparent" },
                  pressed && { opacity: PRESSED_OPACITY },
                ]}
              >
                <T variant="callout" color={on ? theme.accentInk : theme.fg}>
                  {o.label}
                </T>
              </Pressable>
            );
          })}
        </View>
        {problems}
      </View>
    );
  }

  return (
    <View style={styles.stack} accessibilityRole={single ? "radiogroup" : undefined} accessibilityLabel={label || undefined}>
      <Label text={label} />
      {options.map((o) => (
        <Mark
          key={o.value}
          kind={single ? "radio" : "checkbox"}
          on={chosen.has(o.value)}
          label={o.label}
          disabled={!pointer}
          onPress={() => pick(o.value)}
        />
      ))}
      {problems}
    </View>
  );
}

const THUMB = 24;

/** `value` on the slider's step from `min`, within min..max, without float dust (0.1 + 0.2). */
function snap(value: number, min: number, max: number, step: number): number {
  const stepped = min + Math.round((value - min) / step) * step;
  return Math.min(max, Math.max(min, Math.round(stepped * 1e9) / 1e9));
}

/**
 * A track the thumb moves along: drag it, or tap where it should go. A
 * vertical drag scrolls the chat instead. Screen readers step it with swipes.
 */
export function Slider({ c, scope }: PartProps) {
  const theme = useTheme();
  const { state, setValue, get, text } = useProps(c, scope);
  const [width, setWidth] = useState(0);
  const pointer = pointerOf(c.value, scope);
  const min = Number(get("min") ?? 0);
  const max = Number(get("max"));
  const step = sliderStep(min, max, Number(get("steps")));
  const value = Number(get("value") ?? min);
  const label = text("label");
  const ranged = Number.isFinite(min) && Number.isFinite(max) && max > min;
  const usable = !!pointer && ranged;
  // An unbound slider still shows where its value sits; it just can't move.
  const share = ranged ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  const shown = new Intl.NumberFormat(state.locale).format(value);

  const put = (next: number) => {
    if (!usable) return;
    const v = snap(next, min, max, step);
    if (v !== value) setValue(pointer, v);
  };
  const at = (x: number) => width > 0 && put(min + (Math.min(Math.max(x, 0), width) / width) * (max - min));
  const drag = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-4, 4])
    .failOffsetY([-10, 10])
    .onStart((e) => at(e.x))
    .onUpdate((e) => at(e.x));
  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((e) => at(e.x));

  return (
    <View style={styles.stack}>
      <View style={styles.sliderHead}>
        <T variant="callout" style={styles.flex}>
          {label}
        </T>
        <T variant="callout" color={theme.mut} style={styles.tabular}>
          {shown}
        </T>
      </View>
      <GestureDetector gesture={Gesture.Exclusive(drag, tap)}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ min, max, now: value, text: shown }}
          accessibilityState={{ disabled: !usable }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(e) => put(value + (e.nativeEvent.actionName === "increment" ? step : -step))}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          style={styles.slider}
        >
          <View style={[styles.track, { backgroundColor: theme.raised }]}>
            <View style={[styles.fill, { width: `${share * 100}%`, backgroundColor: theme.accent }]} />
          </View>
          <View
            style={[
              styles.thumb,
              { left: share * width - THUMB / 2, backgroundColor: theme.surface, borderColor: theme.accent },
            ]}
          />
        </View>
      </GestureDetector>
      <Problems messages={failedChecks(c, state, scope)} />
    </View>
  );
}

/**
 * A date, a time or both, in the phone's own picker: iOS's compact field
 * opens its calendar in place; Android's opens its dialogs, the date then
 * the time.
 */
export function DateTimeInput({ c, scope }: PartProps) {
  const theme = useTheme();
  const field = useFieldStyle();
  const { state, setValue, text } = useProps(c, scope);
  const pointer = pointerOf(c.value, scope);
  const date = c.enableDate !== false;
  const time = c.enableTime === true;
  const mode: DateMode = date && time ? "datetime" : time ? "time" : "date";
  const label = text("label");
  const current = parseDateText(text("value"), mode);
  const write = (d: Date) => pointer && setValue(pointer, dateText(d, mode));
  const shown = current
    ? new Intl.DateTimeFormat(state.locale, {
        ...(date && { dateStyle: "medium" as const }),
        ...(time && { timeStyle: "short" as const }),
      }).format(current)
    : COPY.choose;

  const native = datePicker();
  if (!native) {
    return (
      <View style={styles.stack}>
        <Label text={label} />
        <TextInput
          value={text("value")}
          onChangeText={(t) => pointer && setValue(pointer, t)}
          editable={!!pointer}
          placeholder={mode === "time" ? "HH:MM" : mode === "date" ? "YYYY-MM-DD" : "YYYY-MM-DDTHH:MM"}
          placeholderTextColor={theme.faint}
          accessibilityLabel={label}
          style={[type.body, field, styles.input, { color: theme.fg }]}
        />
        <Problems messages={failedChecks(c, state, scope)} />
      </View>
    );
  }
  const { default: DateTimePicker, DateTimePickerAndroid } = native;

  const openAndroid = () => {
    const start = current ?? new Date();
    const pickTime = (day: Date) =>
      DateTimePickerAndroid.open({
        value: day,
        mode: "time",
        onChange: (e: DateTimePickerEvent, d?: Date) => e.type === "set" && d && write(d),
      });
    if (mode === "time") return pickTime(start);
    DateTimePickerAndroid.open({
      value: start,
      mode: "date",
      onChange: (e: DateTimePickerEvent, d?: Date) => {
        if (e.type !== "set" || !d) return;
        if (mode === "datetime") pickTime(d);
        else write(d);
      },
    });
  };

  return (
    <View style={styles.stack}>
      <Label text={label} />
      {Platform.OS === "ios" && pointer && current ? (
        <View style={styles.iosDate}>
          <DateTimePicker
            value={current ?? new Date()}
            mode={mode}
            display="compact"
            accentColor={theme.accent}
            accessibilityLabel={label || undefined}
            onChange={(e, d) => e.type === "set" && d && write(d)}
          />
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label || "Date"}: ${shown}`}
          disabled={!pointer}
          // On iOS an empty date starts at now; its own picker then shows in place.
          onPress={() => (Platform.OS === "ios" ? write(new Date()) : openAndroid())}
          style={({ pressed }) => [field, styles.inputRow, pressed && { opacity: PRESSED_OPACITY }]}
        >
          <T color={current ? theme.fg : theme.faint} style={styles.flex}>
            {shown}
          </T>
        </Pressable>
      )}
      <Problems messages={failedChecks(c, state, scope)} />
    </View>
  );
}

/** A label and the phone's switch. */
export function Switch({ c, scope }: PartProps) {
  const theme = useTheme();
  const { state, setValue, get, text } = useProps(c, scope);
  const pointer = pointerOf(c.value, scope);
  const on = asBoolean(get("value"));
  const label = text("label");
  return (
    <View style={styles.stack}>
      <View style={styles.switchRow}>
        <T style={styles.flex}>{label}</T>
        <NativeSwitch
          value={on}
          disabled={!pointer}
          onValueChange={(next) => {
            if (pointer) setValue(pointer, next);
          }}
          trackColor={{ true: theme.accent, false: theme.raised }}
          // The track is ink, near white in dark: an ink-on thumb keeps "on" visible.
          thumbColor={on ? theme.accentInk : undefined}
          accessibilityLabel={label}
        />
      </View>
      <Problems messages={failedChecks(c, state, scope)} />
    </View>
  );
}

/** Stars out of `max`; editable and bound, a tap sets the score. */
export function Rating({ c, scope }: PartProps) {
  const theme = useTheme();
  const { state, setValue, get, text } = useProps(c, scope);
  const pointer = pointerOf(c.value, scope);
  const { max, value } = ratingOf(get("value"), c.max);
  const label = text("label");
  const editable = c.editable === true && pointer !== null;
  const stars = Array.from({ length: max }, (_, i) => i + 1);
  const star = (n: number) => {
    const on = n <= Math.round(value);
    return <Star color={on ? theme.accent : theme.faint} fill={on ? theme.accent : "transparent"} size={20} strokeWidth={1.75} />;
  };
  return (
    <View style={styles.stack}>
      <Label text={label} />
      {editable ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={label || undefined} style={styles.stars}>
          {stars.map((n) => (
            <Pressable
              key={n}
              accessibilityRole="radio"
              accessibilityLabel={`${n} of ${max}`}
              accessibilityState={{ checked: n === Math.round(value) }}
              onPress={() => setValue(pointer, n)}
              style={styles.starTap}
            >
              {star(n)}
            </Pressable>
          ))}
        </View>
      ) : (
        <View accessible accessibilityRole="image" accessibilityLabel={`${label ? `${label}: ` : ""}${value} of ${max}`} style={styles.stars}>
          {stars.map((n) => (
            <View key={n}>{star(n)}</View>
          ))}
        </View>
      )}
      <Problems messages={failedChecks(c, state, scope)} />
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.xs },
  flex: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  field: { minHeight: TAP, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md },
  inputRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  input: { flex: 1, paddingVertical: space.sm },
  long: { minHeight: 96, textAlignVertical: "top" },
  mark: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: space.md },
  box: { width: 20, height: 20, borderRadius: radius.sm, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radio: { width: 20, height: 20, borderRadius: radius.full, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 10, height: 10, borderRadius: radius.full },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chip: { minHeight: 36, justifyContent: "center", paddingHorizontal: space.md, borderRadius: radius.full, borderWidth: StyleSheet.hairlineWidth },
  sliderHead: { flexDirection: "row", alignItems: "baseline", gap: space.md },
  slider: { height: TAP, justifyContent: "center" },
  track: { height: 4, borderRadius: radius.full, overflow: "hidden" },
  fill: { height: "100%" },
  thumb: { position: "absolute", width: THUMB, height: THUMB, borderRadius: radius.full, borderWidth: 2 },
  iosDate: { alignItems: "flex-start" },
  switchRow: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: space.md },
  stars: { flexDirection: "row", gap: space.xxs },
  starTap: { minWidth: TAP, minHeight: TAP, alignItems: "center", justifyContent: "center" },
});
