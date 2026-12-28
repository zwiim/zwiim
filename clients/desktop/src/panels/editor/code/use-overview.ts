import { useMemo } from "react";
import { EXPLORER_DOCKS, useWindowWidth } from "@/lib/shell";
import { countLines, LARGE_TEXT_LINES } from "@/panels/files/use-file-load";

/** The overview has room beside the code (a window with every column docked), and the file is not one of the largest. */
export function useOverview(text: string): boolean {
  const room = useWindowWidth() >= EXPLORER_DOCKS.beside;
  const small = useMemo(() => countLines(text) <= LARGE_TEXT_LINES, [text]);
  return room && small;
}
