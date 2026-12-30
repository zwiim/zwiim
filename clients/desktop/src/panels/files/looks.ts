// How marks on a file's lines look, wherever the lines are drawn: the viewer, the Editor's code, a table's cells.

/** A changed line's bar beside its number, a red rule where lines were taken out, and the glow of one that just changed. */
export const CHANGE_BAR = "shadow-[inset_-3px_0_0_var(--done)]";
export const REMOVAL_RULE = "shadow-[inset_0_2px_0_var(--destructive)]";
export const LINE_FLASH = "motion-safe:animate-line-flash";

/** The words that changed in an added and in a removed line. */
export const WORD_ADDED = "bg-done/25";
export const WORD_REMOVED = "bg-destructive/25";

/** A match of find, and the one it is at. */
export const findMark = (current: boolean) => (current ? "rounded-xs bg-brand/40" : "rounded-xs bg-brand-halo");
