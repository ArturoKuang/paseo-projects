const TAGS = "thread-report|project-event|project-message|pull-request-event|project-brief";
/** Matches a message that this plugin wrote, as opposed to the user. */
export const EVENT = new RegExp(`^\\s*<(${TAGS})\\b`);

/** Text from others, such as a thread's report, that cannot pass for the end or start of an event. */
export const inert = (text: string) => text.replace(new RegExp(`<(?=/?(?:${TAGS})\\b)`, "g"), "‹");

/** What a coordinator answers when it was only given its instructions. The user never sees it. */
export const READY_TEXT = "[project-ready]";
export const READY = /^\s*\[project-ready\]\s*$/;

const attributeOf = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";

export type Part =
  | { kind: "report"; thread: string; title: string; status: string }
  | { kind: "message"; from: string; text: string }
  | { kind: "pull"; summary: string }
  | { kind: "note"; text: string }
  | { kind: "text"; text: string };

/**
 * What the user sees of a prompt that can follow an earlier reply. Paseo ends a turn at a visible
 * prompt, so hiding one of these would fold the reply before it into the next turn.
 */
const NOTES: Record<string, string> = {
  access: "Access allowed", moved: "Chat moved in", resume: "Continued after the usage limit", continued: "Continued with your recent messages",
  memory: "Project memory updated",
};

/** Splits a message this plugin sent to an agent into what the user should see of it. */
export function readEvents(text: string): Part[] {
  const parts: Part[] = [];
  const pattern = new RegExp(`<(${TAGS})\\b([^>]*)>([\\s\\S]*?)</\\1>`, "g");
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const between = text.slice(end, match.index).trim();
    if (between) parts.push({ kind: "text", text: between });
    end = match.index + match[0].length;
    const [, tag, attributes, body] = match;
    if (tag === "thread-report") {
      parts.push({ kind: "report", thread: attributeOf(attributes, "thread"), title: attributeOf(attributes, "title"), status: attributeOf(attributes, "status") });
    } else if (tag === "project-message") parts.push({ kind: "message", from: attributeOf(attributes, "from"), text: body.trim() });
    else if (tag === "project-event") {
      const note = NOTES[attributeOf(attributes, "type")];
      if (note) parts.push({ kind: "note", text: note });
    } else if (tag === "pull-request-event") parts.push({ kind: "pull", summary: attributeOf(attributes, "summary") });
  }
  const rest = text.slice(end).trim();
  if (rest) parts.push({ kind: "text", text: rest });
  return parts;
}

/** A message without the instructions that some agents get in front of their first one. */
export const withoutBrief = (text: string) => text.replace(/<project-brief>[\s\S]*?<\/project-brief>/g, "").trim();
/** Splits a message into the events in it and what the user wrote, which follows them. */
export function splitEvents(text: string): { events: string; own: string } {
  if (!EVENT.test(text)) return { events: "", own: text };
  const last = [...text.matchAll(new RegExp(`</(?:${TAGS})>`, "g"))].at(-1);
  const end = last ? last.index + last[0].length : text.length;
  return { events: text.slice(0, end).trim(), own: text.slice(end).trim() };
}
/** True for a message from this plugin that shows the user nothing. */
export const isUnseen = (text: string) => EVENT.test(text) && readEvents(text).length === 0;
