import { describe, expect, it } from "vitest";
import { CLIENT_CAPABILITIES, evaluateCompatibility } from "../src/client/compat";
import { supportsFreeSessions } from "../src/client/free-session";
import { hello } from "./fakes";

describe("supportsFreeSessions", () => {
  it("follows the Host's session.free capability", () => {
    expect(supportsFreeSessions(evaluateCompatibility(hello({ capabilities: [...CLIENT_CAPABILITIES] })))).toBe(true);
    expect(supportsFreeSessions(evaluateCompatibility(hello({ capabilities: [] })))).toBe(false);
    expect(supportsFreeSessions(null)).toBe(false);
  });
});
