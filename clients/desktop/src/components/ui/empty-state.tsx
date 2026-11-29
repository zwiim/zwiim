import type { ReactNode } from "react";

/** What a panel shows when it has nothing to list: an icon, a title, a line of help and the way forward. */
export function EmptyState({
  icon,
  title,
  body,
  actions,
}: {
  icon?: ReactNode;
  title: string;
  body?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
      {icon && (
        <div aria-hidden="true" className="text-muted-foreground [&_svg:not([class*='size-'])]:size-6">
          {icon}
        </div>
      )}
      <h2 className="text-xl font-semibold">{title}</h2>
      {body && <p className="text-muted-foreground text-ui">{body}</p>}
      {actions && <div className="mt-2 flex items-center gap-2">{actions}</div>}
    </div>
  );
}
