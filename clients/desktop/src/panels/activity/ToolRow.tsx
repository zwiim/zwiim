import { memo, useContext, useEffect, useState } from "react";
import { Brain, FileText, X } from "lucide-react";
import { readFile, workspaceFile, type AgentImage, type ToolCallStatus } from "@zwiim/sdk";
import { opensInPreview } from "@zwiim/preview";
import { AgentImageChip } from "@/attachments/AgentImageChip";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { parseUnifiedDiff, type FileDiff } from "@/lib/diff";
import { FileLinksContext, type FileLinks } from "@/lib/file-links";
import { useController } from "@/lib/host-context";
import { clipToolText, wordsFor, type ToolSummary, type ToolWords } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { ActivityRow, Counts, KIND_ICONS, RowChip, rowIcon } from "./ActivityRow";
import { useKeptState } from "./kept";

const STATUS_LABEL: Record<string, string> = {
  pending: "pending",
  in_progress: "running",
  completed: "done",
  failed: "failed",
  interrupted: "interrupted",
};

/** A status read aloud, for a row that shows it only by its look. */
export const statusLabel = (status: string) => STATUS_LABEL[status] ?? status;

/** "failed" in red, as a failed row and a failed sub-agent say it. */
export function Failed() {
  return (
    <span className="text-destructive flex shrink-0 items-center gap-0.5 text-xs">
      <X className="size-3" aria-hidden /> failed
    </span>
  );
}

export function Output({ text, error }: { text: string; error?: boolean }) {
  return (
    <pre
      className={cn(
        "max-h-72 overflow-auto rounded-lg p-3 font-mono text-xs leading-5 whitespace-pre-wrap",
        error ? "text-destructive bg-destructive/5" : "bg-code",
      )}
    >
      {clipToolText(text)}
    </pre>
  );
}

