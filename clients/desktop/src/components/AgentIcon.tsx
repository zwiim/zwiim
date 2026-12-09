import type { ReactNode } from "react";

export interface AgentBrand {
  short: string;
  tile: string;
  ink: string;
  dot: string;
}

// Each agent's tile is its vendor's brand color, one solid color from its logo
// (no gradients, DESIGN.md). The ink is whichever of white or near-black reads
// better on it. A black brand's dot is its light ink, so it shows on dark surfaces.
const LIGHT = "#FFFFFF";
const DARK = "#111111";
/** The light ink black brands use on dark backgrounds. */
const PAPER = "#F2F3F5";
const BLACK = { tile: "#000000", ink: LIGHT, dot: PAPER };
const color = (tile: string, ink: string) => ({ tile, ink, dot: tile });

const BRANDS: Record<string, Omit<AgentBrand, "short"> & { short?: string }> = {
  claude_code: { short: "Claude", ...color("#D97757", LIGHT) },
  codex: { short: "Codex", ...color("#3941FF", LIGHT) },
  open_code: { short: "OpenCode", tile: PAPER, ink: DARK, dot: PAPER },
  gemini: { short: "Gemini", ...color("#3186FF", LIGHT) },
  open_claw: color("#FF4D4D", DARK),
  cline: { tile: "#323B43", ink: LIGHT, dot: PAPER },
  hermes: BLACK,
  code_buddy: color("#6C4DFF", LIGHT),
  kimi_code: color("#1783FF", DARK),
  pi: BLACK,
  grok: BLACK,
  cursor: BLACK,
  deepseek: color("#4D6BFE", LIGHT),
  qoder: color("#2ADB5C", DARK),
  antigravity: color("#00B95C", DARK),
};

export function agentBrand(agent: string, name: string): AgentBrand {
  const brand = Object.hasOwn(BRANDS, agent) ? BRANDS[agent] : undefined;
  if (brand) return { ...brand, short: brand.short ?? name };
  return {
    short: name,
    tile: "var(--secondary)",
    ink: "var(--foreground)",
    dot: "var(--muted-foreground)",
  };
}

const GLYPHS: Record<string, { strokeWidth?: number; fill?: boolean; body: ReactNode }> = {
  claude_code: {
    strokeWidth: 2.4,
    body: <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />,
  },
  codex: {
    body: (
      <>
        <circle cx="12" cy="12" r="7.5" />
        <path d="M8.5 10.5 11 12.5l-2.5 2M13 15h3" />
      </>
    ),
  },
  open_code: { body: <path d="M9 6H6v12h3M15 6h3v12h-3" /> },
  gemini: {
    fill: true,
    body: <path d="M12 2.5c.8 5 4.5 8.7 9.5 9.5-5 .8-8.7 4.5-9.5 9.5-.8-5-4.5-8.7-9.5-9.5 5-.8 8.7-4.5 9.5-9.5z" />,
  },
};

/** The agent's brand tile: its glyph, or the first letter of its name when it has none. */
export function AgentIcon({ agent, name, size = 26 }: { agent: string; name: string; size?: 16 | 18 | 26 }) {
  const brand = agentBrand(agent, name);
  const glyph = Object.hasOwn(GLYPHS, agent) ? GLYPHS[agent] : undefined;
  const px = size === 26 ? 16 : size === 18 ? 12 : 10;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center font-semibold"
      style={{
        width: size,
        height: size,
        borderRadius: size === 26 ? 7 : size === 18 ? 5 : 4,
        background: brand.tile,
        color: brand.ink,
        boxShadow: "inset 0 0 0 1px rgba(255,255,255,.08)",
        fontSize: size === 26 ? 13 : size === 18 ? 10 : 9,
      }}
    >
      {glyph ? (
        <svg
          width={px}
          height={px}
          viewBox="0 0 24 24"
          fill={glyph.fill ? "currentColor" : "none"}
          stroke={glyph.fill ? "none" : "currentColor"}
          strokeWidth={glyph.strokeWidth ?? 2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {glyph.body}
        </svg>
      ) : (
        name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

/** A small dot in the agent's color, for places too tight for the tile. */
export function AgentDot({ agent, name }: { agent: string; name: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-[7px] shrink-0 rounded-full"
      style={{ background: agentBrand(agent, name).dot, boxShadow: "0 0 0 1px rgba(255,255,255,.28)" }}
    />
  );
}
