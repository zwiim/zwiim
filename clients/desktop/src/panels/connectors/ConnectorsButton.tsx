import { useEffect, useState } from "react";
import { Plug } from "lucide-react";
import { isHostOutdated } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { allowedHere, rootOf, usable } from "@/lib/connectors";
import { useController, useHost, useOnline } from "@/lib/host-context";
import { ConnectorsDialog } from "./ConnectorsDialog";
import { load, type Loaded } from "./parts";

/**
 * The composer's plug: how many connectors agents here can use, and the
 * dialog. Hidden for a Host from before connectors.
 */
export function ConnectorsButton({ workspaceId }: { workspaceId: string | null }) {
  const controller = useController();
  const online = useOnline();
  const root = useHost((s) => rootOf(s.workspaces, workspaceId));
  const [data, setData] = useState<Loaded | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // Counted again once the dialog closes: it may have changed them.
    if (!online || open) return;
    let live = true;
    load(controller).then(
      (d) => live && setData(d),
      (e) => live && isHostOutdated(e) && setOutdated(true),
    );
    return () => {
      live = false;
    };
  }, [controller, online, open]);

  if (outdated) return null;
  const here =
    data?.connectors.filter((c) => usable(c) && allowedHere(data.grants[c.connector_id] ?? [], root)).length ?? 0;
  return (
    <>
      {/* An icon with the count on its corner; the name and the tooltip say the count too. */}
      <Tooltip content={here ? `Connectors, ${here} on here` : "Connectors"}>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={here ? `Connectors, ${here} on` : "Connectors"}
          onClick={() => setOpen(true)}
        >
          <span className="relative grid place-items-center" data-testid="connectors-icon">
            <Plug aria-hidden />
            {here > 0 && (
              <span
                className="bg-brand text-brand-foreground ring-card absolute -top-1.5 -right-2 grid h-3.5 min-w-3.5 place-items-center rounded-full px-0.5 text-2xs leading-none font-medium tabular-nums ring-2"
                aria-hidden
                data-testid="connectors-badge"
              >
                {here}
              </span>
            )}
          </span>
        </Button>
      </Tooltip>
      {open && <ConnectorsDialog workspaceId={workspaceId} onClose={() => setOpen(false)} />}
    </>
  );
}
