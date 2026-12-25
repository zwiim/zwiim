// New session (DESIGN.md, Screen 4), pushed from the Sessions tab's `+` or a
// session strip's `+`: where it runs (that strip's worktree, else the one
// last opened from Workspaces, shown before Start; choosing here never changes it), the agent, the
// options that agent offers (model, effort, mode), and the first prompt. One
// `session.start`, as Desktop sends it; on success the new session replaces
// this screen, on failure nothing is listed and the prompt stays. Where it
// runs is picked from the workspace tree, which can also add a workspace
// (Browse Mac) or a worktree to start in. Never a root: started there, a
// worktree is made first, as Desktop does (a plain folder becomes a
// repository, asking before a large first commit). From the Chats view's `+` it
// is New chat (`chat`): no Workspace field, and the session starts with no
// workspace, its files going to a draft.

import { useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { randomUUID } from "expo-crypto";
import {
  currentMode,
  isClientError,
  isFullAccess,
  largeFolderDetails,
  modesOf,
  supportsFreeSessions,
  type LargeFolderDetails,
  type ModeValue,
  type PromptBlock,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { pickFiles, pickPhotos } from "../attachments/native";
import { UPLOAD_FAILED_MESSAGE } from "../attachments/pending";
import { usePendingAttachments } from "../attachments/usePendingAttachments";
import { useCurrentHost, useHostState } from "../app/hooks";
import type { RootStack } from "../app/navigation";
import { confirmTitle } from "../sessions/controls";
import {
  agentNote,
  canStart,
  choiceLabel,
  confirmBeforeStart,
  choiceValue,
  defaultAgent,
  draftLost,
  filesTarget,
  modeChoosable,
  modeValue,
  offeredAgents,
  startChoices,
  startError,
  startParams,
  startTarget,
  type StartPicks,
  type StartTarget,
} from "../sessions/start";
import { filterChoices, noModelMatch } from "../sessions/controls";
import { currentHost } from "../services";
import { ChoiceList, Field, type Choice } from "../ui/choices";
import { Button, ScreenHeader, Sheet, T } from "../ui/components";
import { Paperclip } from "../ui/icons";
import { AttachSheet, PendingFiles } from "../ui/session";
import { radius, SHEET_LIST_MAX, space, TAP, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { worktreeError } from "../host/workspace";
import { useHostName } from "./HostFrame";
import { modeIcon } from "./SessionControls";
import { GithubProjects, NewWorkspaceChooser, useCanClone, useStartedClones } from "./github";
import { LargeFolder, WorkspaceTree } from "./workspaces";
import { COPY } from "../constants";

type Picking = "workspace" | "agent" | "model" | "effort" | "mode" | "new" | "github" | null;

export function NewSessionScreen({ navigation, route }: NativeStackScreenProps<RootStack, "NewSession">) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const name = useHostName();
  const { view, workspaceId } = useCurrentHost();
  const state = useHostState();
  const live = view?.status === "live";

  // The target starts as the worktree last opened from Workspaces; choosing here doesn't change it.
  const [targetId, setTargetId] = useState<string | null>(null);
  // New chat, from the Sessions tab's Chats view: no workspace to choose, so nothing to make or pick first.
  const chat = route.params?.chat === true && supportsFreeSessions(view?.compat ?? null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [picks, setPicks] = useState<StartPicks>({});
  const [prompt, setPrompt] = useState("");
  const [picking, setPicking] = useState<Picking>(null);
  /** The agent's full-access mode waiting for a yes. */
  const [confirming, setConfirming] = useState<ModeValue | null>(null);
  /** The full-access mode said yes to on this screen. */
  const [confirmed, setConfirmed] = useState<string | null>(null);
  /** The yes asked for comes from Start, which carries on after it. */
  const [startAfter, setStartAfter] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const { height } = useWindowDimensions();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [large, setLarge] = useState<LargeFolderDetails | null>(null);
  const [checking, setChecking] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const attachments = usePendingAttachments(name);

  // Agents as the host has them now (one may have been installed since connecting).
  useEffect(() => {
    if (live) void currentHost.refreshAgents().catch(() => {});
  }, [live]);

  // A workspace just added from the tree (Browse Mac came back here with it).
  const added = route.params?.workspace_id;
  useEffect(() => {
    if (added) setTargetId(added);
  }, [added]);

  // Files' worktree (never a root), else the workspace chosen there.
  const target: StartTarget = chat
    ? { kind: "free" }
    : targetId
      ? startTarget(state.workspaces, targetId)
      : filesTarget(state.workspaces, workspaceId, state.sessionsByWorkspace);
  const agents = useMemo(() => offeredAgents(state.agents), [state.agents]);
  const agent = agents?.find((a) => a.agent === (agentId ?? defaultAgent(agents))) ?? null;
  const options = startChoices(agent, picks);
  const modes = modesOf(options, view?.compat ?? null);
  const mode = modeValue(modes, picks.mode_id);
  const shownMode = currentMode(modes && mode !== null ? { ...modes, current: mode } : null);
  const fullAccess = isFullAccess(modes, mode ?? undefined);
  // The chosen files stand in for their uploads: enough to say whether Start can go.
  const chosen: PromptBlock[] = attachments.enabled
    ? attachments.files.map((f) => ({ type: "attachment", attachment_id: f.attachment_id ?? f.id }))
    : [];
  const ready = canStart({ target, agent, picks, prompt, files: chosen, client_message_id: "" });

  const close = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("Host"));

  const start = async (allowLarge = false, yes: string | null = confirmed) => {
    if (!ready || starting || (target.kind !== "ready" && target.kind !== "new_worktree" && target.kind !== "free")) return;
    // Starting in the agent's full-access mode asks first, as switching to it does.
    if (confirmBeforeStart(modes, mode, yes) && shownMode) {
      setConfirming(shownMode);
      setStartAfter(true);
      return;
    }
    setStarting(true);
    setError(null);
    let workspace: WorkspaceInfo | null = null;
    // A root: make a worktree first, as Desktop does (a plain folder becomes a
    // repository). Once made it is the target, so trying again only starts the session.
    if (target.kind === "new_worktree") {
      try {
        workspace = await currentHost.openWorktree(target.root.workspace_id, { choose: false, allowLarge });
        setLarge(null);
      } catch (e) {
        const details = allowLarge ? null : largeFolderDetails(e);
        setLarge(details);
        if (!details) setError(worktreeError(e, target.root, name));
        setStarting(false);
        return;
      }
      setTargetId(workspace.workspace_id);
    } else if (target.kind === "ready") {
      workspace = target.workspace;
    }
    const made = target.kind === "new_worktree";
    // The draft the start names, once it is sent.
    let draft_id: string | undefined;
    try {
      // The files go into the workspace the session runs in (a chat's draft), before it starts.
      const files = chosen.length > 0 ? await attachments.upload(workspace?.workspace_id ?? { draft: true }) : [];
      if (files === null) {
        setError(made ? `The worktree was created. ${UPLOAD_FAILED_MESSAGE}` : UPLOAD_FAILED_MESSAGE);
        setStarting(false);
        return;
      }
      const request = startParams({
        target: workspace ? { kind: "ready", workspace, label: "" } : target,
        agent,
        picks,
        prompt,
        files,
        draft_id: files.length > 0 ? (attachments.draft.current ?? undefined) : undefined,
        client_message_id: randomUUID(),
      });
      if (!request) {
        setStarting(false);
        return;
      }
      draft_id = request.draft_id;
      const session_id = await currentHost.startSession(request);
      // From a session's `+`: back to it, now showing the new one (one Session deep).
      if (navigation.getState().routes.some((r) => r.name === "Session")) navigation.popTo("Session", { session_id, started: true });
      else navigation.replace("Session", { session_id, started: true });
    } catch (e) {
      if (isClientError(e, "attachment_not_found") || draftLost(e, draft_id)) attachments.forgetUploads();
      const text = startError(e, name, agent?.name ?? null, draft_id);
      setError(made ? `The worktree was created, but the session didn't start. ${text}` : text);
      setStarting(false);
    }
  };

  // The picker opens once the attach sheet has gone; iOS shows one modal at a time.
  const pickingFrom = useRef<"photos" | "files" | null>(null);
  const pick = (from: "photos" | "files") => {
    pickingFrom.current = from;
    setAttaching(false);
  };
  const openPicker = () => {
    const from = pickingFrom.current;
    pickingFrom.current = null;
    if (!from) return;
    (from === "photos" ? pickPhotos() : pickFiles())
      .then(attachments.add)
      .catch(() => setError(from === "photos" ? "Couldn't open your photos." : "Couldn't open Files."));
  };

  const checkAgents = async () => {
    setChecking(true);
    try {
      await currentHost.refreshAgents();
    } catch {
      // The field keeps saying what it knows.
    } finally {
      setChecking(false);
    }
  };

  let where: { text: string; color: string };
  if (target.kind === "ready" || target.kind === "new_worktree") where = { text: target.label, color: theme.fg };
  else if (target.kind === "removed")
    where = { text: target.label ? `${target.label} was archived` : "Workspace removed", color: theme.err };
  else if (target.kind === "none") where = { text: COPY.noWorkspaces, color: theme.mut };
  else where = { text: "Loading…", color: theme.mut };

  const noAgent = agents !== null && defaultAgent(agents) === null;

  // The sheet's list for what's being picked.
  let sheet: { title: string; current: string | null; items: Choice[]; choose(value: string): void } | null = null;
  if (picking === "agent" && agents) {
    sheet = {
      title: "Agent",
      current: agent?.agent ?? null,
      items: agents.map((a) => ({ value: a.agent, label: a.name, detail: agentNote(a), disabled: !a.available })),
      choose: (v) => {
        if (v !== agent?.agent) setPicks({});
        setAgentId(v);
      },
    };
  } else if ((picking === "model" || picking === "effort") && options?.[picking]) {
    const option = options[picking]!;
    sheet = {
      title: picking === "model" ? "Model" : "Effort",
      current: choiceValue(option, picks[picking]),
      items: (picking === "model" ? filterChoices(option.values, modelQuery) : option.values).map((v) => ({
        value: v.value,
        label: v.label,
        detail: v.description,
      })),
      choose: (v) => setPicks((p) => ({ ...p, [picking]: v })),
    };
  } else if (picking === "mode" && modes) {
    sheet = {
      title: "Mode",
      current: mode,
      items: modes.values.map((v) => ({
        value: v.value,
        label: v.label,
        detail: v.description,
        icon: modeIcon(v.kind),
        tint: isFullAccess(modes, v.value) ? theme.needText : undefined,
      })),
      choose: (v) => {
        const value = modes.values.find((m) => m.value === v);
        if (value && v !== mode && isFullAccess(modes, v)) setConfirming(value);
        else setPicks((p) => ({ ...p, mode_id: v }));
      },
    };
  }
  const closeSheet = () => {
    setPicking(null);
    setConfirming(null);
    setStartAfter(false);
    setModelQuery("");
  };
  const canClone = useCanClone();
  // This screen's own clone: started with choose: false, so Files keeps its
  // selection; when done it becomes this session's target. Leaving drops it.
  const pending = useStartedClones((job) => {
    const id = job.worktree_id ?? job.workspace_id;
    if (id) setTargetId(id);
    // Close only if the sheet is still showing the New workspace flow (not
    // reopened for something else, like Model or the full-access confirm).
    if (picking === "new" || picking === "github") closeSheet();
  });
  const folder = () => {
    closeSheet();
    navigation.navigate("BrowseMac", { then: "NewSession" });
  };

  return (
    <View style={[styles.page, { backgroundColor: theme.bg, paddingTop: insets.top }]}>
      <ScreenHeader testID="new-session" title={chat ? COPY.newChat : COPY.newSession} subtitle={`on ${name}`} onBack={close} close />
      <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.group, { backgroundColor: theme.surface }]}>
            {chat ? null : (
              <Field
                first
                label="Workspace"
                value={where.text}
                color={where.color}
                onPress={state.workspaces !== null ? () => setPicking("workspace") : undefined}
                testID="new-session-workspace"
              />
            )}
            <Field
              first={chat}
              label="Agent"
              value={agents === null ? "Loading…" : agent ? agent.name + (agentNote(agent) ? ` · ${agentNote(agent)}` : "") : "None available"}
              color={agent?.available ? theme.fg : theme.mut}
              onPress={agents?.length ? () => setPicking("agent") : undefined}
              testID="new-session-agent"
            />
            {options?.model ? (
              <Field
                label="Model"
                value={choiceLabel(options.model, choiceValue(options.model, picks.model))}
                onPress={() => setPicking("model")}
                testID="new-session-model"
              />
            ) : null}
            {options?.effort ? (
              <Field
                label="Effort"
                value={choiceLabel(options.effort, choiceValue(options.effort, picks.effort))}
                onPress={() => setPicking("effort")}
                testID="new-session-effort"
              />
            ) : null}
            {shownMode && modeChoosable(modes) ? (
              <Field
                label="Mode"
                value={shownMode.label}
                color={fullAccess ? theme.needText : theme.fg}
                onPress={() => setPicking("mode")}
                testID="new-session-mode"
              />
            ) : null}
          </View>

          {target.kind === "removed" ? (
            <T color={theme.mut} testID="new-session-removed">
              The worktree you last opened was archived. Choose where this session runs.
            </T>
          ) : null}
          {noAgent ? (
            <View style={styles.note} testID="new-session-no-agent">
              <T color={theme.mut}>
                No agent is available on {name}. Install one on the host (for example Claude Code), then check again.
              </T>
              <Button kind="secondary" label={COPY.checkAgain} loading={checking} onPress={() => void checkAgents()} />
            </View>
          ) : null}
          {agent?.available && !options ? (
            <T variant="callout" color={theme.mut}>
              Model and mode show here after the first {agent.name} session on {name}.
            </T>
          ) : null}
          {fullAccess && shownMode ? (
            <T variant="callout" color={theme.needText} testID="new-session-full-access">
              {shownMode.label}: the agent runs commands and edits files without asking.
            </T>
          ) : null}

          <T variant="callout" color={theme.mut}>
            First prompt
          </T>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            placeholder="What do you want to work on? Ask for a task list to track progress."
            placeholderTextColor={theme.faint}
            multiline
            textAlignVertical="top"
            style={[type.body, styles.prompt, { color: theme.fg, backgroundColor: theme.surface }]}
            accessibilityLabel="First prompt"
            testID="new-session-prompt"
          />
          {attachments.enabled ? (
            <>
              <PendingFiles
                files={attachments.files}
                errors={attachments.errors}
                disabled={starting}
                onRemove={attachments.remove}
              />
              <View style={styles.attach}>
                <Button
                  kind="secondary"
                  icon={Paperclip}
                  label="Attach files"
                  disabled={starting}
                  onPress={() => setAttaching(true)}
                  testID="new-session-attach"
                />
              </View>
            </>
          ) : null}
        </ScrollView>
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.lg), borderTopColor: theme.line }]}>
          {error ? (
            <T color={theme.err} testID="new-session-error">
              {error}
            </T>
          ) : !live ? (
            <T color={theme.mut}>Not connected to {name}. Start when it's back.</T>
          ) : null}
          {large && target.kind === "new_worktree" ? (
            <LargeFolder
              root={target.root}
              details={large}
              adding={starting}
              onCancel={() => setLarge(null)}
              onAdd={() => void start(true)}
            />
          ) : (
            <Button
              tall
              label={chat ? "Start chat" : "Start session"}
              loading={starting}
              disabled={!ready || !live}
              onPress={() => void start()}
              testID="new-session-start"
            />
          )}
        </View>
      </KeyboardAvoidingView>

      <AttachSheet visible={attaching} onClose={() => setAttaching(false)} onPick={pick} onClosed={openPicker} />
      <Sheet
        visible={sheet !== null || confirming !== null || picking === "workspace" || picking === "new" || picking === "github"}
        onClose={closeSheet}
      >
        {picking === "workspace" ? (
          <WorkspaceTree
            selected={target.kind === "ready" ? target.workspace.workspace_id : target.kind === "new_worktree" ? target.root.workspace_id : null}
            onChoose={(id) => {
              setTargetId(id);
              closeSheet();
            }}
            onNewWorkspace={canClone ? () => setPicking("new") : folder}
          />
        ) : picking === "new" ? (
          <NewWorkspaceChooser onFolder={folder} onGithub={() => setPicking("github")} />
        ) : picking === "github" ? (
          <GithubProjects
            onBack={() => setPicking("new")}
            onOpen={(workspace_id) => {
              setTargetId(workspace_id);
              closeSheet();
            }}
            choose={false}
            onStarted={pending}
          />
        ) : confirming ? (
          <>
            <T variant="title">{confirmTitle(confirming.label)}</T>
            <T color={theme.mut}>{COPY.fullAccessBody}</T>
            <View style={styles.confirm}>
              <Button kind="secondary" label={COPY.keepAsking} onPress={closeSheet} />
              <Button
                kind="destructive"
                label={`${COPY.turnOn} ${confirming.label}`}
                onPress={() => {
                  const yes = confirming.value;
                  const thenStart = startAfter;
                  setConfirmed(yes);
                  setPicks((p) => ({ ...p, mode_id: yes }));
                  closeSheet();
                  if (thenStart) void start(false, yes);
                }}
                testID="new-session-full-access-confirm"
              />
            </View>
          </>
        ) : sheet ? (
          <>
            <T variant="title">{sheet.title}</T>
            {picking === "model" ? (
              <TextInput
                value={modelQuery}
                onChangeText={setModelQuery}
                placeholder={COPY.searchModels}
                placeholderTextColor={theme.faint}
                autoCapitalize="none"
                autoCorrect={false}
                clearButtonMode="while-editing"
                returnKeyType="search"
                style={[type.body, styles.search, { color: theme.fg, backgroundColor: theme.surface }]}
                accessibilityLabel={COPY.searchModels}
                testID="new-model-search"
              />
            ) : null}
            {picking === "model" && sheet.items.length === 0 ? (
              <T color={theme.mut} testID="new-model-empty">
                {noModelMatch(modelQuery)}
              </T>
            ) : null}
            <ChoiceList
              // A long list scrolls inside the sheet instead of running past a small screen.
              style={{ maxHeight: Math.round(height * SHEET_LIST_MAX) }}
              items={sheet.items}
              current={sheet.current}
              onChoose={(value) => {
                const asks = picking === "mode" && value !== mode && isFullAccess(modes, value);
                sheet!.choose(value);
                if (!asks) closeSheet();
              }}
            />
          </>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { padding: space.lg, gap: space.md },
  group: { borderRadius: radius.lg, overflow: "hidden" },
  note: { gap: space.sm, alignItems: "flex-start" },
  prompt: { minHeight: 132, borderRadius: radius.md, padding: space.md },
  footer: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  confirm: { flexDirection: "row", gap: space.sm, justifyContent: "flex-end" },
  attach: { alignItems: "flex-start" },
  search: { height: TAP, borderRadius: radius.md, paddingHorizontal: space.md },
});
