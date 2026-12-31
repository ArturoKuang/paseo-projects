import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { EVENT, isUnseen, READY, splitEvents, withoutBrief } from "../shared/events";
import { type HistoryEntry, historyEntry, type Project } from "../shared/model";

/** What one agent held of a project's conversation, written when the conversation leaves that agent. */
const partFile = z.object({
  agentId: z.string(),
  /** The user started over after this part, so later sessions do not go on from it. */
  closed: z.boolean(),
  entries: z.array(historyEntry),
});
export type Part = z.infer<typeof partFile>;

/** The parts of a Paseo timeline entry that the history needs. */
export interface TimelineEntry {
  item: {
    type: string; text?: string; messageId?: string; images?: readonly unknown[]; kind?: string; data?: unknown;
    name?: string; status?: string; detail?: { type: string; text?: string };
  };
  timestamp: string;
  turnId?: string | null;
}

/** Tools that ask the user something. Their answer is in the finished call, not in a message. */
const QUESTIONS = new Set(["AskUserQuestion", "request_user_input", "question"]);
function answerIn({ type, name, status, detail }: TimelineEntry["item"]): string {
  if (type !== "tool_call" || status !== "completed" || !QUESTIONS.has(name ?? "") || detail?.type !== "plain_text") return "";
  return detail.text?.trim() ?? "";
}

/** The replies in a timeline, without what the agent said between tool calls. Paseo folds that away too. */
class Reply {
  private text = "";
  private earlier = "";
  private messageId: string | undefined;
  at = "";
  add(item: TimelineEntry["item"], at: string) {
    // A reply can arrive in pieces. Pieces of different messages are paragraphs of their own.
    const apart = this.text && item.messageId && this.messageId && item.messageId !== this.messageId;
    this.text += `${apart ? "\n\n" : ""}${item.text ?? ""}`;
    this.messageId = item.messageId;
    this.at = at;
  }
  interrupt() {
    if (this.text.trim()) this.earlier = this.text;
    this.text = "";
  }
  take(): string {
    const text = (this.text.trim() ? this.text : this.earlier).trim();
    this.text = "";
    this.earlier = "";
    return READY.test(text) ? "" : text;
  }
}

/** The last reply in a turn, or what came before its last tool call when it ended without one. */
export function replyIn(entries: readonly TimelineEntry[]): string {
  const reply = new Reply();
  for (const { item, timestamp } of entries) {
    if (item.type === "user_message" || item.type === "tool_call") reply.interrupt();
    else if (item.type === "assistant_message") reply.add(item, timestamp);
  }
  return reply.take();
}

/** Keeps what the user saw in a coordinator's timeline: messages, replies, threads and cards. */
export function entriesOf(timeline: readonly TimelineEntry[], key: string): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const reply = new Reply();
  const push = (kind: HistoryEntry["kind"], text: string, at: string) => void entries.push({ id: `${key}:${entries.length}`, at, kind, text });
  const flush = () => {
    const text = reply.take();
    if (text) push("reply", text, reply.at);
  };
  let turn: string | null = null;
  for (const { item, timestamp, turnId } of timeline) {
    // An agent can start a turn by itself, for example when background work of its own finishes.
    if (turnId && turnId !== turn) {
      if (turn) flush();
      turn = turnId;
    }
    const answer = answerIn(item);
    if (answer) {
      flush();
      push("user", answer, timestamp);
    } else if (item.type === "assistant_message") reply.add(item, timestamp);
    else if (item.type === "tool_call") reply.interrupt();
    else if (item.type === "user_message") {
      flush();
      const images = item.images?.length ?? 0;
      const { events, own } = splitEvents(withoutBrief(item.text ?? ""));
      if (events && !isUnseen(events)) push("user", events, timestamp);
      const text = [own, ...(images > 0 ? [`[${images === 1 ? "1 image" : `${images} images`} attached]`] : [])].filter(Boolean).join("\n\n");
      if (text) push("user", text, timestamp);
    } else if (item.type === "plugin") {
      const data = (item.data ?? {}) as { threadId?: unknown; cardId?: unknown };
      const id = item.kind === "project-thread" ? data.threadId : item.kind === "project-card" ? data.cardId : null;
      if (typeof id !== "string") continue;
      flush();
      push(item.kind === "project-thread" ? "thread" : "card", id, timestamp);
    }
  }
  flush();
  return entries;
}

export interface ContextUse {
  /** Tokens in the coordinator's context after its last turn, or 0 when its provider does not say. */
  used: number;
  max: number | null;
  /** What the session held after its first turn: instructions, tools and what it was given to go on from. */
  start: number;
  turns: number;
}

const LONG_TOKENS = 100_000;

/** `long` is when a fresh session does better. `full` is when it cannot wait for a quiet moment. */
export function lengthOf(context: ContextUse | null): "fine" | "long" | "full" {
  if (!context) return "fine";
  const { used, max, start, turns } = context;
  if (used === 0) return turns >= 80 ? "full" : turns >= 40 ? "long" : "fine";
  const window = max ?? 2 * LONG_TOKENS;
  const limit = Math.min(LONG_TOKENS, window / 2);
  // A session that starts out large would otherwise be replaced after every turn.
  if (used < limit || used - start < limit * 0.3) return "fine";
  return used >= Math.min(limit * 2, window * 0.75) ? "full" : "long";
}

