// Terminals (DESIGN.md, Screen 5, the drawer's Terminal panel): a watching
// surface first, an input surface second. A terminal follows its output, takes
// a line or a key at a time, and can be killed. The phone never resizes the Host's
// PTY: it is shared with Desktop, so the view scrolls sideways instead.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isClientError } from "@zwiim/sdk";
import { useCurrentHost, useHostState, useTerminalScreen } from "../app/hooks";
import { currentHost } from "../services";
import { keySequence, type TermLine } from "../terminal/screen";
import { Banner, Button, EmptyState, Sheet, T } from "../ui/components";
import { useCharWidth, WideList } from "../ui/code";
import { ArrowUp, Icon } from "../ui/icons";
import { KeysRow, TERM_LINE_HEIGHT, TermRow, type TermKey } from "../ui/terminal";
import { MONO_MAX_SCALE, PRESSED_OPACITY, radius, ROW_MIN_HEIGHT, space, TAP, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { useHostName } from "./HostFrame";
import { COPY } from "../constants";

export function terminalError(e: unknown, hostName: string, doing: string): string {
  if (isClientError(e, "network") || isClientError(e, "timeout")) return `Not connected to ${hostName}. Try again when it's back.`;
  if (isClientError(e, "unknown_outcome")) return COPY.unsureRefreshed;
  if (isClientError(e, "not_found")) return "This terminal has ended.";
  return `Couldn't ${doing}. Try again.`;
}

/**
 * A terminal's output, following its tail, with the command line and keys
 * while it runs; "gone" once the host no longer lists it. `inset` false:
 * inside the drawer, which keeps clear of the home indicator itself.
 */
export function TerminalBody({ terminal_id, inset = true, onBack }: { terminal_id: string; inset?: boolean; onBack?(): void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const hostName = useHostName();
  const { view } = useCurrentHost();
  const { terminals, workspaces } = useHostState();
  const meta = terminals[terminal_id];
  const screen = useTerminalScreen(terminal_id);
  const live = view?.status === "live";
  const alive = meta?.alive ?? false;
  const bottom = inset ? insets.bottom : 0;
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState("");
  // Inside the drawer the body starts well below the window's top; the keyboard is measured from there.
  const frame = useRef<View>(null);
  const [top, setTop] = useState(0);

  const send = useCallback(
    (data: string) => {
      setError(null);
      currentHost.writeTerminal(terminal_id, data).catch((e) => setError(terminalError(e, hostName, "send that")));
    },
    [terminal_id, hostName],
  );
  const key = (k: TermKey) => send(keySequence(k, screen?.applicationCursor ?? false));
  const submit = () => {
    send(`${line}\r`);
    setLine("");
  };

  if (!meta && workspaces !== null) {
    return (
      <EmptyState
        glyph=">_"
        title="This terminal is gone"
        body={`${hostName} no longer lists it.`}
        action={onBack ? <Button kind="secondary" label={COPY.back} onPress={onBack} /> : undefined}
      />
    );
  }
  return (
    <View
      ref={frame}
      style={styles.page}
      onLayout={() => {
        if (!inset) frame.current?.measureInWindow((_x, y) => setTop(y));
      }}
    >
      <KeyboardAvoidingView
        style={styles.page}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={inset ? 0 : top}
      >
        <View style={[styles.page, !live && styles.dim]}>
          <Output lines={screen?.lines() ?? []} />
        </View>
        {error ? <Banner text={error} /> : null}
        {alive ? (
          <View style={[styles.bar, { backgroundColor: theme.bg, borderTopColor: theme.line, paddingBottom: Math.max(bottom, space.sm) }]}>
            <View style={styles.inputRow}>
              <TextInput
                value={line}
                onChangeText={setLine}
                placeholder="Run a command…"
                placeholderTextColor={theme.faint}
                editable={live}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                returnKeyType="send"
                submitBehavior="submit"
                onSubmitEditing={submit}
                maxFontSizeMultiplier={MONO_MAX_SCALE}
                style={[type.mono, styles.input, { color: theme.fg, backgroundColor: theme.surface }]}
                accessibilityLabel="Command"
                testID="terminal-input"
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={COPY.send}
                disabled={!live}
                onPress={submit}
                style={({ pressed }) => [styles.send, { backgroundColor: theme.accent, opacity: !live ? 0.4 : pressed ? PRESSED_OPACITY : 1 }]}
                testID="terminal-send"
              >
                <Icon icon={ArrowUp} color={theme.accentInk} size={20} />
              </Pressable>
            </View>
            <KeysRow onKey={key} disabled={!live} />
          </View>
        ) : meta ? (
          <View style={[styles.exited, { backgroundColor: theme.bg, borderTopColor: theme.line, paddingBottom: bottom }]}>
            <T variant="monoSm" color={theme.mut} testID="terminal-exited">
              Exited · output kept on {hostName}
            </T>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </View>
  );
}

/** Kill a terminal, confirmed: its process ends on the host. A refusal stays in the sheet. */
export function TerminalKillSheet({ terminal_id, visible, onClose }: { terminal_id: string; visible: boolean; onClose(): void }) {
  const theme = useTheme();
  const hostName = useHostName();
  const meta = useHostState().terminals[terminal_id];
  const [killing, setKilling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setError(null);
    onClose();
  };
  const kill = async () => {
    setKilling(true);
    setError(null);
    try {
      await currentHost.killTerminal(terminal_id);
      close();
    } catch (e) {
      setError(terminalError(e, hostName, "kill the terminal"));
    } finally {
      setKilling(false);
    }
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <T variant="title">Kill {meta?.title ?? "Terminal"}?</T>
      <T color={theme.mut}>Its process ends on {hostName}, for Desktop too.</T>
      {error ? (
        <T color={theme.err} testID="terminal-kill-error">
          {error}
        </T>
      ) : null}
      <Button tall kind="destructive" label="Kill terminal" loading={killing} onPress={() => void kill()} testID="terminal-kill-confirm" />
      <Button tall kind="secondary" label={COPY.cancel} onPress={close} />
    </Sheet>
  );
}

/** The output, following the tail until scrolled up; `↓ Live` resumes. */
function Output({ lines }: { lines: TermLine[] }) {
  const theme = useTheme();
  const list = useRef<FlatList<TermLine>>(null);
  const [following, setFollowing] = useState(true);
  const [cw, probe] = useCharWidth("term");
  const longest = lines.reduce((n, l) => Math.max(n, l.text.length), 0);

  useEffect(() => {
    if (following && lines.length) list.current?.scrollToEnd({ animated: false });
  }, [lines, following]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - TERM_LINE_HEIGHT * 2;
    if (atEnd !== following) setFollowing(atEnd);
  };

  return (
    <View style={[styles.page, { backgroundColor: theme.code }]} testID="terminal-output">
      {probe}
      <WideList
        ref={list}
        data={lines}
        width={Math.max(longest * cw + space.md * 2, 1)}
        keyExtractor={(l) => String(l.row)}
        renderItem={({ item }) => <TermRow line={item} />}
        getItemLayout={(_, i) => ({ length: TERM_LINE_HEIGHT, offset: TERM_LINE_HEIGHT * i + space.sm, index: i })}
        initialNumToRender={80}
        windowSize={7}
        contentContainerStyle={styles.output}
        onScrollBeginDrag={() => setFollowing(false)}
        onMomentumScrollEnd={onScroll}
        onScrollEndDrag={onScroll}
        keyboardShouldPersistTaps="handled"
      />
      {following ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Follow live output"
          onPress={() => {
            setFollowing(true);
            list.current?.scrollToEnd({ animated: true });
          }}
          style={[styles.livePill, { backgroundColor: theme.raised }]}
          testID="terminal-live"
        >
          <T variant="monoSm" color={theme.accent}>
            ↓ Live
          </T>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  dim: { opacity: 0.6 },
  output: { paddingVertical: space.sm, paddingHorizontal: space.md },
  livePill: {
    position: "absolute",
    bottom: space.md,
    alignSelf: "center",
    height: 32,
    borderRadius: radius.full,
    paddingHorizontal: space.md,
    justifyContent: "center",
  },
  bar: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md, paddingTop: space.sm, gap: space.sm },
  inputRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  input: { flex: 1, height: TAP, borderRadius: radius.md, paddingHorizontal: space.md },
  send: { width: TAP, height: TAP, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  exited: { minHeight: ROW_MIN_HEIGHT, justifyContent: "center", paddingHorizontal: space.lg, borderTopWidth: StyleSheet.hairlineWidth },
});
