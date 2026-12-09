import { agentMentionParts } from "@zwiim/sdk";

/** A message's text with each agent it hands work to shown as `@Name` in brand blue (DESIGN.md "Color meaning"). */
export function MentionText({ text }: { text: string }) {
  return (
    <>
      {agentMentionParts(text).map((p, i) =>
        "mention" in p ? (
          <span key={i} className="text-brand font-medium" data-agent={p.mention.agent}>
            {p.mention.label}
          </span>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

/** A message's text with its agent links read as their `@Name`, for names and labels. */
export function mentionPlain(text: string): string {
  return agentMentionParts(text)
    .map((p) => ("mention" in p ? p.mention.label : p.text))
    .join("");
}
