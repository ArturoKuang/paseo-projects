import { z } from "zod";

/** Keys on agent metadata that tie a Paseo agent to a project. */
export const ROLE_KEY = "projects.role";

export const agentPick = z.object({
  provider: z.string(),
  model: z.string(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
});
export type AgentPick = z.infer<typeof agentPick>;

export const repo = z.object({ path: z.string(), name: z.string() });
export type Repo = z.infer<typeof repo>;

export const PERMISSIONS = ["auto", "full", "ask"] as const;
export const NOTIFY = ["default", "every_turn", "off"] as const;

export const project = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string().default("Folder"),
  color: z.string().default("blue"),
  goal: z.string().default(""),
  instructions: z.string().default(""),
  coordinator: agentPick,
  /** `auto` lets the coordinator pick an agent for each thread; `fixed` always uses `pick`. */
  threads: z.object({
    routing: z.enum(["auto", "fixed"]).default("auto"),
    pick: agentPick.nullable().default(null),
  }),
  /** Roster IDs the coordinator may not route to. */
  excludedAgents: z.array(z.string()).default([]),
  /** The user's own routing guidance, by roster ID. Replaces the built-in guidance. */
  agentNotes: z.record(z.string(), z.string()).default({}),
  repos: z.array(repo).default([]),
  /** Folders threads may work in without asking, besides the repositories. */
  folders: z.array(z.string()).default([]),
  permission: z.enum(PERMISSIONS).default("auto"),
  continueAfterLimit: z.boolean().default(true),
  allowAccess: z.boolean().default(false),
  allowMessages: z.boolean().default(true),
  /** Projects that may exchange messages with this one without asking. */
  trustedPeers: z.array(z.string()).default([]),
  notify: z.enum(NOTIFY).default("default"),
  paused: z.boolean().default(false),
  archivedAt: z.string().nullable().default(null),
  createdAt: z.string(),
  coordinatorAgentId: z.string().nullable().default(null),
  coordinatorBusy: z.boolean().default(false),
  coordinatorTokens: z.number().default(0),
  lastPostAt: z.string().nullable().default(null),
  lastSeenAt: z.string().nullable().default(null),
  coordinatorResumeAt: z.string().nullable().default(null),
  /** How much of its context the conversation's current agent has used, after its last turn. */
  coordinatorContext: z
    .object({ used: z.number(), max: z.number().nullable(), start: z.number(), turns: z.number(), at: z.string() })
    .nullable()
    .default(null),
  /** Parts of the conversation still to be checked for decisions that memory lacks. */
  notesDue: z.array(z.string()).default([]),
});
export type Project = z.infer<typeof project>;

export const pullRequest = z.object({
  number: z.number(),
  url: z.string(),
  title: z.string(),
  state: z.enum(["open", "merged", "closed"]),
  draft: z.boolean(),
  review: z.enum(["approved", "changes_requested", "pending"]).nullable(),
  checks: z.enum(["none", "pending", "success", "failure"]),
  landing: z.boolean(),
  additions: z.number(),
  deletions: z.number(),
});
export type PullRequest = z.infer<typeof pullRequest>;

export const thread = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  task: z.string(),
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  provider: z.string(),
  model: z.string(),
  /** Why this agent was picked, in the coordinator's words. */
  reason: z.string().default(""),
  repoPath: z.string().nullable().default(null),
  cwd: z.string().nullable().default(null),
  worktree: z.boolean().default(false),
  /** A chat the user moved in. The project never deletes it or its workspace. */
  adopted: z.boolean().default(false),
  /** The workspace belongs to the user, so deleting the thread leaves it open. */
  keepWorkspace: z.boolean().default(false),
  status: z.enum(["starting", "working", "waiting", "failed", "idle"]),
  error: z.string().nullable().default(null),
  /** Start of the last thing the thread said, for its row. */
  summary: z.string().default(""),
  /** Full text of the last reply, which the coordinator can read. */
  lastReply: z.string().default(""),
  /** True while the running turn was asked for by the project, so its result is reported back. */
  reportDue: z.boolean().default(false),
  createdAt: z.string(),
  activeAt: z.string(),
  turnEndedAt: z.string().nullable().default(null),
  resolvedAt: z.string().nullable().default(null),
  pr: pullRequest.nullable().default(null),
  watchPr: z.boolean().default(true),
  prHandled: z.string().default(""),
  prSeenAt: z.string().nullable().default(null),
  tokens: z.number().default(0),
  resumeAt: z.string().nullable().default(null),
  scheduleId: z.string().nullable().default(null),
});
export type Thread = z.infer<typeof thread>;

