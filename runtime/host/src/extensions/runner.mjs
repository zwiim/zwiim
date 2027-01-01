// Runs one VS Code extension, unchanged, and formats with it. The Host starts this with Node inside its sandbox
// (`runner.rs`) and talks to it in JSON lines: a request on stdin, its answer on fd 1.
//
// The extension's `import "vscode"` gets the module made here: of VS Code's API, what the listed extensions use. A call it
// does not have fails with its name.

import { readFileSync, statSync, writeSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [dir, root] = process.argv.slice(-2);
const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

function answer(message) {
  let bytes = Buffer.from(`${JSON.stringify(message)}\n`);
  while (bytes.length) {
    try {
      bytes = bytes.subarray(writeSync(1, bytes));
    } catch (e) {
      if (e.code !== "EAGAIN") throw e;
    }
  }
}
// What the extension or the project's own code prints is no answer.
process.stdout.write = process.stderr.write.bind(process.stderr);

// -- the `vscode` module ------------------------------------------------------

class Disposable {
  constructor(dispose) {
    this.dispose = dispose ?? (() => {});
  }
}
const nothing = () => new Disposable();

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(a, b, c, d) {
    this.start = typeof a === "number" ? new Position(a, b) : a;
    this.end = typeof a === "number" ? new Position(c, d) : b;
  }
}
class TextEdit {
  constructor(range, newText) {
    this.range = range;
    this.newText = newText;
  }
  static replace(range, newText) {
    return new TextEdit(range, newText);
  }
}
class Uri {
  constructor(scheme, path) {
    this.scheme = scheme;
    this.path = path;
    this.fsPath = path;
  }
  static file(path) {
    return new Uri("file", path);
  }
  static parse(text) {
    return text.startsWith("file:") ? Uri.file(fileURLToPath(text)) : new Uri(text.slice(0, text.indexOf(":")), text);
  }
  static joinPath(uri, ...parts) {
    return new Uri(uri.scheme, join(uri.path, ...parts));
  }
  toString() {
    return this.scheme === "file" ? pathToFileURL(this.path).href : this.path;
  }
}
class CodeActionKind {
  constructor(value) {
    this.value = value;
  }
  append(part) {
    return new CodeActionKind(`${this.value}.${part}`);
  }
  static SourceFixAll = new CodeActionKind("source.fixAll");
}
/** The file as it is typed. Offsets count as JavaScript's strings do. */
class TextDocument {
  constructor(path, languageId, text) {
    this.uri = Uri.file(path);
    this.fileName = path;
    this.languageId = languageId;
    this.text = text;
    this.lines = [0];
    for (const end of text.matchAll(/\r\n|\r|\n/g)) this.lines.push(end.index + end[0].length);
  }
  getText(range) {
    return range ? this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end)) : this.text;
  }
  offsetAt({ line, character }) {
    return Math.min((this.lines[line] ?? this.text.length) + character, this.text.length);
  }
  positionAt(offset) {
    let [low, high] = [0, this.lines.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.lines[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return new Position(low, offset - this.lines[low]);
  }
}

const folder = { uri: Uri.file(root), name: root.slice(root.lastIndexOf(sep) + 1), index: 0 };
const settings = Object.assign({}, ...[manifest.contributes?.configuration ?? []].flat().map((c) => c.properties));

/** What the extension wrote to its log, and what it shows in the status bar. */
const log = [];
let status = { text: "" };
/** What it registered. */
const formatters = { file: null, lines: null };
const settingsWatchers = [];

const only = (name, has) =>
  new Proxy(has, {
    get(target, key) {
      if (key in target || typeof key === "symbol") return target[key];
      throw new Error(`Zwiim has no vscode.${name}.${key}`);
    },
  });

const vscode = {
  Disposable,
  Position,
  Range,
  TextEdit,
  Uri,
  CodeActionKind,
  CodeAction: class {},
  WorkspaceEdit: class {},
  ThemeColor: class {},
  StatusBarAlignment: { Left: 1, Right: 2 },
  LanguageStatusSeverity: { Information: 0, Warning: 1, Error: 2 },
  commands: only("commands", { registerCommand: nothing, executeCommand: async () => undefined }),
  window: only("window", {
    activeTextEditor: undefined,
    onDidChangeActiveTextEditor: nothing,
    createOutputChannel: () => ({ appendLine: (line) => void log.push(line), show() {}, dispose() {} }),
    createStatusBarItem: () => (status = { text: "", show() {}, hide() {}, dispose() {} }),
    showWarningMessage: async () => undefined,
    showOpenDialog: async () => undefined,
  }),
  workspace: only("workspace", {
    // Without it an extension leaves the project's own settings alone. What of the project runs then, the sandbox holds.
    isTrusted: true,
    workspaceFolders: [folder],
    getWorkspaceFolder: ({ fsPath }) => (fsPath === root || fsPath.startsWith(root + sep) ? folder : undefined),
    getConfiguration(section) {
      const values = {};
      for (const [name, { default: value }] of Object.entries(settings)) if (name.startsWith(`${section}.`)) values[name.slice(section.length + 1)] = structuredClone(value);
      return { ...values, get: (name, or) => values[name] ?? or };
    },
    // Nothing is watched: before each format they are told that settings may be others.
    createFileSystemWatcher(glob) {
      if (!glob.includes("package.json")) settingsWatchers.push((uri) => changed?.(uri));
      let changed;
      return { onDidChange: (f) => ((changed = f), nothing()), onDidCreate: nothing, onDidDelete: nothing, dispose() {} };
    },
    onDidChangeConfiguration: nothing,
  }),
  languages: only("languages", {
    match: () => 1,
    createLanguageStatusItem: () => ({ dispose() {} }),
    registerDocumentFormattingEditProvider: (_, provider) => ((formatters.file = provider), nothing()),
    registerDocumentRangeFormattingEditProvider: (_, provider) => ((formatters.lines = provider), nothing()),
    registerCodeActionsProvider: nothing,
  }),
};

const HELD = "zwiim.vscode";
globalThis[Symbol.for(HELD)] = vscode;
const MODULE = `data:text/javascript,${encodeURIComponent(`const v = globalThis[Symbol.for("${HELD}")];${Object.keys(vscode).map((name) => `export const ${name} = v.${name};`).join("")}`)}`;
// Only where a module is, never what is in it: with a hook for that, Node 22 gives a project's older packages half a `require`.
registerHooks({
  resolve(name, context, next) {
    if (name === "vscode") return { url: MODULE, format: "module", shortCircuit: true };
    const found = next(name, context);
    if (found.url.startsWith("file:")) remember(fileURLToPath(found.url));
    return found;
  },
});

// -- what became of a format --------------------------------------------------

/** The entries of its log: `["ERROR" - 6:55:14 AM] message`, with the lines after it. */
function entries() {
  const all = [];
  for (const line of log) {
    const head = /^\["(\w+)" - [^\]]*\] ([\s\S]*)$/.exec(line);
    if (head) all.push({ level: head[1], text: head[2], more: [] });
    else all.at(-1)?.more.push(line);
  }
  return all;
}

