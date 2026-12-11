// One Agent UI surface on the phone: its components drawn from `root` with
// the phone's own parts, reading the person's copy of its data. Everything
// recomputes from that copy on each change, so a slider moves the totals and
// chart with no call to the agent. The rules each part follows are shared
// with the desktop (`@zwiim/agent-ui`); only the drawing is the phone's.

import { Component, createContext, useContext, useMemo, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type FlexStyle } from "react-native";
import {
  buttonClick,
  childNodes,
  displayValue,
  failedChecks,
  MAX_DEPTH,
  resolve,
  type A2uiComponent,
  type Scope,
  type SurfaceAction,
  type SurfaceState,
} from "@zwiim/agent-ui";
import { T } from "../ui/components";
import { Markdown } from "../ui/markdown";
import { DISABLED_OPACITY, PRESSED_OPACITY, radius, space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { AgentChart } from "./chart";
import { Accordion, Carousel, Modal, Tabs, Tooltip, useOpensModal, useTip } from "./containers";
import { Alert, Avatar, Badge, CodeBlock, Gauge, Grid, KeyValue, Link, PartIcon, Picture, Progress, Stat, Timeline } from "./display";
import { CheckBox, ChoicePicker, DateTimeInput, Rating, Slider, Switch, TextField } from "./inputs";
import { AgentTable } from "./table";

export interface SurfaceContextValue {
  state: SurfaceState;
  setValue(pointer: string, value: unknown): void;
  onAction(action: SurfaceAction): void;
  /** A link the person tapped; the caller asks before opening it. */
  onOpenUrl(url: string): void;
}

const SurfaceContext = createContext<SurfaceContextValue | null>(null);

export function useSurface(): SurfaceContextValue {
  const ctx = useContext(SurfaceContext);
  if (!ctx) throw new Error("An Agent UI part is drawn outside its surface.");
  return ctx;
}

/** The text color parts take inside a filled button, so a label reads on its fill. */
const InkContext = createContext<string | null>(null);

/** The color text takes here: the enclosing button's ink, else `fallback`. */
export function useInk(fallback: string): string {
  return useContext(InkContext) ?? fallback;
}

/** What every part gets: its component, its template scope, and how deep it sits. */
export type PartProps = { c: A2uiComponent; scope?: Scope; depth: number };

/** A prop's value worked out, and as text ("" when it has none). */
export function useProps(c: A2uiComponent, scope?: Scope) {
  const ctx = useSurface();
  const get = (name: string) => resolve(c[name], ctx.state, scope);
  const text = (name: string) => {
    const v = get(name);
    return v === undefined || v === null ? "" : displayValue(v);
  };
  return { ...ctx, get, text };
}

class PartBoundary extends Component<{ resetKey: unknown; children: ReactNode }, { failed: boolean; key: unknown }> {
  state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { resetKey: unknown }, state: { failed: boolean; key: unknown }) {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }
  render() {
    return this.state.failed ? <Placeholder /> : this.props.children;
  }
}

function Placeholder() {
  const theme = useTheme();
  return (
    <View style={[styles.placeholder, { borderColor: theme.lineStrong }]}>
      <T variant="callout" color={theme.mut}>
        This part couldn't be shown.
      </T>
    </View>
  );
}

/** Component `id`, in `scope` when it is a template's child. */
export function Node({ id, scope, depth = 0 }: { id: string; scope?: Scope; depth?: number }) {
  const { state } = useSurface();
  const c = state.components.get(id);
  if (!c || depth > MAX_DEPTH) return <Placeholder />;
  return (
    <PartBoundary resetKey={state}>
      <Part c={c} scope={scope} depth={depth} />
    </PartBoundary>
  );
}

export function Children({ list, scope, depth }: { list: unknown; scope?: Scope; depth: number }) {
  const { state } = useSurface();
  return (
    <>
      {childNodes(list, state, scope).map((n, i) => (
        <Node key={`${n.id}-${i}`} id={n.id} scope={n.scope} depth={depth + 1} />
      ))}
    </>
  );
}

/** The messages of an input's failing checks, under it. */
export function Problems({ messages }: { messages: string[] }) {
  const theme = useTheme();
  if (messages.length === 0) return null;
  return (
    <View>
      {messages.map((m, i) => (
        <T key={i} variant="callout" color={theme.err}>
          {m}
        </T>
      ))}
    </View>
  );
}

const JUSTIFY: Record<string, FlexStyle["justifyContent"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  spaceBetween: "space-between",
  spaceAround: "space-around",
  spaceEvenly: "space-evenly",
  stretch: "flex-start",
};
const ALIGN: Record<string, FlexStyle["alignItems"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
};

