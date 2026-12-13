// Deleting the account: the Cloud deletes it, then this phone signs out.
// A refusal leaves the phone signed in, so the person can try again.

import type { CloudClient } from "@zwiim/sdk";

export async function deleteAccount(
  cloud: Pick<CloudClient, "deleteAccount">,
  signOut: () => Promise<void>,
): Promise<void> {
  await cloud.deleteAccount();
  await signOut();
}
