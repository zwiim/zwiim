// What this build connects to, set when the bundle is built:
//
//   EXPO_PUBLIC_ZWIIM_CLOUD_URL           the Zwiim Cloud for Macs whose pairing
//                                         code names none (https; http on loopback only)
//   EXPO_PUBLIC_ZWIIM_RELEASE_URL         where releases are published (optional;
//                                         the project's GitHub Releases by default)
//
// Neither is a secret. The phone has no account: a Mac's pairing code names
// the Cloud it uses, so one build works with any Zwiim Cloud.

import { normalizeCloudUrl } from "@zwiim/sdk";

export interface AppConfig {
  cloudUrl: string;
}

export function appConfig(env: Record<string, string | undefined>): AppConfig | null {
  try {
    return { cloudUrl: normalizeCloudUrl(env.EXPO_PUBLIC_ZWIIM_CLOUD_URL ?? "") };
  } catch {
    return null;
  }
}

// Metro inlines each `process.env.EXPO_PUBLIC_*` read, so they are named one by one.
export const config = appConfig({
  EXPO_PUBLIC_ZWIIM_CLOUD_URL: process.env.EXPO_PUBLIC_ZWIIM_CLOUD_URL,
});

/** Where `release.json` is read from, to find the store build a Host needs. */
export const releasesUrl: string | undefined = process.env.EXPO_PUBLIC_ZWIIM_RELEASE_URL || undefined;