function Part({ c, scope, depth }: PartProps) {
  const theme = useTheme();
  const ink = useInk(theme.fg);
  const opensModal = useOpensModal();
  const tip = useTip();
  const { state, onAction, onOpenUrl, get, text } = useProps(c, scope);
  const flex = (row: boolean): FlexStyle => ({
    flexDirection: row ? "row" : "column",
    flexWrap: row ? "wrap" : "nowrap",
    gap: space.md,
    justifyContent: JUSTIFY[String(c.justify)] ?? "flex-start",
    alignItems: ALIGN[String(c.align)] ?? (row ? "flex-start" : "stretch"),
    minWidth: 0,
  });

  switch (c.component) {
    case "Text":
      return c.variant === "caption" ? (
        <T variant="callout" color={theme.mut}>
          {text("text")}
        </T>
      ) : (
        <T color={ink}>{text("text")}</T>
      );
    case "Image":
      return <Picture description={text("description")} />;
    case "Icon":
      return <PartIcon name={String(c.name)} />;
    case "Row":
      return (
        <View style={flex(true)}>
          <Children list={c.children} scope={scope} depth={depth} />
        </View>
      );
    case "Column":
      return (
        <View style={flex(false)}>
          <Children list={c.children} scope={scope} depth={depth} />
        </View>
      );
    case "List":
      return (
        <View style={flex(c.direction === "horizontal")} accessibilityRole="list">
          <Children list={c.children} scope={scope} depth={depth} />
        </View>
      );
    case "Card":
      return (
        <View style={[styles.card, { borderColor: theme.lineStrong }]}>
          <Node id={String(c.child)} scope={scope} depth={depth + 1} />
        </View>
      );
    case "Divider":
      return c.axis === "vertical" ? (
        <View style={[styles.vrule, { backgroundColor: theme.line }]} />
      ) : (
        <View style={[styles.rule, { backgroundColor: theme.line }]} />
      );
    case "Tabs":
      return <Tabs c={c} scope={scope} depth={depth} />;
    case "Modal":
      return <Modal c={c} scope={scope} depth={depth} />;
    case "Button": {
      const blocked = failedChecks(c, state, scope).length > 0;
      const primary = c.variant === "primary";
      const borderless = c.variant === "borderless";
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: blocked }}
          accessibilityHint={tip?.text}
          disabled={blocked}
          onLongPress={tip?.toggle}
          onPress={() => {
            const click = buttonClick(c, state, scope);
            if (click && "action" in click) onAction(click.action);
            else if (click) onOpenUrl(click.openUrl);
            opensModal?.();
          }}
          style={({ pressed }) => [
            styles.button,
            primary && { backgroundColor: theme.accent },
            !primary && !borderless && { borderColor: theme.lineStrong, borderWidth: StyleSheet.hairlineWidth },
            blocked && styles.blocked,
            pressed && { opacity: PRESSED_OPACITY },
          ]}
        >
          <InkContext.Provider value={primary ? theme.accentInk : theme.fg}>
            <Node id={String(c.child)} scope={scope} depth={depth + 1} />
          </InkContext.Provider>
        </Pressable>
      );
    }
    case "TextField":
      return <TextField c={c} scope={scope} depth={depth} />;
    case "CheckBox":
      return <CheckBox c={c} scope={scope} depth={depth} />;
    case "ChoicePicker":
      return <ChoicePicker c={c} scope={scope} depth={depth} />;
    case "Slider":
      return <Slider c={c} scope={scope} depth={depth} />;
    case "DateTimeInput":
      return <DateTimeInput c={c} scope={scope} depth={depth} />;
    case "Stat":
      return <Stat c={c} scope={scope} depth={depth} />;
    case "Chart":
      return <AgentChart c={c} scope={scope} depth={depth} />;
    case "Table":
      return <AgentTable c={c} scope={scope} depth={depth} />;
    case "Markdown":
      return <Markdown text={text("text")} />;
    case "CodeBlock":
      return <CodeBlock code={text("code")} language={text("language")} />;
    case "Progress":
      return <Progress value={get("value")} max={get("max")} label={text("label")} />;
    case "Alert":
      return <Alert c={c} scope={scope} depth={depth} />;
    case "Badge":
      return <Badge c={c} scope={scope} depth={depth} />;
    case "KeyValue":
      return <KeyValue c={c} scope={scope} depth={depth} />;
    case "Timeline":
      return <Timeline c={c} scope={scope} depth={depth} />;
    case "Avatar":
      return <Avatar c={c} scope={scope} depth={depth} />;
    case "Grid":
      return <Grid c={c} scope={scope} depth={depth} />;
    case "Gauge":
      return <Gauge c={c} scope={scope} depth={depth} />;
    case "Link":
      return <Link c={c} scope={scope} depth={depth} />;
    case "Switch":
      return <Switch c={c} scope={scope} depth={depth} />;
    case "Rating":
      return <Rating c={c} scope={scope} depth={depth} />;
    case "Accordion":
      return <Accordion c={c} scope={scope} depth={depth} />;
    case "Carousel":
      return <Carousel c={c} scope={scope} depth={depth} />;
    case "Tooltip":
      return <Tooltip c={c} scope={scope} depth={depth} />;
    default:
      return <Placeholder />;
  }
}

/** Draws `state` from its `root` component; inputs write through `setValue`. */
export function SurfaceView({ state, setValue, onAction, onOpenUrl }: SurfaceContextValue) {
  const ctx = useMemo(() => ({ state, setValue, onAction, onOpenUrl }), [state, setValue, onAction, onOpenUrl]);
  return (
    <SurfaceContext.Provider value={ctx}>
      <View style={styles.root}>
        <Node id="root" />
      </View>
    </SurfaceContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.md },
  placeholder: {
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, padding: space.md },
  rule: { height: StyleSheet.hairlineWidth, alignSelf: "stretch" },
  vrule: { width: StyleSheet.hairlineWidth, alignSelf: "stretch" },
  button: {
    minHeight: TAP,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    alignSelf: "flex-start",
    alignItems: "center",
    justifyContent: "center",
  },
  blocked: { opacity: DISABLED_OPACITY },
});
