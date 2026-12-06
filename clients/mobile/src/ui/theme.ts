// The palette a screen draws with, from the phone's light or dark setting.

import { useColorScheme } from "react-native";
import { dark, light, type Palette } from "./tokens";

export function useTheme(): Palette {
  return useColorScheme() === "light" ? light : dark;
}
