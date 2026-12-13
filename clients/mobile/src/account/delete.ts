// Deleting the account: the Cloud deletes it, then this phone signs out.
// A refusal leaves the phone signed in, so the person can try again.

import { isClientError, type CloudClient } from "@zwiim/sdk";

export async function deleteAccount(
  cloud: Pick<CloudClient, "deleteAccount">,
  signOut: () => Promise<void>,
): Promise<void> {
  await cloud.deleteAccount();
  await signOut();
}

/** What to tell the person when deleting failed. */
export function deleteFailedText(error: unknown): string {
  return isClientError(error, "unauthenticated")
    ? "Your sign-in has expired. Sign in again, then delete your account."
    : "Couldn't delete your account. Check your connection and try again.";
}
