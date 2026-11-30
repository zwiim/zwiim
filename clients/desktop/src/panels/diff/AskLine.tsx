// "Ask about this line": a question under the line, handed to the chat with
// `file:line` and the line attached.

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

const STARTERS = ["Explain this change.", "Undo this change.", "Add a test for this."];
const STARTER_LABELS = ["Explain", "Undo this", "Add a test"];

/** The box under the line; Enter adds it to the chat, Shift+Enter is a new line, Esc cancels. */
export function AskLine({
  where,
  onSend,
  onCancel,
}: {
  /** `name:line`, as the chip in the chat will read. */
  where: string;
  onSend(question: string): void;
  onCancel(): void;
}) {
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => area.current?.focus(), []);
  const send = () => text.trim() && onSend(text.trim());
  return (
    <div
      className="bg-popover border-border shadow-pop motion-safe:animate-popover-in my-1 mr-3 ml-27 rounded-popover border p-2 font-sans"
      role="group"
      aria-label={`Ask about ${where}`}
    >
      <p className="text-muted-foreground mx-1 mb-1.5 text-xs">
        About <code className="bg-code rounded-chip px-1 font-mono">{where}</code> · goes to the chat with this line attached
      </p>
      <textarea
        ref={area}
        className="placeholder:text-muted-foreground min-h-12 w-full resize-none bg-transparent px-1 text-ui outline-none"
        placeholder="Ask the agent about this line…"
        aria-label="Question"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Esc puts this box away, not what holds it.
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="flex items-center gap-1.5">
        {STARTERS.map((s, i) => (
          <button
            key={s}
            type="button"
            className="border-border text-muted-foreground hover:bg-muted hover:text-foreground h-6 rounded-full border px-2 text-xs transition-colors"
            onClick={() => {
              setText(s);
              area.current?.focus();
            }}
          >
            {STARTER_LABELS[i]}
          </button>
        ))}
        <span className="flex-1" />
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" variant="brand" disabled={!text.trim()} onClick={send}>
          Add to chat <Kbd keys="Enter" />
        </Button>
      </div>
    </div>
  );
}

/** Said under the line once its question is in the chat. */
export function AskedNote({ where }: { where: string }) {
  return (
    <p className="text-muted-foreground motion-safe:animate-fade-in my-1 ml-27 flex items-center gap-2 font-sans text-xs" role="status">
      <Check className="text-done size-3.5" />
      Added to the chat with <span className="font-mono">{where}</span>
    </p>
  );
}
