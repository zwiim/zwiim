// The palette a screen draws with: the Appearance choice (Dark, Light or the
// phone's setting) and the person's needs-you highlight.

import { useMemo } from "react";
import { useColorScheme } from "react-native";
import { paletteFor, resolveScheme } from "../appearance/color";
import { useAppearance } from "../app/hooks";
import type { Palette } from "./tokens";

/** The theme drawn now. */
export function useScheme(): "light" | "dark" {
  const { theme } = useAppearance();
  return resolveScheme(theme, useColorScheme());
}

export function useTheme(): Palette {
  const scheme = useScheme();
  const { highlight } = useAppearance();
  return useMemo(() => paletteFor(scheme, highlight), [scheme, highlight]);
}
