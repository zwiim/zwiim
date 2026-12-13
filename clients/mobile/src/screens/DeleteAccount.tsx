// Delete account: a destructive button that asks first, in a sheet saying
// what goes and what stays. A refusal keeps the sheet open with the reason.

import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { deleteFailedText } from "../account/delete";
import { COPY } from "../constants";
import { Button, Sheet, T } from "../ui/components";
import { space } from "../ui/tokens";
import { useTheme } from "../ui/theme";

export function DeleteAccountButton({ onDelete }: { onDelete(): Promise<void> }) {
  const theme = useTheme();
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const close = () => {
    if (deleting) return;
    setAsking(false);
    setFailure(null);
  };

  return (
    <>
      <Button testID="delete-account" kind="destructive" label={COPY.deleteAccount} onPress={() => setAsking(true)} />
      <Sheet visible={asking} onClose={close}>
        <View style={styles.body}>
          <T variant="title">Delete your Zwiim account?</T>
          <T color={theme.mut}>
            This deletes your account, the list of computers on it and its usage history. Your computers keep their
            projects, chats and settings. This can't be undone.
          </T>
          {failure ? <T color={theme.err}>{failure}</T> : null}
          <Button
            tall
            testID="delete-account-confirm"
            kind="destructive"
            label={COPY.deleteAccount}
            loading={deleting}
            onPress={() => {
              setDeleting(true);
              setFailure(null);
              onDelete().catch((e: unknown) => {
                setDeleting(false);
                setFailure(deleteFailedText(e));
              });
            }}
          />
          <Button tall kind="secondary" label={COPY.cancel} disabled={deleting} onPress={close} />
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.sm },
});