/** A command and what it printed, as a terminal shows them. */
function CommandCard({ command, output, error }: { command: string; output: string | null; error?: boolean }) {
  return (
    <div className="border-border bg-code overflow-hidden rounded-lg border font-mono text-xs leading-5">
      <pre className="px-3 py-2 break-all whitespace-pre-wrap">
        <span className="text-muted-foreground select-none">$ </span>
        {command}
      </pre>
      {output && (
        <pre
          className={cn(
            "border-border max-h-72 overflow-auto border-t px-3 py-2 break-all whitespace-pre-wrap",
            error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {clipToolText(output)}
        </pre>
      )}
    </div>
  );
}

/** One file's change: its path, then its lines with their numbers when known. */
function DiffCard({ diff }: { diff: FileDiff }) {
  const numbered = diff.lines.some((l) => l.old !== undefined || l.new !== undefined);
  const gutter = "text-faint w-9 shrink-0 pr-2 text-right select-none";
  return (
    <div className="border-border overflow-hidden rounded-lg border font-mono text-xs" data-testid="diff">
      {diff.path && (
        <div className="bg-card border-border flex w-full items-center gap-2 border-b px-3 py-2" title={diff.path}>
          <FileText className="text-muted-foreground size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{diff.path}</span>
          <span className="ml-auto">
            <Counts diffs={[diff]} />
          </span>
        </div>
      )}
      <div className="bg-code max-h-72 overflow-auto py-1 leading-5">
        {diff.lines.map((l, i) =>
          l.kind === "hunk" ? (
            <div key={i} className="text-muted-foreground bg-muted my-1 truncate px-3 select-none">
              ⋯ {l.text}
            </div>
          ) : (
            <div
              key={i}
              className={cn("flex", l.kind === "add" && "bg-add", l.kind === "del" && "bg-del")}
              data-kind={l.kind}
            >
              {numbered && (
                <>
                  <span className={gutter}>{l.old ?? ""}</span>
                  <span className={gutter}>{l.new ?? ""}</span>
                </>
              )}
              <span
                className={cn(
                  "w-5 shrink-0 text-center select-none",
                  l.kind === "add" && "text-done",
                  l.kind === "del" && "text-destructive",
                )}
              >
                {l.kind === "add" ? "+" : l.kind === "del" ? "-" : ""}
              </span>
              <span className="min-w-0 flex-1 pr-3 break-all whitespace-pre-wrap">{l.text || " "}</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** Under a row's details: what they add up to, then how to open the whole. */
function Foot({ children }: { children: React.ReactNode }) {
  return <div className="text-muted-foreground flex items-center gap-2 text-xs">{children}</div>;
}

/** Opens a workspace file whole: in the preview, or with its changes marked. Null outside the workspace. */
function fileOpener(links: FileLinks | null, path: string | null | undefined, diff = false): (() => void) | null {
  const file = links && path ? workspaceFile(path, links.workspace) : null;
  if (!links || !file) return null;
  return () => (!diff && opensInPreview(file) ? links.open(file) : links.openDiff(file));
}

/** Search output's `file:line:text` lines, when that is what it printed. */
function matchLines(output: string): { file: string; line: string; text: string }[] | null {
  const lines = output.split("\n").filter((l) => l.trim());
  const matches = lines.map((l) => /^(.+?):(\d+)[:-](.*)$/.exec(l));
  if (lines.length === 0 || matches.some((m) => !m)) return null;
  return matches.map((m) => ({ file: m![1]!, line: m![2]!, text: m![3]! }));
}

const lineCount = (text: string) => text.replace(/\n$/, "").split("\n").length;
const FIRST_LINES = 8;

/** Each image read once per window, by its path. */
const imageUrls = new Map<string, Promise<{ url: string; bytes: number }>>();

/** A workspace image to show: its address once read, and its size. */
function useImage(path: string | null): { url: string; bytes: number } | null {
  const controller = useController();
  const links = useContext(FileLinksContext);
  const [image, setImage] = useState<{ url: string; bytes: number } | null>(null);
  const workspace = links?.workspace.workspace_id;
  useEffect(() => {
    if (!path || !workspace || typeof URL.createObjectURL !== "function") return;
    const key = `${workspace}:${path}`;
    let read = imageUrls.get(key);
    if (!read) {
      read = readFile(controller.client, workspace, path).then((bytes) => ({
        url: URL.createObjectURL(new Blob([bytes as BlobPart])),
        bytes: bytes.length,
      }));
      // A failed read is tried again next time.
      read.catch(() => imageUrls.delete(key));
      imageUrls.set(key, read);
    }
    let live = true;
    read.then((i) => live && setImage(i), () => {});
    return () => {
      live = false;
    };
  }, [controller, workspace, path]);
  return image;
}

const sizeText = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function Thumbnail({ path }: { path: string }) {
  const image = useImage(path);
  return (
    <span className="bg-muted border-border rounded-chip h-5 w-8 shrink-0 overflow-hidden border" data-testid="row-thumbnail">
      {image && <img src={image.url} alt="" className="size-full object-cover" />}
    </span>
  );
}

function ImagePreview({ path, name }: { path: string; name: string }) {
  const image = useImage(path);
  const links = useContext(FileLinksContext);
  const [size, setSize] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="border-border bg-muted rounded-control block h-48 w-80 max-w-full overflow-hidden border"
        aria-label={`Open ${name}`}
        disabled={!links}
        onClick={() => links?.open(path)}
      >
        {image && (
          <img
            src={image.url}
            alt=""
            className="size-full object-contain"
            onLoad={(e) => setSize(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
          />
        )}
      </button>
      {image && <Foot>{[size, sizeText(image.bytes)].filter(Boolean).join(" · ")}</Foot>}
    </>
  );
}

/** What a call opens to, by its kind (spec §6.3.5). */
function details({
  tool,
  words,
  output,
  failed,
  diffs,
  image,
  links,
}: {
  tool: ToolSummary;
  words: ToolWords;
  output: string | null;
  failed: boolean;
  diffs: FileDiff[] | null;
  image: AgentImage | null;
  links: FileLinks | null;
}): React.ReactNode {
  // A one-line input already reads in full on the row.
  const input = tool.input?.trim() && tool.input.trim() !== tool.target ? tool.input : null;
  const error = failed && output ? <Output text={output} error /> : null;
  if (image) return <ImagePreview path={image.path} name={image.name ?? words.target} />;
  if (diffs) {
    const open = diffs.length === 1 ? fileOpener(links, diffs[0]!.path, true) : null;
    return (
      <>
        {diffs.map((d, i) => (
          <DiffCard key={i} diff={d} />
        ))}
        {error}
        {open && (
          <Foot>
            <Button variant="ghost" size="xs" onClick={open}>
              Open in Diff
            </Button>
          </Foot>
        )}
      </>
    );
  }
  switch (words.kind) {
    case "run": {
      const command = tool.verb === "Run" ? tool.input || tool.target : null;
      if (command) return <CommandCard command={command} output={output} error={failed} />;
      break;
    }
    case "read": {
      if (!output || failed || words.verb !== "Read") break;
      const open = fileOpener(links, tool.path);
      const first = output.split("\n").slice(0, FIRST_LINES).join("\n");
      return (
        <>
          <Output text={first} />
          <Foot>
            {lineCount(output)} lines
            {open && (
              <Button variant="ghost" size="xs" onClick={open}>
                Open file
              </Button>
            )}
          </Foot>
        </>
      );
    }
    case "search": {
      const matches = output && !failed ? matchLines(output) : null;
      if (!matches) break;
      return (
        <>
          <div className="bg-code max-h-72 overflow-auto rounded-lg px-3 py-2 font-mono text-xs leading-5">
            {matches.map((m, i) => (
              <div key={i} className="truncate" title={`${m.file}:${m.line} ${m.text}`}>
                <span className="text-brand mr-2">
                  {m.file}:{m.line}
                </span>
                {m.text}
              </div>
            ))}
          </div>
          <Foot>{matches.length === 1 ? "1 match" : `${matches.length} matches`}</Foot>
        </>
      );
    }
    case "web": {
      if (tool.verb !== "Fetch" || !tool.target) break;
      return (
        <div className="border-border rounded-lg border px-3 py-2">
          <span className="text-muted-foreground block truncate font-mono text-xs">{tool.target}</span>
          {output && <p className="text-muted-foreground mt-1 line-clamp-4 whitespace-pre-wrap">{output}</p>}
        </div>
      );
    }
    case "connector": {
      if (!input && !output) return null;
      return (
        <div className="border-border grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2">
          <span className="text-muted-foreground">Connector</span>
          <span className="text-foreground font-medium">{tool.mcp?.server}</span>
          {input && (
            <>
              <span className="text-muted-foreground">Sent</span>
              <code className="text-muted-foreground font-mono break-all whitespace-pre-wrap">{clipToolText(input)}</code>
            </>
          )}
          {output && (
            <>
              <span className="text-muted-foreground">Got back</span>
              <p className={cn("max-h-72 overflow-auto whitespace-pre-wrap", failed ? "text-destructive" : "text-muted-foreground")}>
                {clipToolText(output)}
              </p>
            </>
          )}
        </div>
      );
    }
  }
  if (!input && !output) return null;
  return (
    <>
      {input && <Output text={input} />}
      {output && <Output text={output} error={failed} />}
    </>
  );
}

/** One tool call, as its row reads it. */
interface ToolCallProps {
  tool: ToolSummary;
  status: ToolCallStatus | null;
  output?: string | null;
  isError?: boolean;
  images?: AgentImage[];
  className?: string;
  /** Where its open state is kept, for a history row. */
  stateKey?: string;
}

/** The same call: its summary is rebuilt on every render, so it is compared by what it says. */
function sameToolCall(a: ToolCallProps, b: ToolCallProps): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof ToolCallProps)[]);
  for (const k of keys) if (k !== "tool" && !Object.is(a[k], b[k])) return false;
  const t = a.tool;
  const u = b.tool;
  return (
    t === u ||
    (t.verb === u.verb &&
      t.target === u.target &&
      t.input === u.input &&
      t.path === u.path &&
      t.group === u.group &&
      t.mcp?.server === u.mcp?.server &&
      (t.changes === u.changes || (!t.changes?.length && !u.changes?.length)))
  );
}

/**
 * One tool call: its kind's icon, what it did in plain words, the raw target
 * in a chip, an edit's counts or an image's thumbnail. It opens in place to
 * what the call did, by its kind: a file's first lines, a command's output, a
 * search's matches, an edit's hunk, an image, a page, a connector's exchange.
 */
export const ToolCallView = memo(function ToolCallView(props: ToolCallProps) {
  const [open, setOpen] = useKeptState(props.stateKey, false);
  const links = useContext(FileLinksContext);
  const images = props.images ?? [];
  const failed = props.status === "failed" || !!props.isError;
  const running = props.status === "in_progress" || props.status === "pending";
  // A live command's output lives in a terminal the agent does not share.
  const output = props.output?.trim() === "[Terminal]" ? null : (props.output ?? null);
  const diffs = (!failed && output ? parseUnifiedDiff(output) : null) ?? props.tool.changes ?? null;
  // An edit's files, from its diff when the title does not name them.
  const words = wordsFor(diffs ? { ...props.tool, changes: diffs } : props.tool, images.length);
  // The image the call returned, else the workspace image it read.
  const read = words.kind === "image" ? (props.tool.path ?? null) : null;
  const inWorkspace = links && read ? workspaceFile(read, links.workspace) : null;
  const image: AgentImage | null =
    diffs ? null : (images[0] ?? (inWorkspace ? { path: inWorkspace, name: words.target, mime_type: "" } : null));
  const rest = image === images[0] ? images.slice(1) : images;
  const Icon = rowIcon(props.tool.verb, words.kind);
  // A long target is cut to fit; the verb stays whole.
  const text = words.target ? (
    <>
      <span className="shrink-0 whitespace-pre">{`${words.verb} `}</span>
      <span className="min-w-0 truncate">{words.target}</span>
    </>
  ) : (
    words.verb
  );
  return (
    <div className={cn("text-ui relative", props.className)} data-testid="tool-call" data-status={props.status ?? ""}>
      <ActivityRow
        icon={<Icon className="size-3.5" />}
        words={text}
        running={running}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        details={details({ tool: props.tool, words, output, failed, diffs, image, links })}
      >
        {words.chip && <RowChip text={words.chip} />}
        {diffs && <Counts diffs={diffs} />}
        {image && <Thumbnail path={image.path} />}
        {failed && <Failed />}
        {props.status && !failed && <span className="sr-only">{statusLabel(props.status)}</span>}
      </ActivityRow>
      {rest.length > 0 && (
        <div className="mt-1 ml-6 flex flex-wrap gap-1.5">
          {rest.map((img, j) => (
            <AgentImageChip key={j} path={img.path} name={img.name} />
          ))}
        </div>
      )}
    </div>
  );
}, sameToolCall);

/** Thinking: a brain, "Thinking" and its first line in a chip; all of it once opened. */
export const Thought = memo(function Thought({
  text,
  className,
  stateKey,
}: {
  text: string;
  className?: string;
  stateKey?: string;
}) {
  const [open, setOpen] = useKeptState(stateKey, false);
  const body = text.trim();
  // Thinking often opens with a bold heading; the row shows its words.
  const preview = body
    .split("\n")[0]!
    .replace(/^#+\s*|\*\*|__/g, "")
    .trim();
  return (
    <div className={cn("text-ui relative", className)} data-testid="thought">
      <ActivityRow
        icon={<Brain className="size-3.5" />}
        words="Thinking"
        open={open}
        onToggle={() => setOpen((o) => !o)}
        details={
          body && (
            <div className="text-muted-foreground border-border border-l-2 pl-3 text-ui">
              <Markdown text={body} />
            </div>
          )
        }
      >
        {preview && !open && <RowChip text={preview} soft testId="thought-preview" />}
      </ActivityRow>
    </div>
  );
});

export { KIND_ICONS };
