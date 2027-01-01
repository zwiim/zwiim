// The snippets of the extensions that are on, among what is suggested while typing in the Editor.

import type { IDisposable, languages, Position } from "monaco-editor/editor/editor.api.js";
import { bundledLanguagesInfo } from "shiki/langs";
import type { SnippetPack } from "@zwiim/sdk";
import { languageFor } from "@/lib/highlight";
import type { Model, Monaco } from "./monaco";

/** VS Code's name for a language, where the highlighter has another. */
const CODE_IDS: Record<string, string> = { tsx: "typescriptreact", jsx: "javascriptreact", docker: "dockerfile", make: "makefile" };

/** The language of the file at `path`, by VS Code's id. */
export function codeIdOf(path: string): string {
  const lang = languageFor(path);
  if (!lang) return "plaintext";
  const id = bundledLanguagesInfo.find((l) => l.id === lang || l.aliases?.includes(lang))?.id ?? lang;
  return CODE_IDS[id] ?? id;
}

const SCHEME = "zwiim";
let models = 0;
/** A model for a text of the file at `path`, which snippets ask for its name. One file can have several: each has its own address. */
export function modelFor(monaco: Monaco, text: string, language: string, path: string): Model {
  return monaco.editor.createModel(text, language, monaco.Uri.from({ scheme: SCHEME, authority: String(++models), path: `/${path}` }));
}

let packs: readonly SnippetPack[] = [];
export function setPacks(next: readonly SnippetPack[]): void {
  packs = next;
}

/** Where what was typed of `prefix` before the caret begins, 0-based: at a word's start, or -1. Prefixes hold more than letters ("def.function"). */
function typedOf(prefix: string, before: string): number {
  const [want, have] = [prefix.toLowerCase(), before.toLowerCase()];
  for (let n = Math.min(want.length, have.length); n > 0; n--) {
    const from = have.length - n;
    if (have.slice(from) === want.slice(0, n) && !/\w\w/.test(have.slice(Math.max(0, from - 1), from + 1))) return from;
  }
  return -1;
}

export function snippetsAt(monaco: Monaco, model: Model, { lineNumber, column }: Position): languages.CompletionList {
  const id = codeIdOf(model.uri.path);
  const before = model.getLineContent(lineNumber).slice(0, column - 1);
  const word = model.getWordUntilPosition({ lineNumber, column }).startColumn;
  const suggestions = packs.flatMap(({ name, snippets }) =>
    snippets
      .filter((s) => !s.languages || s.languages.includes(id))
      .flatMap((s) =>
        s.prefixes.map((prefix): languages.CompletionItem => {
          const from = typedOf(prefix, before);
          return {
            label: { label: prefix, description: s.description },
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: name,
            insertText: s.body,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range: new monaco.Range(lineNumber, from < 0 ? word : from + 1, lineNumber, column),
          };
        }),
      ),
  );
  return { suggestions };
}

/** Offers them in every file. */
export function offerSnippets(monaco: Monaco): IDisposable {
  return monaco.languages.registerCompletionItemProvider("*", { provideCompletionItems: (model, position) => (packs.length ? snippetsAt(monaco, model, position) : null) });
}
