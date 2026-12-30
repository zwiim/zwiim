import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PreviewLoading } from "@/panels/preview/PreviewState";
import { useMonaco, type Monaco } from "./monaco";
import { setUp } from "./options";

/** What draws code, once Monaco has loaded. */
export function WithMonaco({ children }: { children(monaco: Monaco): ReactNode }) {
  const { monaco, failed, retry } = useMonaco();
  if (monaco) {
    setUp(monaco);
    return children(monaco);
  }
  if (!failed) return <PreviewLoading />;
  return (
    <div className="m-auto flex flex-col items-center gap-3 p-6 text-center" role="alert">
      <p className="text-muted-foreground text-ui">The code editor could not be loaded.</p>
      <Button size="sm" variant="outline" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}