export const schedule = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  cron: z.string(),
  prompt: z.string(),
  enabled: z.boolean().default(true),
  createdAt: z.string(),
  lastRunAt: z.string().nullable().default(null),
  nextRunAt: z.string().nullable().default(null),
});
export type Schedule = z.infer<typeof schedule>;

export const suggestion = z.object({
  id: z.string(),
  title: z.string(),
  prompt: z.string(),
  agent: z.string().optional(),
  reason: z.string().optional(),
  repo: z.string().optional(),
  threadId: z.string().nullable().default(null),
});

const cardBase = { id: z.string(), projectId: z.string(), createdAt: z.string() };
/** Interactive cards the coordinator posts in the conversation. */
export const card = z.discriminatedUnion("kind", [
  z.object({ ...cardBase, kind: z.literal("suggestions"), items: z.array(suggestion) }),
  z.object({
    ...cardBase,
    kind: z.literal("setup"),
    summary: z.string().default(""),
    items: z.array(
      z.discriminatedUnion("kind", [
        z.object({ id: z.string(), kind: z.literal("repo"), path: z.string(), why: z.string() }),
        z.object({
          id: z.string(),
          kind: z.literal("schedule"),
          name: z.string(),
          cron: z.string(),
          prompt: z.string(),
        }),
        z.object({ id: z.string(), kind: z.literal("instruction"), text: z.string() }),
      ]),
    ),
    applied: z.array(z.string()).nullable().default(null),
  }),
  z.object({
    ...cardBase,
    kind: z.literal("approval"),
    ask: z.enum(["folder", "message", "access"]),
    title: z.string(),
    detail: z.string(),
    /** What runs once the user allows it. */
    action: z.string(),
    answer: z.enum(["once", "always", "deny"]).nullable().default(null),
  }),
]);
export type Card = z.infer<typeof card>;

/** Something the user saw in an earlier part of a project's conversation. */
export const historyEntry = z.object({
  id: z.string(),
  at: z.string(),
  /** `user` is also what this plugin sent, such as a thread's report. */
  kind: z.enum(["user", "reply", "thread", "card"]),
  /** The message, or the ID of the thread or card. */
  text: z.string(),
});
export type HistoryEntry = z.infer<typeof historyEntry>;

/** The first row of a conversation that goes on from an earlier part. Older entries load on demand. */
export const historyRow = z.object({
  projectId: z.string(),
  /** The last part that belongs above this row. */
  upTo: z.string(),
  entries: z.array(historyEntry),
  more: z.boolean(),
});
export type HistoryRow = z.infer<typeof historyRow>;

export const contextFile = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number(),
  modifiedAt: z.string(),
  source: z.enum(["you", "thread"]),
  folder: z.boolean(),
});
export type ContextFile = z.infer<typeof contextFile>;

export const snapshot = z.object({
  projects: z.array(project),
  threads: z.array(thread),
  schedules: z.array(schedule),
  cards: z.array(card),
});
export type Snapshot = z.infer<typeof snapshot>;

export const rosterEntry = z.object({
  id: z.string(),
  label: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  model: z.string(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  thinking: z.array(z.object({ id: z.string(), label: z.string() })),
  profile: z.boolean(),
  /** The user's guidance if set, else the built-in guidance. */
  notes: z.string(),
  defaultNotes: z.string(),
  excluded: z.boolean(),
  /** The tightest usage window that applies, or null when the provider reports none. */
  remainingPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
});
export type RosterEntry = z.infer<typeof rosterEntry>;

export type ThreadGroup = "review" | "waiting" | "working" | "landing" | "idle" | "resolved";
export const GROUPS: readonly { id: ThreadGroup; label: string }[] = [
  { id: "review", label: "Ready for review" },
  { id: "waiting", label: "Waiting on you" },
  { id: "working", label: "Working" },
  { id: "landing", label: "Landing" },
  { id: "idle", label: "Idle" },
  { id: "resolved", label: "Resolved" },
];

export function groupOf(item: Thread): ThreadGroup {
  if (item.resolvedAt) return "resolved";
  if (item.status === "waiting" || (item.status === "failed" && !item.resumeAt)) return "waiting";
  if (item.status === "working" || item.status === "starting") return "working";
  if (item.pr?.state === "open") {
    if (item.pr.landing) return "landing";
    if (!item.pr.draft) return "review";
  }
  return "idle";
}

/** The user has something to answer, or an unread post from the coordinator. */
export function attentionOf(item: Project, threads: readonly Thread[]): "waiting" | "unread" | null {
  if (threads.some((t) => t.projectId === item.id && groupOf(t) === "waiting")) return "waiting";
  if (item.lastPostAt && (!item.lastSeenAt || item.lastPostAt > item.lastSeenAt)) return "unread";
  return null;
}
