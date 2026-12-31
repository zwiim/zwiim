// WebKit finds nothing, but at the start of the text, for a pattern with "^" in a group that may be left out:
// /(^a)?b/.exec("xb") is null there (Safari 26). Grammars find a comment after code with just that, so the "^" is
// written as "(?<=^)", which means the same and which WebKit reads right.

/** `pattern` (Oniguruma's) with each "^" in a group that may be left out written so that WebKit reads it. */
export function forWebKit(pattern: string): string {
  if (!pattern.includes("^", 1)) return pattern;
  const open: { starts: number[] }[] = [];
  const found: number[] = [];
  let inSet = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") i++;
    else if (c === "[") inSet++;
    else if (inSet) inSet -= c === "]" ? 1 : 0;
    else if (c === "(") open.push({ starts: [] });
    else if (c === "^") open.at(-1)?.starts.push(i);
    else if (c === ")") {
      const { starts } = open.pop() ?? { starts: [] };
      if (/^(?:[?*]|\{0?,)/.test(pattern.slice(i + 1, i + 4))) found.push(...starts);
      // Left out with the group around it, if that is.
      else open.at(-1)?.starts.push(...starts);
    }
  }
  let out = pattern;
  for (const i of found.sort((a, b) => b - a)) out = `${out.slice(0, i)}(?<=^)${out.slice(i + 1)}`;
  return out;
}
