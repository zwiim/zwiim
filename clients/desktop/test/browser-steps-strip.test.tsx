import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostClient, HostController, type BrowserStep } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { browserStepsFolded } from "@/lib/prefs";
import { BrowserStepsStrip, type Replay } from "@/panels/BrowserStepsStrip";
import { FakeTransport } from "./fakes";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

const steps = [
  { seq: 1, at: 0, action: "Opened example.com" },
  { seq: 2, at: 1000, action: "Clicked Sign in" },
] as BrowserStep[];

const replay: Replay = { view: null, playing: false, pick() {}, play() {}, pause() {}, live() {} };

function mount() {
  const controller = new HostController(new HostClient({ transport: new FakeTransport(), random: () => 0.5 }));
  render(
    <HostProvider value={controller}>
      <BrowserStepsStrip sessionId="s1" steps={steps} more={false} onOlder={() => {}} working={false} replay={replay} />
    </HostProvider>,
  );
}

describe("the agent steps strip", () => {
  it("folds to its one header row and opens again, remembering which", () => {
    mount();
    expect(screen.getByRole("listbox", { name: "Steps" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hide the steps" }));
    expect(screen.queryByRole("listbox", { name: "Steps" })).toBeNull();
    // Folded, it still says how many steps there are and still plays them.
    expect(screen.getByText("2 steps")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play the steps" })).toBeTruthy();
    expect(browserStepsFolded()).toBe(true);

    cleanup();
    mount();
    expect(screen.queryByRole("listbox", { name: "Steps" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the steps" }));
    expect(screen.getByRole("listbox", { name: "Steps" })).toBeTruthy();
    expect(browserStepsFolded()).toBe(false);
  });
});
