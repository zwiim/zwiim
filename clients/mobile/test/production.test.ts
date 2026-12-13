import { describe, expect, it } from "vitest";
import { productionProblems } from "../scripts/check-production.mjs";
import appJson from "../app.json";

const prod = {
  EXPO_PUBLIC_ZWIIM_CLOUD_URL: "https://cloud.zwiim.dev",
};

describe("a production build's configuration", () => {
  it("accepts production services", () => {
    expect(productionProblems(prod, appJson)).toEqual([]);
  });

  it("refuses development services and provisioning", () => {
    const problems: string[] = productionProblems(
      {
        ...prod,
        EXPO_PUBLIC_ZWIIM_CLOUD_URL: "https://abc.trycloudflare.com",
        EXPO_PUBLIC_ZWIIM_DEV_LINK: "zwiim://dev?provision=x",
      },
      appJson,
    );
    expect(problems).toEqual([
      "EXPO_PUBLIC_ZWIIM_CLOUD_URL is a temporary tunnel",
      "EXPO_PUBLIC_ZWIIM_DEV_LINK is set: development provisioning in a store build",
    ]);
    expect(productionProblems({ ...prod, EXPO_PUBLIC_ZWIIM_CLOUD_URL: "http://127.0.0.1:8787" }, appJson)).toEqual([
      "EXPO_PUBLIC_ZWIIM_CLOUD_URL must be https",
      "EXPO_PUBLIC_ZWIIM_CLOUD_URL points at this machine",
    ]);
    expect(productionProblems({}, appJson)).toEqual(["EXPO_PUBLIC_ZWIIM_CLOUD_URL is not set"]);
  });
});
