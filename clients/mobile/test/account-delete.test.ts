import { describe, expect, it } from "vitest";
import { deleteAccount } from "../src/account/delete";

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
});
