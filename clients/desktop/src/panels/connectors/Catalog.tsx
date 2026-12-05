import { useState } from "react";
import type { CatalogEntry, NewCatalogConnector } from "@zwiim/sdk";
import { openLink } from "@/lib/bridge";
import { packageLine } from "@/lib/connectors";
import { errorMessage, useOnline } from "@/lib/host-context";
import { asChoice, FolderRow, type FolderDraft } from "./Folders";
import { Field, hostOf, INPUT, LOCAL_NOTE, More, MONO_INPUT, SetupSheet, Steps, type SetupStep } from "./parts";
import { runtimeStep, useRuntimes } from "./RuntimeCard";

/** What each way of signing in says before the service is added. */
const AUTH_NOTE = {
  oauth: "You sign in with your browser once it's added, on the Host's computer. Agents never see the sign-in.",
  none: "It needs no key or sign-in.",
} as const;

/** One popular service's setup: what it runs on, its folders or its key, then Add; a sign-in follows adding where the service has one. */
export function CatalogService({
  entry,
  footnote,
  add,
  onBack,
  onClose,
}: {
  entry: CatalogEntry;
  footnote: React.ReactNode;
  add(request: NewCatalogConnector): Promise<void>;
  onBack(): void;
  onClose(): void;
}) {
  const online = useOnline();
  const [label, setLabel] = useState("Default");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const takesKey = entry.auth === "key";
  const local = entry.local ?? null;
  const runtime = local ? (local.package.type === "npm" ? "node" : "uv") : null;
  const { status, set } = useRuntimes(undefined, runtime !== null);
  const [folders, setFolders] = useState<FolderDraft[]>(() =>
    (local?.folders ?? []).map((f) => ({ name: f.name, path: "", write: f.write })),
  );
  const foldersReady = folders.every((f) => f.path.trim());
  const ready = online && !busy && label.trim() !== "" && (!takesKey || key.trim() !== "") && foldersReady;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await add({
        catalog_id: entry.catalog_id,
        label: label.trim(),
        ...(takesKey ? { secret: key.trim() } : {}),
        ...(local ? { folders: folders.map((f, i) => asChoice(f, local.folders[i]?.write ?? true)) } : {}),
      });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const steps: SetupStep[] = [];
  if (runtime) steps.push(runtimeStep(runtime, status, set));
  if (local && folders.length > 0) {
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
                canWrite={local.folders[i]?.write ?? true}
                onChange={(d) => setFolders(folders.map((x, j) => (j === i ? d : x)))}
              />
            ))}
          </div>
        </>
      ),
    });
  }
  if (entry.key) {
    steps.push({
      key: "key",
      title: "Paste its key",
      ready: key.trim() !== "",
      summary: "Saved",
      body: (
        <Field label="API key" hint="Saved on the Host. Agents never see it.">
          <input autoFocus type="password" aria-label="API key" className={MONO_INPUT} value={key} onChange={(e) => setKey(e.target.value)} />
          <KeyHint hint={entry.key.hint} url={entry.key.hint_url} />
        </Field>
      ),
    });
  }

  return (
    <SetupSheet
      name={entry.name}
      title={entry.name}
      description={entry.description}
      meta={local ? packageLine(local.package) : hostOf(entry.url)}
      notice={local ? LOCAL_NOTE : !entry.key ? AUTH_NOTE[entry.auth as keyof typeof AUTH_NOTE] : undefined}
      onBack={onBack}
      onClose={onClose}
      onSubmit={() => void submit()}
      ready={ready}
      busy={busy}
      action={`Add ${entry.name}`}
      footnote={footnote}
      error={error}
    >
      <Steps steps={steps} />
      <More open={entry.added} label={entry.added ? "Already added: give this one its own label" : "More options"}>
        <Field label="Label" hint="To tell two accounts apart." className="max-w-xs">
          <input aria-label="Label" className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
      </More>
    </SetupSheet>
  );
}

/** Where to get the key, as a link the system opens. */
function KeyHint({ hint, url }: { hint: string; url: string | null }) {
  if (!url) return <p className="text-muted-foreground text-xs">{hint}</p>;
  return (
    <button
      type="button"
      className="text-brand rounded-chip block text-left text-xs underline-offset-2 hover:underline"
      onClick={() => void openLink(url).catch(() => {})}
    >
      {hint}
    </button>
  );
}