/** What of the project was loaded, and how it was then: Node keeps what it loaded, so a change needs a new process. */
const loaded = new Map();
function stands(path) {
  try {
    const { mtimeMs, size } = statSync(path);
    return `${mtimeMs} ${size}`;
  } catch {
    return "";
  }
}
function remember(path) {
  if (!path.startsWith(root + sep)) return;
  // An installed package changes as a whole, and can have hundreds of files.
  const pack = /^.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+(?=[\\/])/.exec(path)?.[0];
  const file = pack ? join(pack, "package.json") : path;
  if (!loaded.has(file)) loaded.set(file, stands(file));
}
const isStale = () => [...loaded].some(([path, was]) => stands(path) !== was);

/** The Prettier that was used: its version, and where it is when it is the project's. */
function used(said) {
  try {
    const { version, modulePath } = JSON.parse(said.find((e) => e.text === "PrettierInstance:").more[0]);
    return { version, path: modulePath ?? null };
  } catch {
    return { version: null, path: null };
  }
}

/** The project says it has a Prettier, in the `package.json` nearest to `path` or one above. */
function wantsItsOwn(path) {
  for (let at = dirname(path); at === root || at.startsWith(root + sep); at = dirname(at)) {
    try {
      const { dependencies, devDependencies } = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
      if (dependencies?.prettier || devDependencies?.prettier) return true;
    } catch {
      // None here, or not one that can be read.
    }
  }
  return false;
}

