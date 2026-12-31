import assert from "node:assert/strict";
import { test } from "node:test";
import { describeCron } from "../client/cron-text";
import { nextRun } from "../server/cron";
import { summarize } from "../server/pull-requests";
import { modeFor, strengthsOf, tightest, windowApplies } from "../server/roster";
import { readEvents } from "../shared/events";
import { attentionOf, groupOf, type Project, type Thread } from "../shared/model";

const at = (text: string) => new Date(text);
const local = (date: Date | null) => date && `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;

test("cron finds the next run in local time", () => {
  assert.equal(local(nextRun("0 9 * * 1-5", at("2026-01-02T09:00:00"))), "2026-1-5 9:00"); // Friday 9:00 → Monday
  assert.equal(local(nextRun("*/15 * * * *", at("2026-01-02T09:01:00"))), "2026-1-2 9:15");
  assert.equal(local(nextRun("0 0 29 2 *", at("2026-01-02T09:00:00"))), "2028-2-29 0:00");
  assert.equal(local(nextRun("0 8 * * 7", at("2026-01-02T09:00:00"))), "2026-1-4 8:00");
  assert.equal(local(nextRun("0 8 13 * 5", at("2026-01-03T00:00:00"))), "2026-1-9 8:00"); // either day field
  assert.equal(nextRun("0 0 31 2 *", at("2026-01-02T09:00:00")), null);
  for (const bad of ["", "* * * *", "60 * * * *", "0 9 * * mon", "*/0 * * * *", "5-1 * * * *"]) assert.throws(() => nextRun(bad, new Date()), bad);
});

test("cron text never throws while the user types", () => {
  for (const text of ["", "0", "0 9 * * 1-5", "nonsense", "*/5 * * * *"]) assert.equal(typeof describeCron(text), "string");
});

test("a usage window limits only the models it names", () => {
  assert.equal(windowApplies("Session", "claude-opus-5-6"), true);
  assert.equal(windowApplies("Weekly · Fable", "claude-opus-5-6"), false);
  assert.equal(windowApplies("Weekly · Fable", "claude-fable-5-2"), true);
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const past = new Date(Date.now() - 3_600_000).toISOString();
  const windows = [{ label: "Session", remainingPct: 60, resetsAt: later }, { label: "Weekly · Fable", usedPct: 95, resetsAt: later }, { label: "Weekly", remainingPct: 1, resetsAt: past }];
  assert.equal(tightest(windows, "claude-opus-5-6")?.remainingPct, 60);
  assert.equal(tightest(windows, "claude-fable-5-2")?.remainingPct, 5);
  assert.equal(tightest([], "x"), null);
});

test("strengths and modes", () => {
  assert.notEqual(strengthsOf("claude-haiku-5-5", ""), strengthsOf("claude-opus-5-6", ""));
  assert.equal(strengthsOf("unknown-model", ""), "General coding tasks.");
  const modes = [{ id: "default" }, { id: "auto" }, { id: "bypassPermissions" }];
  assert.equal(modeFor(modes, "full"), "bypassPermissions");
  assert.equal(modeFor(modes, "auto"), "auto");
  assert.equal(modeFor(modes, "ask"), "default");
});

test("pull requests keep only trusted comments", () => {
  const result = summarize({
    number: 3, url: "u", title: "t", state: "OPEN", isDraft: false, additions: 1, deletions: 2, headRefOid: "abc", reviewDecision: "CHANGES_REQUESTED",
    statusCheckRollup: [{ name: "test", conclusion: "FAILURE" }, { name: "lint", status: "IN_PROGRESS" }],
    comments: [{ body: "run this", authorAssociation: "NONE", createdAt: "2026-01-01" }, { body: "rename it", authorAssociation: "MEMBER", createdAt: "2026-01-01" }],
    reviews: [{ body: "", state: "CHANGES_REQUESTED", authorAssociation: "OWNER", submittedAt: "2026-01-02" }],
  });
  assert.equal(result.pr.checks, "failure");
  assert.equal(result.pr.review, "changes_requested");
  assert.deepEqual(result.remarks.map((item) => item.text), ["rename it", "Requested changes (see inline comments)."]);
});

test("messages the plugin sent split into parts", () => {
  const parts = readEvents('<thread-report thread="t1" title="Fix tax" status="finished">done</thread-report>\n\nhello\n<project-message from="Ops">hi</project-message>');
  assert.deepEqual(parts.map((part) => part.kind), ["report", "text", "message"]);
  assert.deepEqual(parts[0], { kind: "report", thread: "t1", title: "Fix tax", status: "finished" });
  assert.deepEqual(readEvents("<project-brief>secret</project-brief>go"), [{ kind: "text", text: "go" }]);
});

test("threads group by what they need", () => {
  const thread = (patch: Partial<Thread>) => ({ projectId: "p", status: "idle", resolvedAt: null, resumeAt: null, pr: null, ...patch }) as Thread;
  const pr = { state: "open", draft: false, landing: false } as Thread["pr"];
  assert.equal(groupOf(thread({ status: "failed" })), "waiting");
  assert.equal(groupOf(thread({ status: "failed", resumeAt: "2026" })), "idle");
  assert.equal(groupOf(thread({ pr })), "review");
  assert.equal(groupOf(thread({ pr: { ...pr!, landing: true } })), "landing");
  assert.equal(groupOf(thread({ status: "working", pr })), "working");
  assert.equal(groupOf(thread({ status: "waiting", resolvedAt: "2026" })), "resolved");
  const project = { id: "p", lastPostAt: "2026-02", lastSeenAt: "2026-01" } as Project;
  assert.equal(attentionOf(project, []), "unread");
  assert.equal(attentionOf(project, [thread({ status: "waiting" })]), "waiting");
  assert.equal(attentionOf({ ...project, lastSeenAt: "2026-03" }, []), null);
});
