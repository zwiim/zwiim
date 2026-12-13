import { ZwiimClientError } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { deleteAccount, deleteFailedText } from "../src/account/delete";

describe("deleting the account", () => {
  it("signs out once the Cloud has deleted the account", async () => {
    const calls: string[] = [];
    await deleteAccount(
      { deleteAccount: async () => void calls.push("cloud") },
      async () => void calls.push("signOut"),
    );
    expect(calls).toEqual(["cloud", "signOut"]);
  });

  it("stays signed in when the Cloud refuses", async () => {
    let signedOut = false;
    const refused = new Error("Zwiim Cloud: HTTP 503");
    await expect(
      deleteAccount(
        { deleteAccount: async () => Promise.reject(refused) },
        async () => {
          signedOut = true;
        },
      ),
    ).rejects.toBe(refused);
    expect(signedOut).toBe(false);
  });

  it("says to sign in again when the sign-in expired, else to check the connection", () => {
    expect(deleteFailedText(new ZwiimClientError("unauthenticated", "Sign in to reach your hosts"))).toBe(
      "Your sign-in has expired. Sign in again, then delete your account.",
    );
    expect(deleteFailedText(new ZwiimClientError("cloud_unavailable", "Zwiim Cloud unreachable"))).toBe(
      "Couldn't delete your account. Check your connection and try again.",
    );
  });
});
