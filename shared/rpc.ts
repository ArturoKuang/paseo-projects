import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { agentPick, contextFile, historyEntry, project, repo, rosterEntry, snapshot } from "./model";

const ok = z.object({ ok: z.literal(true) });
const pid = { projectId: z.string() };

export const watch = defineSubscription({ name: "projects.watch", input: z.object({}), event: snapshot });

export const createProject = defineRpc({
  name: "projects.create",
  input: z.object({
    name: z.string().trim().min(1),
    goal: z.string().default(""),
    repos: z.array(repo).default([]),
    /** Files and folders on the host to copy into the project's context. */
    paths: z.array(z.string()).default([]),
  }),
  output: z.object({ projectId: z.string(), problems: z.array(z.string()) }),
});

export const updateProject = defineRpc({
  name: "projects.update",
  input: z.object({
    ...pid,
    patch: project
      .pick({
        name: true, icon: true, color: true, goal: true, instructions: true, coordinator: true,
        threads: true, excludedAgents: true, agentNotes: true, repos: true, folders: true,
        permission: true, continueAfterLimit: true, allowAccess: true, allowMessages: true, notify: true,
      })
      // Drop the defaults: an absent field must stay absent, not reset to its default.
      .extend({
        icon: z.string(), color: z.string(), goal: z.string(), instructions: z.string().max(16_000),
        excludedAgents: z.array(z.string()), agentNotes: z.record(z.string(), z.string()),
        repos: z.array(repo), folders: z.array(z.string()), permission: z.enum(["auto", "full", "ask"]),
        continueAfterLimit: z.boolean(), allowAccess: z.boolean(), allowMessages: z.boolean(),
        notify: z.enum(["default", "every_turn", "off"]),
      })
      .partial(),
  }),
  output: ok,
});

export const openProject = defineRpc({
  name: "projects.open",
  input: z.object(pid),
  output: z.object({ agentId: z.string() }),
});

export const projectAction = defineRpc({
  name: "projects.action",
  input: z.object({
    ...pid,
    action: z.enum(["pause", "resume", "archive", "unarchive", "delete", "restart", "new_conversation"]),
  }),
  output: ok,
});

/**
 * What the user looks at in one app: a project's conversation, or a thread on a screen of its own.
 * `left` says that they stopped looking.
 */
export const markSeen = defineRpc({
  name: "projects.seen",
  input: z.object({ ...pid, threadId: z.string().optional(), viewer: z.string(), left: z.boolean().optional() }),
  output: ok,
});

/** Keeps what the user has typed on the host. An empty text says that the box was emptied, often by sending. */
export const saveDraft = defineRpc({
  name: "projects.draft.save",
  input: z.object({ ...pid, agentId: z.string(), text: z.string() }),
  output: ok,
});
/** Hands over what was typed for an agent that the conversation has since moved on from. */
export const takeDraft = defineRpc({
  name: "projects.draft.take",
  input: z.object({ ...pid, agentId: z.string() }),
  output: z.object({ text: z.string() }),
});

/** Earlier messages of a conversation, before the entry `before`. */
export const readHistory = defineRpc({
  name: "projects.history",
  input: z.object({ ...pid, upTo: z.string(), before: z.string() }),
  output: z.object({ entries: z.array(historyEntry), more: z.boolean() }),
});

export const sendToProject = defineRpc({
  name: "projects.send",
  input: z.object({ ...pid, text: z.string().min(1) }),
  output: ok,
});

export const threadAction = defineRpc({
  name: "projects.thread.action",
  input: z.object({
    threadId: z.string(),
    action: z.enum(["stop", "resolve", "reopen", "delete", "watch_pr", "unwatch_pr", "retry"]),
  }),
  output: ok,
});

export const renameThread = defineRpc({
  name: "projects.thread.rename",
  input: z.object({ threadId: z.string(), title: z.string().trim().min(1) }),
  output: ok,
});

/** Hands a thread's work to another agent, in the same folder and branch. */
export const rerouteThread = defineRpc({
  name: "projects.thread.reroute",
  input: z.object({ threadId: z.string(), agent: z.string() }),
  output: z.object({ threadId: z.string() }),
});

export const adoptAgent = defineRpc({
  name: "projects.thread.adopt",
  input: z.object({ ...pid, agentId: z.string() }),
  output: z.object({ threadId: z.string() }),
});

export const startSuggestions = defineRpc({
  name: "projects.suggestions.start",
  input: z.object({ cardId: z.string(), itemIds: z.array(z.string()) }),
  output: ok,
});
export const applySetup = defineRpc({
  name: "projects.setup.apply",
  input: z.object({ cardId: z.string(), itemIds: z.array(z.string()) }),
  output: ok,
});
export const answerApproval = defineRpc({
  name: "projects.approval.answer",
  input: z.object({ cardId: z.string(), answer: z.enum(["once", "always", "deny"]) }),
  output: ok,
});

export const saveSchedule = defineRpc({
  name: "projects.schedule.save",
  input: z.object({
    ...pid,
    scheduleId: z.string().optional(),
    name: z.string().trim().min(1),
    cron: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
  }),
  output: ok,
});
export const scheduleAction = defineRpc({
  name: "projects.schedule.action",
  input: z.object({ scheduleId: z.string(), action: z.enum(["enable", "disable", "delete", "run"]) }),
  output: ok,
});

export const listContext = defineRpc({
  name: "projects.context.list",
  input: z.object(pid),
  output: z.object({ files: z.array(contextFile), root: z.string() }),
});
export const addContextPath = defineRpc({
  name: "projects.context.add",
  input: z.object({ ...pid, path: z.string().min(1) }),
  output: ok,
});
export const uploadContext = defineRpc({
  name: "projects.context.upload",
  input: z.object({ ...pid, name: z.string(), base64: z.string() }),
  output: ok,
});
export const removeContext = defineRpc({
  name: "projects.context.remove",
  input: z.object({ ...pid, path: z.string() }),
  output: ok,
});
export const readContext = defineRpc({
  name: "projects.context.read",
  input: z.object({ ...pid, path: z.string() }),
  output: z.object({ text: z.string().nullable(), truncated: z.boolean() }),
});

export const memoryFile = z.object({ name: z.string(), text: z.string(), modifiedAt: z.string() });
export const listMemory = defineRpc({
  name: "projects.memory.list",
  input: z.object(pid),
  output: z.object({ files: z.array(memoryFile) }),
});
export const saveMemory = defineRpc({
  name: "projects.memory.save",
  /** `base` is the `modifiedAt` of the text the edit started from. */
  input: z.object({ ...pid, name: z.string(), text: z.string(), base: z.string() }),
  output: ok,
});
export const deleteMemory = defineRpc({
  name: "projects.memory.delete",
  input: z.object({ ...pid, name: z.string() }),
  output: ok,
});

export const getRoster = defineRpc({
  name: "projects.roster",
  input: z.object({ projectId: z.string().nullable() }),
  output: z.object({ agents: z.array(rosterEntry) }),
});

export type { AgentPick } from "./model";
export { agentPick };
