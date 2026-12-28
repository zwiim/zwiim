import { Fragment, useLayoutEffect, useRef } from "react";
import type { ReviewReason } from "@zwiim/sdk";
import { basename } from "@/lib/diff";
import { NO_TESTS, TESTS_TOO } from "./words";

/** An agent's words, with what it put between backticks as code. */
export function Said({ text }: { text: string }) {
  return text.split(/`([^`]+)`/).map((part, i) =>
    i % 2 ? (
      <code key={i} className="font-mono text-[0.95em]">
        {part}
      </code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

/** There is more to it than its one line. */
export const hasMore = (r: ReviewReason | null | undefined): r is ReviewReason => !!r && !!(r.why || r.instead_of || r.look_at);

/** Why a change was made, under its row: what the agent says, and apart from it what Zwiim knows itself. */
export function Reason({
  id,
  reason,
  agent,
  tests,
  onHeight,
}: {
  id: string;
  reason: ReviewReason;
  /** Its name. */
  agent: string;
  /** The files with tests that are to review too; null where that says nothing. */
  tests: readonly string[] | null;
  /** How tall it is, as that changes; 0 once it goes. */
  onHeight(height: number): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const say = useRef(onHeight);
  say.current = onHeight;
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => say.current(el.getBoundingClientRect().height);
    measure();
    const sized = new ResizeObserver(measure);
    sized.observe(el);
    return () => {
      sized.disconnect();
      say.current(0);
    };
  }, []);
  const parts = [
    ["Why", reason.why],
    ["Instead of", reason.instead_of],
    ["Look at", reason.look_at],
  ] as const;
  return (
    <div ref={box} id={id} className="@container/why text-foreground max-h-60 overflow-y-auto pr-4 pb-3 pl-9 text-xs whitespace-normal shadow-[inset_3px_0_var(--brand)]">
      <div className="grid gap-x-6 gap-y-3 @min-[620px]/why:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div>
          <h4 className="text-muted-foreground mb-1 font-semibold">{agent} says</h4>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {parts.map(
              ([name, text]) =>
                text && (
                  <Fragment key={name}>
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="max-w-[62ch]">
                      <Said text={text} />
                    </dd>
                  </Fragment>
                ),
            )}
          </dl>
        </div>
        {tests && (
          <div>
            <h4 className="text-muted-foreground mb-1 font-semibold">Zwiim checked</h4>
            <p>{tests.length ? `${TESTS_TOO} ${tests.slice(0, 3).map(basename).join(", ")}${tests.length > 3 ? ` and ${tests.length - 3} more` : ""}` : NO_TESTS}</p>
          </div>
        )}
      </div>
    </div>
  );
}
