// JSON in the Editor: its mistakes, and its layout. `jsonc-parser` is what VS Code reads JSON with. No schema is asked for:
// nothing leaves this computer.

import { applyEdits, format, parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import type { IDisposable } from "monaco-editor/editor/editor.api.js";
import { BOM } from "@/constants";
import { languageFor } from "@/lib/highlight";
import type { Model, Monaco } from "./monaco";
import { tabOf } from "./text";

/** JSON by another name, read with comments. */
const RC = /^\.(?:babelrc|eslintrc)(?:\.json)?$/;
/** Files whose programs read them with comments and trailing commas. */
const LENIENT = /^(?:[tj]sconfig.*\.json|\.eslintrc\..+\.json|.+\.jsonc)$/;
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

export function isJson(path: string): boolean {
  const lang = languageFor(path);
  return lang === "json" || lang === "jsonc" || RC.test(nameOf(path));
}

const lenient = (path: string) => RC.test(nameOf(path)) || LENIENT.test(nameOf(path)) || /(?:^|\/)\.vscode\//.test(path);

const SAID: Record<string, string> = {
  InvalidSymbol: "Double quotes expected",
  InvalidNumberFormat: "Not a number",
  PropertyNameExpected: "Property name in double quotes expected",
  ValueExpected: "Value expected",
  ColonExpected: "Colon expected",
  CommaExpected: "Comma expected",
  CloseBraceExpected: "Closing brace expected",
  CloseBracketExpected: "Closing bracket expected",
  EndOfFileExpected: "End of file expected",
  InvalidCommentToken: "Comments are not allowed in JSON",
  UnexpectedEndOfComment: "Comment is not closed",
  UnexpectedEndOfString: "String is not closed",
  UnexpectedEndOfNumber: "Number is not finished",
  InvalidUnicode: "Not a Unicode character",
  InvalidEscapeCharacter: "Not an escape JSON has",
  InvalidCharacter: "This character has to be escaped",
};

export interface Problem {
  /** Offsets in the text. */
  from: number;
  to: number;
  message: string;
}

/** What is wrong with `text`, in order, one thing at a place. */
function problems(text: string, comments: boolean): Problem[] {
  if (!text.trim()) return [];
  const errors: ParseError[] = [];
  parse(text, errors, { disallowComments: !comments, allowTrailingComma: comments });
  const at = new Map<number, Problem>();
  for (const { error, offset, length } of errors) {
    if (at.has(offset)) continue;
    const name = printParseErrorCode(error);
    // It misses what should come after the comma; the comma is what is one too many.
    const trailing = (name === "PropertyNameExpected" || name === "ValueExpected") && /[}\]]/.test(text[offset] ?? "") && /,\s*$/.test(text.slice(0, offset));
    at.set(offset, { from: offset, to: offset + Math.max(length, 1), message: trailing ? "Trailing comma" : (SAID[name] ?? "Not JSON") });
  }
  return [...at.values()].sort((a, b) => a.from - b.from);
}

export const jsonProblems = (text: string, path: string): Problem[] => problems(text, lenient(path));

/** `text` set out in steps of `indent`; or why it cannot be, and on which line. */
export function formatJson(text: string, indent: string): { text: string } | { line: number; why: string } {
  const mark = text.startsWith(BOM) ? BOM : "";
  const body = text.slice(mark.length);
  // A comment or a trailing comma is no reason: the layout is clear with them.
  const [wrong] = problems(body, true);
  if (wrong) return { line: body.slice(0, wrong.from).split("\n").length, why: wrong.message };
  const edits = format(body, undefined, { insertFinalNewline: body.endsWith("\n"), insertSpaces: indent !== "\t", tabSize: tabOf(indent), eol: body.includes("\r\n") ? "\r\n" : "\n" });
  return { text: mark + applyEdits(body, edits) };
}

const OWNER = "json";
/** How long typing rests before it is read again. */
const REST_MS = 300;

/** Marks what is wrong in `model`, the text of the JSON file at `path`, as it is typed; until it is disposed of. */
export function markProblems(monaco: Monaco, model: Model, path: string): IDisposable {
  const mark = () => {
    const found = jsonProblems(model.getValue(), path);
    monaco.editor.setModelMarkers(
      model,
      OWNER,
      found.map(({ from, to, message }) => {
        const [a, b] = [model.getPositionAt(from), model.getPositionAt(to)];
        return { message, severity: monaco.MarkerSeverity.Error, startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
      }),
    );
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  mark();
  const typed = model.onDidChangeContent(() => {
    clearTimeout(timer);
    timer = setTimeout(mark, REST_MS);
  });
  return {
    dispose() {
      clearTimeout(timer);
      typed.dispose();
      if (!model.isDisposed()) monaco.editor.setModelMarkers(model, OWNER, []);
    },
  };
}
