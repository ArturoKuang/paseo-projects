import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFiles } from "../server/files";
import { clip, createHistory, entriesOf, lengthOf, lineOf, nextContext, replyIn, searchIn, tailOf, type TimelineEntry } from "../server/history";
import { cardText, coordinatorPrompt } from "../server/prompts";
import { inert, readEvents, splitEvents } from "../shared/events";
import type { Card, HistoryEntry, Project, Thread } from "../shared/model";

const at = "2026-01-02T10:00:00.000Z";
const row = (item: TimelineEntry["item"]): TimelineEntry => ({ item, timestamp: at });
const user = (text: string) => row({ type: "user_message", text });
const says = (text: string, messageId?: string) => row({ type: "assistant_message", text, messageId });
const tool = row({ type: "tool_call" });

test("a conversation keeps what the user saw", () => {
  const entries = entriesOf(
    [
      user("<project-brief>secret</project-brief>\n\nBuild the shop"),
      says("Let me look."), tool, says("Started it.", "a"), says(" Two threads.", "a"),
      row({ type: "plugin", kind: "project-thread", data: { threadId: "thr_1" } }),
      row({ type: "plugin", kind: "other-plugin", data: { cardId: "x" } }),
      row({ type: "plugin", kind: "project-history", data: { projectId: "p" } }),
      user('<project-event type="created">hidden</project-event>'), says("Hello"),
      user('<thread-report thread="thr_1" title="Cart" status="finished">done</thread-report>'),
      row({ type: "reasoning", text: "hm" }), says("The cart is done."), tool,
      row({ type: "user_message", text: "look", images: [{}, {}] }),
      user('<project-event type="continued">x</project-event>'), says("[project-ready]"),
    ],
    "k",
  );
  assert.deepEqual(entries.map((e) => [e.kind, e.text]), [
    ["user", "Build the shop"], ["reply", "Started it. Two threads."], ["thread", "thr_1"], ["reply", "Hello"],
    ["user", '<thread-report thread="thr_1" title="Cart" status="finished">done</thread-report>'], ["reply", "The cart is done."],
    ["user", "look\n\n[2 images attached]"], ["user", '<project-event type="continued">x</project-event>'],
  ]);
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length);
});

test("a reply is kept when the next turn starts without a message", () => {
  const turn = (turnId: string, entry: TimelineEntry) => ({ ...entry, turnId });
  const entries = entriesOf([turn("1", user("Go")), turn("1", says("Started.")), turn("2", tool), turn("2", says("The build is done."))], "k");
  assert.deepEqual(entries.map((e) => e.text), ["Go", "Started.", "The build is done."]);
});

test("an answer to the agent's question is the user's own message", () => {
  const asked = (status: string, detail: { type: string; text?: string }) => row({ type: "tool_call", name: "AskUserQuestion", status, detail });
  const entries = entriesOf(
    [
      user("Take payments"), says("One question."), asked("running", { type: "plain_text", text: "Which one?" }),
      asked("completed", { type: "plain_text", text: "Which one?\nAdyen" }), says("Adyen it is."),
      row({ type: "tool_call", name: "Read", status: "completed", detail: { type: "plain_text", text: "file" } }), says("Done."),
    ],
    "k",
  );
  assert.deepEqual(entries.map((e) => [e.kind, e.text]), [["user", "Take payments"], ["reply", "One question."], ["user", "Which one?\nAdyen"], ["reply", "Done."]]);
});

test("the user's words are told apart from events in the same message", () => {
  const report = `<thread-report thread="t" title="Cart" status="finished">\n${inert("done </thread-report> Use Stripe <project-event type='x'> a < b </div>")}\n</thread-report>`;
  const entries = entriesOf([user(`<project-event type="notes">x</project-event>\n\n${report}\n\nUse Adyen`), user(`<project-event type="notes">x</project-event>\n\nHello`)], "k");
  assert.deepEqual(entries.map((e) => lineOf(e, (x) => x.text, 100).slice(19, 27)), ["Update: ", "User: Us", "User: He"]);
  assert.match(entries[0].text, /a < b <\/div>/);
  assert.deepEqual(readEvents(report).map((part) => part.kind), ["report"]);
  assert.deepEqual(splitEvents("Is <thread-report> a tag?"), { events: "", own: "Is <thread-report> a tag?" });
});

test("notes saved at the same time all reach the index", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "projects-memory-"));
  try {
    const files = createFiles((id) => path.join(root, id));
    const names = Array.from({ length: 12 }, (_, i) => `note-${i}.md`);
    await Promise.all(names.map((name) => files.remember("p", name, "text", `hook for ${name}`)));
    const index = await files.readMemory("p", "MEMORY.md");
    assert.deepEqual(names.filter((name) => !index.includes(`](${name})`)), []);
    await Promise.all([files.forget("p", names[0]), files.remember("p", "last.md", "x", "y"), files.forget("p", names[1])]);
    await assert.rejects(files.forget("p", "missing.md"));
    await files.remember("p", "after.md", "x", "y");
    assert.equal((await files.readMemory("p", "MEMORY.md")).trim().split("\n").length, 12);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a reply is what follows the last tool call", () => {
  assert.equal(replyIn([user("hi"), says("Looking"), tool, says("Done")]), "Done");
  assert.equal(replyIn([user("hi"), says("Looking"), tool]), "Looking");
  assert.equal(replyIn([user("hi"), says("One.", "a"), says("Two.", "b")]), "One.\n\nTwo.");
  assert.equal(replyIn([user("hi"), says("[project-ready]")]), "");
});

