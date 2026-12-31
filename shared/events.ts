/** Matches a message that this plugin wrote, as opposed to the user. */
export const EVENT = /^\s*<(thread-report|project-event|project-message|pull-request-event|project-brief)\b/;

const attributeOf = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";

export type Part =
  | { kind: "report"; thread: string; title: string; status: string }
  | { kind: "message"; from: string; text: string }
  | { kind: "pull"; summary: string }
  | { kind: "text"; text: string };

/** Splits a message this plugin sent to an agent into what the user should see of it. */
export function readEvents(text: string): Part[] {
  const parts: Part[] = [];
  const pattern = /<(thread-report|project-event|project-message|pull-request-event|project-brief)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const between = text.slice(end, match.index).trim();
    if (between) parts.push({ kind: "text", text: between });
    end = match.index + match[0].length;
    const [, tag, attributes, body] = match;
    if (tag === "thread-report") {
      parts.push({ kind: "report", thread: attributeOf(attributes, "thread"), title: attributeOf(attributes, "title"), status: attributeOf(attributes, "status") });
    } else if (tag === "project-message") parts.push({ kind: "message", from: attributeOf(attributes, "from"), text: body.trim() });
    else if (tag === "pull-request-event") parts.push({ kind: "pull", summary: attributeOf(attributes, "summary") });
  }
  const rest = text.slice(end).trim();
  if (rest) parts.push({ kind: "text", text: rest });
  return parts;
}
