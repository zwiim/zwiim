// The signed-in account, for the screens under it, and signing out.

import { createContext, useContext } from "react";
import type { Account } from "../account/auth";

export interface AccountContext {
  account: Account;
  /** Sign out here: forget the account session, keep every pairing. */
  signOut(): Promise<void>;
  /**
   * Delete the account on the Cloud, then sign out here; pairings stay.
   * Rejects, still signed in, when the Cloud refuses. `null` in a build
   * without a Cloud.
   */
  deleteAccount: (() => Promise<void>) | null;
  /** The account was signed out elsewhere (a refused renewal). */
  signedOut(): void;
}

export const AccountScope = createContext<AccountContext | null>(null);

export function useAccount(): AccountContext {
  const value = useContext(AccountScope);
  if (!value) throw new Error("useAccount outside AccountScope");
  return value;
}
