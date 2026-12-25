// The app's routes (DESIGN.md, Information Architecture): sign in, the
// account's Hosts, the Host shell with its tabs, a session or a new one, a worktree's
// changes, a file, a diff, a terminal or Browse Mac pushed over the shell,
// and pairing as a full-screen modal over either.

import type { NavigatorScreenParams } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useNavigation } from "@react-navigation/native";
import type { HostEntry } from "../host/paired";

export type HostTabs = {
  Sessions: undefined;
  Workspaces: undefined;
  HostTab: undefined;
};

export type RootStack = {
  SignIn: undefined;
  Hosts: undefined;
  Host: NavigatorScreenParams<HostTabs> | undefined;
  /** `started`: this phone just started it, so the host may not list it yet. */
  /** `tool`: open with the worktree drawer on that panel (a Workspaces row opens Changes). */
  Session: { session_id: string; started?: boolean };
  /** `workspace_id`: start there (a workspace just added from its Workspace sheet). */
  NewSession: { workspace_id?: string; chat?: boolean } | undefined;
  /** A worktree with no session yet: its tools and Start a session here. */
  Worktree: { workspace_id: string };
  File: { workspace_id: string; path: string };
  /** A workspace file shown in-app (html, pdf, sheets, Word, images; Share for the rest). */
  Preview: { workspace_id: string; path: string };
  Diff: { workspace_id: string; path: string };
  /** A working tool an agent showed in a session, on the whole phone. */
  AgentUi: { session_id: string; surface_id: string; shown_at: string; title: string };
  /** `then`: where to go once a folder is added (Files unless New session asked). */
  BrowseMac: { then?: "NewSession" } | undefined;
  /** `host`: the one chosen to pair; without it, any of `hosts` the scanned code is for. */
  Pair: { host?: HostEntry; hosts?: HostEntry[] };
};

export const useRootNavigation = () => useNavigation<NativeStackNavigationProp<RootStack>>();
