// Move a chat into a worktree (DESIGN.md, Screen 5): pick a worktree, then
// confirm. A new session there carries the chat's last exchange on; the chat
// stays, saying where it went. When the chat cannot move now, the sheet says
// why instead of the worktrees.

import { useState } from "react";
import { useHostState } from "../app/hooks";
import { oneReset } from "../sessions/revert";
import { findSession } from "../sessions/model";
import { moveBlocked, moveError, moveTurn, placeName } from "../sessions/move";
import { currentHost } from "../services";
import { Button, Sheet, T } from "../ui/components";
import { useTheme } from "../ui/theme";
import { WorkspaceTree } from "./workspaces";
import { COPY } from "../constants";

const TITLE = "Move to a worktree";

export function MoveChatSheet({
  visible,
  onClose,
  session_id,
  hostName,
  connected,
  onMoved,
}: {
  visible: boolean;
  onClose(): void;
  session_id: string;
  hostName: string;
  connected: boolean;
  /** The new session the move made. The sheet has closed. */
  onMoved(session_id: string): void;
}) {
  const theme = useTheme();
  const state = useHostState();
  const [picked, setPicked] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run] = useState(() => oneReset<void>());
  const view = state.sessions[session_id];
  const blocked = moveBlocked({
    chat: findSession(state, session_id) ?? undefined,
    view,
    online: connected,
    workspaces: state.workspaces,
  });
  const turn = moveTurn(view?.history);
  const finish = () => {
    setPicked(null);
    setError(null);
    onClose();
  };
  // Not while the move is on its way: its outcome is shown here.
  const close = () => {
    if (!moving) finish();
  };
  // Once, however often Move is tapped: a second would fork the chat again.
  const move = () =>
    run(async () => {
      if (!picked || !turn) return;
      setMoving(true);
      setError(null);
      try {
        const moved = await currentHost.forkSession(session_id, turn.turn_id, "worktree", picked);
        setMoving(false);
        finish();
        onMoved(moved.session_id);
      } catch (e) {
        setMoving(false);
        setError(moveError(e, hostName));
      }
    });
  return (
    <Sheet visible={visible} onClose={close}>
      {picked === null && !blocked && view?.history ? (
        <WorkspaceTree title={TITLE} selected={null} onChoose={setPicked} />
      ) : picked === null ? (
        <>
          <T variant="title">{TITLE}</T>
          <T color={theme.mut} testID="move-blocked">
            {blocked ?? "Loading the chat…"}
          </T>
          <Button tall kind="secondary" label={COPY.close} onPress={close} />
        </>
      ) : (
        <>
          <T variant="title">Move to {placeName(picked, state.workspaces)}?</T>
          <T color={theme.mut}>
            A new session there carries this chat on. This chat stays, saying where it went. Files in its folder stay
            behind.
          </T>
          {error || blocked ? (
            <T color={theme.err} testID="move-error">
              {error ?? blocked}
            </T>
          ) : null}
          <Button tall label="Move" loading={moving} disabled={!!blocked || !turn} onPress={() => void move()} testID="move-confirm" />
          <Button tall kind="secondary" label={COPY.cancel} onPress={close} />
        </>
      )}
    </Sheet>
  );
}
