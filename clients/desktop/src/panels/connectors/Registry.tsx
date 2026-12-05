import { useEffect, useState } from "react";
import type { NewRegistryConnector, RegistryEntry } from "@zwiim/sdk";
import { packageLine } from "@/lib/connectors";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { Field, hostOf, INPUT, LOCAL_NOTE, More, MONO_INPUT, SetupSheet, Steps, type SetupStep } from "./parts";
import { asChoice, FolderRow, type FolderDraft } from "./Folders";
import { runtimeStep, useRuntimes } from "./RuntimeCard";

/** How long typing pauses before the Host is asked. */
const DEBOUNCE_MS = 350;

export const titleOf = (e: RegistryEntry) => e.title ?? e.name;
/** The entry's key, when its address asks for one. */
const takesKey = (e: RegistryEntry) => e.headers.some((h) => h.secret);

/**
 * The Host's search of the official MCP Registry, asked after a pause in
 * typing; nothing while `q` is empty or the Host can't search it.
 */
export function useRegistrySearch(q: string, enabled: boolean) {
  const controller = useController();
  const [entries, setEntries] = useState<RegistryEntry[]>([]);
  const [more, setMore] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEntries([]);
    setMore(null);
    setError(null);
    if (!q || !enabled) {
      setSearching(false);
      return;
    }
    setSearching(true);
    let live = true;
    const timer = setTimeout(() => {
      controller
        .searchConnectorRegistry(q)
        .then((r) => {
          if (!live) return;
          setEntries(r.entries);
          setMore(r.next_cursor);
          setSearching(false);
        })
        .catch((e) => {
          if (!live) return;
          setError(errorMessage(e));
          setSearching(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [controller, q, enabled]);

  async function loadMore() {
    if (!more) return;
    setSearching(true);
    try {
      const r = await controller.searchConnectorRegistry(q, more);
      setEntries((now) => [...now, ...r.entries]);
      setMore(r.next_cursor);
    } catch (e) {
      setError(errorMessage(e));
    }
    setSearching(false);
  }

  return { entries, more: more !== null, searching, error, loadMore };
}

/** One Registry server's setup: what it runs on and the keys it asks for, then Add. A sign-in follows adding where the service wants one. */
export function RegistryService({
  entry,
  footnote,
  add,
  onBack,
  onClose,
}: {
  entry: RegistryEntry;
  footnote: React.ReactNode;
  add(request: NewRegistryConnector): Promise<void>;
  onBack(): void;
  onClose(): void;
}) {
  const online = useOnline();
  const [label, setLabel] = useState("Default");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = entry.local ?? null;
  const needsKey = takesKey(entry);
  const runtime = local ? (local.package.type === "npm" ? "node" : "uv") : null;
  const { status, set } = useRuntimes(undefined, runtime !== null);
  // A local server's settings are kept as keys, each sent by its name.
  const [values, setValues] = useState<Record<string, string>>({});
  const filled = (name: string) => values[name]?.trim();
  const keysReady = (local?.env ?? []).every((v) => !v.required || filled(v.name));
  // The folders its required path arguments name, each to approve.
  const slots = local?.folders ?? [];
  const [folders, setFolders] = useState<FolderDraft[]>(() => slots.map((f) => ({ name: f.name, path: "", write: f.write })));
  const foldersReady = folders.every((f) => f.path.trim());
  const ready =
    online && !busy && label.trim() !== "" && (!needsKey || key.trim() !== "") && keysReady && foldersReady;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await add({
        registry: { name: entry.name, version: entry.version },
        label: label.trim(),
        ...(needsKey ? { secret: key.trim() } : {}),
        ...(local
          ? { secrets: Object.fromEntries(local.env.filter((v) => filled(v.name)).map((v) => [v.name, values[v.name]!])) }
          : {}),
        // The Host takes them by name, as it does for a popular service.
        ...(folders.length ? { folders: folders.map((f, i) => asChoice(f, slots[i]?.write ?? true)) } : {}),
      });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const steps: SetupStep[] = [];
  if (runtime) steps.push(runtimeStep(runtime, status, set));
  if (folders.length > 0) {
    steps.push({
      key: "folders",
      title: folders.length === 1 ? "Choose its folder" : "Choose its folders",
      ready: foldersReady,
      summary: folders.map((f) => f.path.trim()).join(", "),
      body: (
        <>
          <p className="text-muted-foreground text-xs">It sees only these folders, nothing else on this computer.</p>
          <div className="divide-border divide-y">
            {folders.map((f, i) => (
              <FolderRow
                key={f.name}
                name={f.name}
                draft={f}
                canWrite={slots[i]?.write ?? true}
                onChange={(d) => setFolders(folders.map((x, j) => (j === i ? d : x)))}
              />
            ))}
          </div>
        </>
      ),
    });
  }
  if (local && local.env.length > 0) {
    steps.push({
      key: "keys",
      title: "Add its keys",
      ready: keysReady,
      summary: local.env.filter((v) => filled(v.name)).map((v) => v.name).join(", ") || "None",
      body: (
        <>
          <p className="text-muted-foreground text-xs">Saved in the Host's keychain. Agents never see them.</p>
          {local.env.map((v) => (
            <Field key={v.name} label={v.name} hint={v.required ? undefined : "Optional"}>
              <input
                type={v.secret ? "password" : "text"}
                aria-label={v.name}
                className={MONO_INPUT}
                value={values[v.name] ?? ""}
                onChange={(e) => setValues({ ...values, [v.name]: e.target.value })}
              />
            </Field>
          ))}
          {local.note && <p className="text-muted-foreground text-xs">{local.note}</p>}
        </>
      ),
    });
  } else if (needsKey) {
    steps.push({
      key: "key",
      title: "Paste its key",
      ready: key.trim() !== "",
      summary: "Saved",
      body: (
        <Field label="API key" hint="Saved on the Host. Agents never see it.">
          <input autoFocus type="password" aria-label="API key" className={MONO_INPUT} value={key} onChange={(e) => setKey(e.target.value)} />
        </Field>
      ),
    });
  }

  return (
    <SetupSheet
      name={titleOf(entry)}
      title={titleOf(entry)}
      description={entry.description}
      meta={local ? packageLine(local.package) : `${entry.url ? hostOf(entry.url) : entry.name} ${entry.version}`}
      notice={
        <>
          From the MCP Registry, which anyone can publish to. Zwiim hasn't checked it.
          {local && ` ${LOCAL_NOTE}`}
          {!local && !needsKey && " It lists no key. If it asks you to sign in, Sign in shows once it's added."}
        </>
      }
      onBack={onBack}
      onClose={onClose}
      onSubmit={() => void submit()}
      ready={ready}
      busy={busy}
      action={`Add ${titleOf(entry)}`}
      footnote={footnote}
      error={error}
    >
      <Steps steps={steps} />
      <More>
        <Field label="Label" hint="To tell two accounts apart." className="max-w-xs">
          <input aria-label="Label" className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
      </More>
    </SetupSheet>
  );
}