export function nextContext(before: Project["coordinatorContext"], usage: { contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | null | undefined): NonNullable<Project["coordinatorContext"]> {
  const used = usage?.contextWindowUsedTokens || before?.used || 0;
  return {
    used,
    max: usage?.contextWindowMaxTokens ?? before?.max ?? null,
    // The provider may shorten a session by itself, which starts the count again.
    start: Math.min(before?.start || used, used),
    turns: (before?.turns ?? 0) + 1,
    at: new Date().toISOString(),
  };
}

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = Math.floor(max / 3);
  return `${text.slice(0, max - tail)}\n[… ${text.length - max} characters cut …]\n${text.slice(-tail)}`;
}

const pad = (value: number) => String(value).padStart(2, "0");
const timeOf = (at: string) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** One entry as an agent reads it. `textOf` gives its text, or the thread or card behind it in words. */
export function lineOf(entry: HistoryEntry, textOf: (entry: HistoryEntry) => string, max: number, eventMax = 1200): string {
  const event = entry.kind === "user" && EVENT.test(entry.text);
  const who = entry.kind === "reply" ? "Coordinator" : entry.kind === "user" ? (event ? "Update" : "User") : "Shown to the user";
  return `[${timeOf(entry.at)}] ${who}: ${clip(textOf(entry), event ? Math.min(max, eventMax) : max)}`;
}

/** The newest entries that fit, oldest first. */
export function tailOf(entries: readonly HistoryEntry[], maxEntries: number, maxChars: number, sizeOf: (entry: HistoryEntry) => number): HistoryEntry[] {
  let start = entries.length;
  let size = 0;
  while (start > 0 && entries.length - start < maxEntries) {
    size += sizeOf(entries[start - 1]);
    if (size > maxChars && start < entries.length) break;
    start -= 1;
  }
  return entries.slice(start);
}

/** Entries that hold the most words of a query, best and newest first. */
export function searchIn(entries: readonly HistoryEntry[], query: string, textOf: (entry: HistoryEntry) => string): { entry: HistoryEntry; at: number }[] {
  const phrase = query.trim().toLowerCase();
  const words = [...new Set(phrase.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1))];
  if (words.length === 0) return [];
  return entries
    .map((entry, index) => {
      const text = textOf(entry).toLowerCase();
      const found = words.filter((word) => text.includes(word));
      const whole = text.indexOf(phrase);
      return { entry, index, score: found.length + (whole >= 0 ? 1 : 0), at: whole >= 0 ? whole : text.indexOf(found[0] ?? phrase) };
    })
    // One shared word out of many is noise.
    .filter((hit) => hit.score > 0 && hit.score >= words.length / 2)
    .sort((a, b) => b.score - a.score || b.index - a.index);
}

/** The earlier parts of each project's conversation, one file per agent that held it. */
export function createHistory(dir: (projectId: string) => string) {
  const folder = (id: string) => path.join(dir(id), "history");
  const fileOf = (id: string, key: string) => path.join(folder(id), `${key}.json`);

  /** Names sort by when the conversation reached the agent. */
  const keyOf = (agent: { id: string; createdAt: string }) => `${new Date(agent.createdAt).toISOString().replace(/\D/g, "")}-${agent.id.replace(/[^\w-]/g, "_")}`;

  async function keys(id: string): Promise<string[]> {
    const names = await readdir(folder(id)).catch(() => [] as string[]);
    return names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
  }

  async function read(id: string, key: string): Promise<Part> {
    return partFile.parse(JSON.parse(await readFile(fileOf(id, key), "utf8")));
  }

  /** Saving the same agent's part again replaces it, so an interrupted move can be repeated. */
  async function save(id: string, key: string, part: Part) {
    await mkdir(folder(id), { recursive: true });
    const temporary = `${fileOf(id, key)}.tmp`;
    await writeFile(temporary, JSON.stringify(part), { mode: 0o600 });
    await rename(temporary, fileOf(id, key));
  }

  /** The entries a conversation goes on from, oldest first, back to where the user last started over. */
  async function open(id: string, options: { upTo?: string; except?: string } = {}): Promise<HistoryEntry[]> {
    const parts: Part[] = [];
    for (const key of (await keys(id)).reverse()) {
      if (options.upTo !== undefined && key > options.upTo) continue;
      const part = await read(id, key).catch(() => null);
      if (!part || part.agentId === options.except) continue;
      if (part.closed) break;
      parts.unshift(part);
    }
    return parts.flatMap((part) => part.entries);
  }

  async function all(id: string): Promise<HistoryEntry[]> {
    const parts = await Promise.all((await keys(id)).map((key) => read(id, key).catch(() => null)));
    return parts.flatMap((part) => part?.entries ?? []);
  }

  return { keyOf, keys, read, save, open, all };
}
export type History = ReturnType<typeof createHistory>;