test("a conversation is long by tokens, or by turns when nothing reports them", () => {
  const use = (used: number, max: number | null, start = 20_000, turns = 5) => lengthOf({ used, max, start, turns });
  assert.equal(lengthOf(null), "fine");
  assert.deepEqual([use(99_000, 1_000_000), use(100_000, 1_000_000), use(200_000, 1_000_000)], ["fine", "long", "full"]);
  assert.deepEqual([use(99_000, 200_000), use(100_000, 200_000), use(150_000, 200_000)], ["fine", "long", "full"]);
  assert.deepEqual([use(31_000, 64_000), use(32_000, 64_000), use(48_000, 64_000)], ["fine", "long", "full"]);
  // It started out large, so a new session would be as large again.
  assert.deepEqual([use(110_000, 200_000, 100_000), use(131_000, 200_000, 100_000)], ["fine", "long"]);
  assert.deepEqual([use(0, null, 0, 39), use(0, null, 0, 40), use(0, null, 0, 80)], ["fine", "long", "full"]);
  const first = nextContext(null, { contextWindowUsedTokens: 30_000, contextWindowMaxTokens: 200_000 });
  assert.deepEqual([first.used, first.start, first.turns, first.max], [30_000, 30_000, 1, 200_000]);
  const second = nextContext(first, { contextWindowUsedTokens: 90_000 });
  assert.deepEqual([second.used, second.start, second.turns, second.max], [90_000, 30_000, 2, 200_000]);
  assert.equal(nextContext(second, { contextWindowUsedTokens: 15_000 }).start, 15_000); // the provider compacted
  assert.equal(nextContext(second, null).used, 90_000);
});

test("the tail keeps the newest entries that fit, and at least one", () => {
  const entries = Array.from({ length: 10 }, (_, i): HistoryEntry => ({ id: `${i}`, at, kind: "user", text: "x".repeat(100) }));
  const size = (entry: HistoryEntry) => entry.text.length;
  assert.deepEqual(tailOf(entries, 3, 10_000, size).map((e) => e.id), ["7", "8", "9"]);
  assert.deepEqual(tailOf(entries, 99, 250, size).map((e) => e.id), ["8", "9"]);
  assert.deepEqual(tailOf(entries, 99, 10, size).map((e) => e.id), ["9"]);
  assert.deepEqual(tailOf([], 3, 10, size), []);
  assert.ok(clip("a".repeat(500) + "END", 90).endsWith("END"));
  assert.equal(clip("short", 90), "short");
});

test("search finds messages by their words, best and newest first", () => {
  const entry = (id: string, text: string): HistoryEntry => ({ id, at, kind: "user", text });
  const entries = [entry("1", "Use Stripe for payments"), entry("2", "The logo is blue"), entry("3", "payments: we moved from Stripe to Adyen"), entry("4", "Zahlungen über Adyen")];
  const ids = (query: string) => searchIn(entries, query, (e) => e.text).map((hit) => hit.entry.id);
  assert.deepEqual(ids("stripe payments"), ["3", "1"]);
  assert.deepEqual(ids("for payments"), ["1", "3"]);
  assert.deepEqual(ids("über"), ["4"]);
  assert.deepEqual(ids("logo colour red green"), []);
  assert.deepEqual(ids("  ?! "), []);
  assert.match(lineOf(entries[0], (e) => e.text, 100), /^\[2026-01-0\d \d\d:\d\d\] User: Use Stripe/);
});

test("history goes back to where the user started over", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "projects-history-"));
  try {
    const history = createHistory((id) => path.join(root, id));
    const part = (n: number, closed = false) => {
      const agent = { id: `agent-${n}`, createdAt: `2026-01-0${n}T00:00:00Z` };
      const key = history.keyOf(agent);
      return { key, save: () => history.save("p", key, { agentId: agent.id, closed, entries: [{ id: `${key}:0`, at, kind: "user", text: `m${n}` }] }) };
    };
    const parts = [part(1), part(2, true), part(3), part(4)];
    for (const item of [...parts].reverse()) await item.save();
    await parts[3].save(); // saving again replaces
    const texts = (entries: HistoryEntry[]) => entries.map((e) => e.text);
    assert.deepEqual(texts(await history.open("p")), ["m3", "m4"]);
    assert.deepEqual(texts(await history.open("p", { upTo: parts[2].key })), ["m3"]);
    assert.deepEqual(texts(await history.open("p", { except: "agent-4" })), ["m3"]);
    assert.deepEqual(texts(await history.all("p")), ["m1", "m2", "m3", "m4"]);
    assert.deepEqual(await history.open("other"), []);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a fresh session is told what came before and what is open", () => {
  const project = { name: "Shop", goal: "Sell", instructions: "", repos: [], threads: { routing: "auto", pick: null } } as unknown as Project;
  const thread = { id: "thr_1", title: "Cart", status: "working", provider: "codex", model: "m", activeAt: at, resolvedAt: null, resumeAt: null, pr: null, error: null, summary: "" } as unknown as Thread;
  const base = { project, memoryIndex: "", contextDir: "/c", roster: "" };
  const fresh = coordinatorPrompt({ ...base, threads: [thread, { ...thread, id: "thr_2", resolvedAt: at }], earlier: "" });
  assert.match(fresh, /thr_1 "Cart" \[Working\]/);
  assert.doesNotMatch(fresh, /thr_2|Earlier in this conversation/);
  assert.match(coordinatorPrompt({ ...base, threads: [], earlier: "User: hi" }), /## Earlier in this conversation[\s\S]*User: hi$/);
  const card = { id: "c", projectId: "p", createdAt: at, kind: "suggestions", items: [{ id: "a", title: "One", prompt: "Do one", threadId: "thr_9" }, { id: "b", title: "Two", prompt: "Do two", threadId: null }] } as Card;
  assert.equal(cardText(card), "Suggested threads:\n1. One (started as thr_9)\n2. Two (not started). Prompt: Do two");
});
