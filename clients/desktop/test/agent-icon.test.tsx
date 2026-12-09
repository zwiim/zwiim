import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentDot, AgentIcon, agentBrand } from "@/components/AgentIcon";

afterEach(cleanup);

describe("agentBrand", () => {
  it("knows the built-in agents", () => {
    expect(agentBrand("codex", "Codex")).toMatchObject({ short: "Codex", tile: "#3941FF", dot: "#3941FF" });
    expect(agentBrand("claude_code", "Claude Code")).toMatchObject({ short: "Claude", tile: "#D97757" });
    expect(agentBrand("open_code", "opencode").ink).toBe("#111111");
    expect(agentBrand("gemini", "Gemini CLI").tile).toBe("#3186FF");
  });

  it("gives every built-in agent its own brand color", () => {
    const tiles = {
      open_claw: "#FF4D4D",
      cline: "#323B43",
      hermes: "#000000",
      code_buddy: "#6C4DFF",
      kimi_code: "#1783FF",
      pi: "#000000",
      grok: "#000000",
      cursor: "#000000",
      deepseek: "#4D6BFE",
      qoder: "#2ADB5C",
      antigravity: "#00B95C",
    };
    for (const [agent, tile] of Object.entries(tiles)) expect(agentBrand(agent, agent).tile).toBe(tile);
  });

  it("keeps the agent's own name where Zwiim has no shorter one", () => {
    expect(agentBrand("hermes", "Hermes Agent").short).toBe("Hermes Agent");
  });

  it("marks a black brand with its light ink, so the dot shows on dark surfaces", () => {
    expect(agentBrand("grok", "Grok").dot).toBe("#F2F3F5");
  });

  it("does not mistake inherited object keys for agents", () => {
    expect(agentBrand("constructor", "X").short).toBe("X");
  });

  it("falls back to the raised surface for unknown agents", () => {
    expect(agentBrand("aider", "Aider")).toEqual({
      short: "Aider",
      tile: "var(--secondary)",
      ink: "var(--foreground)",
      dot: "var(--muted-foreground)",
    });
  });
});

describe("AgentIcon", () => {
  it("shows the first letter for unknown agents", () => {
    render(<AgentIcon agent="mystery" name="Mystery" />);
    expect(screen.getByText("M")).toBeTruthy();
  });

  it("draws a glyph for known agents and hides from assistive tech", () => {
    const { container } = render(<AgentIcon agent="codex" name="Codex" size={18} />);
    expect(container.querySelector("svg path, svg circle")).toBeTruthy();
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("AgentDot", () => {
  it("renders a hidden dot in the agent color", () => {
    const { container } = render(<AgentDot agent="gemini" name="Gemini" />);
    const dot = container.firstElementChild as HTMLElement;
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(dot.style.background).toBe("rgb(49, 134, 255)");
  });
});
