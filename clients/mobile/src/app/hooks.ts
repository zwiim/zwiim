// React views of the app's services.

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { NavigationContext } from "@react-navigation/native";
import { Keyboard, Platform } from "react-native";
import {
  initialHostState,
  isClientError,
  type ConnectionMode,
  type HostState,
  type HostStore,
  type KeepAwakeStatus,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { accountHosts, byLastUsed, type HostEntry } from "../account/hosts";
import { throttledStore, type StoreSource } from "../host/throttle";
import type { CurrentHostState } from "../host/current";
import { currentWorkspace } from "../host/workspace";
import type { TerminalScreen } from "../terminal/screen";
import { pendingCount } from "../sessions/model";
import { preferences, secureStore } from "../platform/native";
import type { AppearanceChoice } from "../platform/capabilities";
import { appearance, auth, cloud, currentHost } from "../services";
import { useAccount } from "./account";
import { MS_PER_SECOND } from "../constants";

/** The host being controlled, and its connection. */
export function useCurrentHost(): CurrentHostState {
  return useSyncExternalStore(currentHost.subscribe, () => currentHost.state);
}

const NO_HOST_STATE = initialHostState();
const noSubscription = () => () => {};

// Screens read the host store at most this often, so streamed text also shows at this pace: a streaming
// session changes the store many times a second, and each change re-renders every screen reading it.
const HOST_RENDER_INTERVAL_MS = 200;
const throttledStores = new WeakMap<HostStore, StoreSource<HostState>>();

function throttledHostStore(store: HostStore): StoreSource<HostState> {
  let throttled = throttledStores.get(store);
  if (!throttled) throttledStores.set(store, (throttled = throttledStore(store, HOST_RENDER_INTERVAL_MS)));
  return throttled;
}

/**
 * Whether this screen is the one shown; true outside a navigator. Off screen, a screen keeps what it last read of
 * the host and its clocks stop: the host's stream would otherwise re-render screens no one sees.
 */
export function useOnScreen(): boolean {
  const navigation = useContext(NavigationContext);
  const [on, setOn] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    setOn(navigation.isFocused());
    const offFocus = navigation.addListener("focus", () => setOn(true));
    const offBlur = navigation.addListener("blur", () => setOn(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return on;
}

function useHostSelector<T>(select: (state: HostState) => T): T {
  const { store } = useCurrentHost();
  const on = useOnScreen();
  const source = store ? throttledHostStore(store) : null;
  const last = useRef<{ value: T } | null>(null);
  const read = () => {
    if (on || !last.current) last.current = { value: select(source?.getState() ?? NO_HOST_STATE) };
    return last.current.value;
  };
  return useSyncExternalStore<T>((on && source?.subscribe) || noSubscription, read);
}

/** The current host's workspaces, sessions and their live views. */
export function useHostState(): HostState {
  return useHostSelector((s) => s);
}

/** Whether the current host keeps its Mac awake, as its feed last said. */
export function useKeepAwake(): KeepAwakeStatus | null {
  return useHostSelector((s) => s.keepAwake);
}

/** Requests pending across the current host. */
export function usePendingCount(): number {
  return useHostSelector(pendingCount);
}

/** The worktree last opened from Workspaces (New session's default). */
export function useWorkspace(): WorkspaceInfo | null {
  const { workspaceId } = useCurrentHost();
  const workspaces = useHostSelector((s) => s.workspaces);
  const sessions = useHostSelector((s) => s.sessionsByWorkspace);
  return currentWorkspace(workspaces, workspaceId, sessions);
}

export interface Loaded<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload(): void;
}

/**
 * Something read from the host, read again whenever `key` changes, on
 * `reload()`, and when the connection comes back. `key` null: nothing to read.
 */
export function useHostRead<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const { view } = useCurrentHost();
  const live = view?.status === "live";
  const [state, setState] = useState<{ key: string | null; data: T | null; error: unknown; loading: boolean }>({
    key: null,
    data: null,
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (key === null || !live) return;
    let current = true;
    // Another key starts empty; the same one keeps its data while it refreshes.
    setState((s) => (s.key === key ? { ...s, loading: true } : { key, data: null, error: null, loading: true }));
    loadRef.current().then(
      (data) => current && setState({ key, data, error: null, loading: false }),
      (error: unknown) => current && setState({ key, data: null, error, loading: false }),
    );
    return () => {
      current = false;
    };
  }, [key, live, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const mine = state.key === key;
  // The same object while nothing changed, so a memoized view that takes it skips a re-render.
  return useMemo(
    () => ({ data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine || state.loading, reload }),
    [mine, state, reload],
  );
}

/** A terminal's screen while `terminal_id` is set, streamed from the host. */
export function useTerminalScreen(terminal_id: string | null): TerminalScreen | null {
  const { store } = useCurrentHost();
  const [screen, setScreen] = useState<TerminalScreen | null>(null);
  useEffect(() => {
    if (!store || !terminal_id) return;
    const hold = currentHost.openTerminal(terminal_id);
    setScreen(hold?.screen ?? null);
    return () => {
      hold?.release();
      setScreen(null);
    };
  }, [store, terminal_id]);
  useSyncExternalStore(screen?.subscribe ?? noSubscription, () => screen?.version ?? 0);
  return screen;
}

/** The time in ms, ticking every second while `ticking` and on screen. */
export function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  const on = useOnScreen();
  useEffect(() => {
    setNow(Date.now());
    if (!ticking || !on) return;
    const timer = setInterval(() => setNow(Date.now()), MS_PER_SECOND);
    return () => clearInterval(timer);
  }, [ticking, on]);
  return now;
}

/** The account's hosts, last used first, with the connection mode kept for each. */
export function useAccountHosts() {
  const { signedOut } = useAccount();
  const [hosts, setHosts] = useState<HostEntry[] | null>(null);
  const [modes, setModes] = useState<Record<string, ConnectionMode>>({});
  const [loading, setLoading] = useState(false);
  const [unreachable, setUnreachable] = useState(false);

  const load = useCallback(async () => {
    if (!cloud || !auth) return;
    setLoading(true);
    try {
      const [list, last, kept] = await Promise.all([
        accountHosts(cloud, secureStore, () => auth!.accessToken(true)),
        preferences.lastHost(),
        preferences.connectionModes(),
      ]);
      setHosts(byLastUsed(list, last?.host_id ?? null));
      setModes(kept);
      setUnreachable(false);
    } catch (e) {
      if (isClientError(e, "unauthenticated")) signedOut();
      else setUnreachable(true);
    } finally {
      setLoading(false);
    }
  }, [signedOut]);

  return { hosts, modes, loading, unreachable, load };
}

const subscribeAppearance = (listener: () => void) => appearance.subscribe(listener);
const appearanceState = () => appearance.state;

/** The Appearance settings: the theme and the needs-you highlight. */
export function useAppearance(): AppearanceChoice {
  return useSyncExternalStore(subscribeAppearance, appearanceState);
}

/** Whether the keyboard is up: the composer rides it; floating bars and buttons step aside. */
export function useKeyboardShown(): boolean {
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
