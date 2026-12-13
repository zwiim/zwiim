// Delete account: a destructive button that asks first, in a sheet saying
// what goes and what stays. A refusal keeps the sheet open with the reason.

import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccount } from "../app/account";
import { COPY } from "../constants";
import { cloud } from "../services";
import { Button, Sheet, T } from "../ui/components";
import { space } from "../ui/tokens";
import { useTheme } from "../ui/theme";

export function DeleteAccountButton() {
  const theme = useTheme();
  const { deleteAccount } = useAccount();
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  // Without a Cloud there is no account to delete.
  if (!cloud) return null;

  const close = () => {
    if (deleting) return;
    setAsking(false);
    setFailed(false);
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
          {failed ? (
            <T color={theme.err}>Couldn't delete your account. Check your connection and try again.</T>
          ) : null}
          <Button
            tall
            testID="delete-account-confirm"
            kind="destructive"
            label={COPY.deleteAccount}
            loading={deleting}
            onPress={() => {
              setDeleting(true);
              setFailed(false);
              deleteAccount().catch(() => {
                setDeleting(false);
                setFailed(true);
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
