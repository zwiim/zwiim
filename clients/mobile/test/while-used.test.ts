import { describe, expect, it } from "vitest";
import { whileUsed } from "../src/ui/while-used";

describe("whileUsed", () => {
  it("runs one thing for every user at once: started by the first, stopped after the last", () => {
    const log: string[] = [];
    const use = whileUsed(() => {
      log.push("start");
      return () => log.push("stop");
    });
    const a = use();
    const b = use();
    expect(log).toEqual(["start"]);
    a();
    a(); // letting go twice counts once
    expect(log).toEqual(["start"]);
    b();
    expect(log).toEqual(["start", "stop"]);
    use()();
    expect(log).toEqual(["start", "stop", "start", "stop"]);
  });
});
