import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import type { NewPackageConnector, PackageRef } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { asChoice, FolderRow, type FolderDraft } from "./Folders";
import { ErrorLine, Field, INPUT, LOCAL_NOTE, More, MONO_INPUT, SetupSheet, Steps, type SetupStep } from "./parts";
import { runtimeStep, useRuntimes } from "./RuntimeCard";

/** How long typing pauses before the Host looks the package up. */
const DEBOUNCE_MS = 350;

type Pair = { name: string; value: string };

/** What a package is called on the list: `@scope/server-memory` → `server-memory`. */
const shortName = (pkg: string) => pkg.split("/").pop() ?? pkg;

/** Rows of a name and a value: settings, or keys whose values are hidden. */
function Pairs({
  label,
  secret,
  rows,
  onChange,
}: {
  label: string;
  secret: boolean;
  rows: Pair[];
  onChange(rows: Pair[]): void;
}) {
  const set = (i: number, next: Partial<Pair>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...next } : r)));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <input
            aria-label={`${label} name ${i + 1}`}
            placeholder={secret ? "API_TOKEN" : "REGION"}
            className={MONO_INPUT}
            value={r.name}
            onChange={(e) => set(i, { name: e.target.value })}
          />
          <input
            type={secret ? "password" : "text"}
            aria-label={`${label} value ${i + 1}`}
            placeholder={secret ? "" : "eu-west-1"}
            className={MONO_INPUT}
            value={r.value}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${label.toLowerCase()} ${i + 1}`}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <X />
          </Button>
        </div>
      ))}
      <AddRow onClick={() => onChange([...rows, { name: "", value: "" }])}>Add {secret ? "a key" : "a setting"}</AddRow>
    </div>
  );
}

/** Adds a row to a list: quieter than the sheet's own buttons, lined up with the fields. */
function AddRow({ onClick, children }: { onClick(): void; children: React.ReactNode }) {
  return (
    <div>
      <Button type="button" size="xs" variant="ghost" className="-ml-2" onClick={onClick}>
        <Plus />
        {children}
      </Button>
    </div>
  );
}

/**
 * Add a server that runs on the Host's computer, from npm or PyPI, in steps:
 * the package and its exact version (the latest, looked up by the Host) with
 * the command to run when it has several, then Node or uv, the folders it may
 * use and its keys. Its name, label, arguments and settings are under More
 * options.
 */
export function LocalPackage({
  initial = "",
  footnote,
  add,
  onBack,
  onClose,
}: {
  /** What was typed in the search, as the package's name. */
  initial?: string;
  footnote: React.ReactNode;
  add(request: NewPackageConnector): Promise<void>;
  onBack(): void;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [type, setType] = useState<PackageRef["type"]>("npm");
  const [pkg, setPkg] = useState(initial);
  const [version, setVersion] = useState("");
  const [versionTyped, setVersionTyped] = useState(false);
  const [found, setFound] = useState<{ package: PackageRef; bins: string[]; description: string | null } | null>(null);
  const [looking, setLooking] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [bin, setBin] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState<Pair[]>([]);
  const [keys, setKeys] = useState<Pair[]>([]);
  const [folders, setFolders] = useState<FolderDraft[]>([]);
  const [name, setName] = useState<string | null>(null);
  const [label, setLabel] = useState("Default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runtime = type === "npm" ? "node" : "uv";
  const { status, set } = useRuntimes();

  const q = pkg.trim();
  const wanted = versionTyped ? version.trim() : "";
  useEffect(() => {
    setFound(null);
    setLookupError(null);
    if (!versionTyped) setVersion("");
    if (!q) {
      setLooking(false);
      return;
    }
    setLooking(true);
    let live = true;
    const timer = setTimeout(() => {
      controller
        .resolveConnectorPackage({ type, name: q, ...(wanted ? { version: wanted } : {}) })
        .then((r) => {
          if (!live) return;
          setFound(r);
          if (!wanted) setVersion(r.package.version);
          setBin(r.bins[0] ?? "");
          setLooking(false);
        })
        .catch((e) => {
          if (!live) return;
          setLookupError(errorMessage(e));
          setLooking(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [controller, type, q, wanted, versionTyped]);

  const shownName = name ?? shortName(q);
  const named = <T extends Pair>(rows: T[]) => rows.filter((r) => r.name.trim());
  const foldersReady =
    folders.every((f) => f.name.trim() && f.path.trim()) && new Set(folders.map((f) => f.name.trim())).size === folders.length;
  const keysReady = named(keys).every((k) => k.value);
  const ready =
    online && !busy && found !== null && shownName.trim() !== "" && label.trim() !== "" && foldersReady && keysReady &&
    named(env).length === env.length;

  async function submit() {
    if (!found) return;
    setBusy(true);
    setError(null);
    try {
      const lines = args.split("\n").map((a) => a.trim()).filter(Boolean);
      const secrets = Object.fromEntries(named(keys).map((k) => [k.name.trim(), k.value]));
      await add({
        package: found.package,
        name: shownName.trim(),
        label: label.trim(),
        ...(found.bins.length > 1 && bin ? { bin } : {}),
        ...(lines.length ? { args: lines } : {}),
        ...(env.length ? { env: env.map((e) => ({ name: e.name.trim(), value: e.value })) } : {}),
        ...(folders.length ? { folders: folders.map((f) => asChoice({ ...f, name: f.name.trim() })) } : {}),
        ...(Object.keys(secrets).length ? { secrets } : {}),
      });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const from = type === "npm" ? "npm" : "PyPI";
  const steps: SetupStep[] = [
    {
      key: "package",
      title: "Find the package",
      ready: found !== null,
      summary: found && <span className="font-mono">{`${found.package.name} ${found.package.version} from ${from}`}</span>,
      body: (
        <>
          <SegmentedControl<PackageRef["type"]>
            label="Package from"
            value={type}
            onChange={setType}
            options={[
              { value: "npm", label: "npm" },
              { value: "pypi", label: "PyPI" },
            ]}
          />
          <div className="flex gap-3">
            <Field label="Package name" className="flex-[2]">
              <input
                autoFocus
                aria-label="Package name"
                placeholder={type === "npm" ? "@modelcontextprotocol/server-memory" : "mcp-server-fetch"}
                className={MONO_INPUT}
                value={pkg}
                onChange={(e) => setPkg(e.target.value)}
              />
            </Field>
            <Field label="Version" hint={looking ? "Looking it up…" : "Exactly this one is installed."}>
              <input
                aria-label="Version"
                className={MONO_INPUT}
                value={version}
                onChange={(e) => {
                  setVersion(e.target.value);
                  setVersionTyped(e.target.value.trim() !== "");
                }}
              />
            </Field>
          </div>
          {lookupError ? (
            <ErrorLine>{lookupError}</ErrorLine>
          ) : (
            found?.description && <p className="text-muted-foreground text-xs">{found.description}</p>
          )}
          {found && found.bins.length > 1 && (
            <Field label="Command" hint="This package offers several. Pick the one to run.">
              <select aria-label="Command" className={MONO_INPUT} value={bin} onChange={(e) => setBin(e.target.value)}>
                {found.bins.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      ),
    },
    runtimeStep(runtime, status, set),
    {
      key: "folders",
      title: "Choose its folders",
      ready: foldersReady,
      summary: folders.length ? folders.map((f) => f.name.trim()).join(", ") : "None",
      body: (
        <>
          <p className="text-muted-foreground text-xs">
            It sees only these folders, nothing else on this computer. Name each one, then choose where it is. Skip this when
            it needs none.
          </p>
          {folders.length > 0 && (
            <div className="divide-border divide-y">
              {folders.map((f, i) => (
                <FolderRow
                  key={i}
                  name={
                    <input
                      aria-label={`Folder name ${i + 1}`}
                      placeholder="notes"
                      className={`${MONO_INPUT} max-w-48`}
                      value={f.name}
                      onChange={(e) => setFolders(folders.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    />
                  }
                  draft={f}
                  canWrite
                  onChange={(d) => setFolders(folders.map((x, j) => (j === i ? d : x)))}
                  onRemove={() => setFolders(folders.filter((_, j) => j !== i))}
                />
              ))}
            </div>
          )}
          <AddRow onClick={() => setFolders([...folders, { name: "", path: "", write: false }])}>Add a folder</AddRow>
        </>
      ),
    },
    {
      key: "keys",
      title: "Add its keys",
      ready: keysReady,
      summary: named(keys).length ? named(keys).map((k) => k.name.trim()).join(", ") : "None",
      body: (
        <>
          <p className="text-muted-foreground text-xs">
            Saved in the Host's keychain and given to it as environment variables. Agents never see them.
          </p>
          <Pairs label="Keys" secret rows={keys} onChange={setKeys} />
        </>
      ),
    },
  ];

  return (
    <SetupSheet
      name={shownName || "P"}
      title={shownName.trim() || "A package"}
      description="A server from npm or PyPI"
      notice={LOCAL_NOTE}
      onBack={onBack}
      onClose={onClose}
      onSubmit={() => void submit()}
      ready={ready}
      busy={busy}
      action={`Add ${shownName.trim() || "connector"}`}
      footnote={footnote}
      error={error}
    >
      <Steps steps={steps} />
      <More>
        <div className="flex gap-3">
          <Field label="Name">
            <input aria-label="Name" className={INPUT} value={shownName} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Label" hint="To tell two accounts apart.">
            <input aria-label="Label" className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
        </div>
        <Field label="Arguments" hint="One per line. {folder:notes} stands for the folder named notes.">
          <Textarea aria-label="Arguments" rows={3} className="font-mono" value={args} onChange={(e) => setArgs(e.target.value)} />
        </Field>
        <Field label="Settings" hint="Plain environment settings, such as a region. Use keys for anything secret.">
          <Pairs label="Settings" secret={false} rows={env} onChange={setEnv} />
        </Field>
      </More>
    </SetupSheet>
  );
}