/** Why it failed, for a person, and on which line of the file when it says so. */
function reason(text, ofTheFile) {
  const here = text.replaceAll(root + sep, "");
  const missing = /^Cannot find (package|module) '([^']+)'/.exec(here);
  // One that had a place had the worktree's in front of it.
  if (missing) return { why: here === text || !text.includes(`'${root}${sep}`) ? `${missing[2]} isn’t installed in this worktree` : `${missing[2]} wasn’t found` };
  const [first, second] = here.split("\n");
  const whole = first.endsWith(":") && second ? `${first} ${second}` : first;
  const at = ofTheFile && /\s*\((\d+):\d+\)$/.exec(whole);
  return at ? { why: whole.slice(0, at.index), line: Number(at[1]) } : { why: whole };
}

async function format({ path, language, text, range }) {
  if (isStale()) return { outcome: "stale" };
  const document = new TextDocument(path, language, text);
  await Promise.all(settingsWatchers.map((changed) => changed(document.uri)));
  log.length = 0;
  status.text = "";
  // From or to the very first character it would take the whole file.
  const from = Math.max(1, range?.[0]);
  const to = Math.max(from + 1, range?.[1]);
  let edits;
  try {
    edits = range
      ? await formatters.lines.provideDocumentRangeFormattingEdits(document, new Range(document.positionAt(from), document.positionAt(to)), {}, {})
      : await formatters.file.provideDocumentFormattingEdits(document, {}, {});
  } catch (e) {
    return { outcome: "failed", ...reason(String(e?.message ?? e), false) };
  }
  const said = entries();
  const { version, path: own } = used(said);
  if (own) remember(join(own, "package.json"));
  const by = { version, own: own !== null, wanted: own === null && wantsItsOwn(path) };

  // No edits can mean nothing to change, a file it leaves alone, or a mistake. Its mark in the status bar tells which.
  const mark = /^\$\(([\w-]+)\)/.exec(status.text)?.[1];
  if (mark === "x") return { outcome: "ignored", by };
  if (mark !== "check") {
    const errors = said.filter((e) => e.level === "ERROR");
    const ofTheFile = errors[0]?.text === "Error formatting document.";
    return { outcome: "failed", by, ...reason(errors[1]?.text ?? errors[0]?.text ?? "It didn’t say why", ofTheFile) };
  }
  let result = text;
  for (const { range: at, newText } of [...edits].reverse()) result = result.slice(0, document.offsetAt(at.start)) + newText + result.slice(document.offsetAt(at.end));
  // VS Code keeps a file's own line endings, whatever a formatter gives.
  return { outcome: "formatted", by, text: result.replace(/\r\n|\n/g, text.includes("\r\n") ? "\r\n" : "\n") };
}

// -----------------------------------------------------------------------------

const extension = await import(pathToFileURL(join(dir, manifest.main)).href);
await extension.activate({ subscriptions: [], extensionPath: dir });
answer({ ready: true });
// By "\n" alone: to `readline` other characters end a line too, and a file can hold them.
let rest = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  const lines = (rest + chunk).split("\n");
  rest = lines.pop();
  for (const line of lines) answer(await format(JSON.parse(line)));
}
// The Host is gone. What the project left running would keep this here.
process.exit(0);
