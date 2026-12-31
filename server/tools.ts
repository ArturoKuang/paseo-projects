import path from "node:path";
import { type AgentToolDefinition, type AgentToolResult, defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { Thread } from "../shared/model";
import type { Engine, Role } from "./engine";
import { rosterText, threadLine } from "./prompts";
import { newId, type Store } from "./store";

const MAX_THREADS_PER_DAY = 500;
const DAY = 24 * 3600_000;

export function createTools(engine: Engine, store: Store) {
  function memoryTools(projectId: string): AgentToolDefinition[] {
    return [
      defineAgentTool({
        name: "memory_save",
        title: "Save to project memory",
        description:
          "Save a requirement, decision, pitfall or preference that later threads need. One fact per note. Saving an existing name replaces that note.",
        input: z.object({
          name: z.string().describe("File name, such as release-process.md"),
          hook: z.string().describe("One line for the index that says when the note matters"),
          text: z.string().describe("The note, in Markdown"),
        }),
        async execute({ name, hook, text }) {
          await engine.files.remember(projectId, name, text, hook);
          return { text: `Saved ${name}.` };
        },
      }),
      defineAgentTool({
        name: "memory_read",
        title: "Read project memory",
        description: "Read a note from project memory. Leave the name out to read the index.",
        input: z.object({ name: z.string().optional() }),
        async execute({ name }) {
          return { text: (await engine.files.readMemory(projectId, name ?? "MEMORY.md")) || "Project memory is empty." };
        },
      }),
      defineAgentTool({
        name: "memory_delete",
        title: "Forget from project memory",
        description: "Delete a note that is wrong or no longer needed.",
        input: z.object({ name: z.string() }),
        async execute({ name }) {
          await engine.files.forget(projectId, name);
          return { text: `Deleted ${name}.` };
        },
      }),
    ];
  }

  function threadTools(projectId: string): AgentToolDefinition[] {
    return [
      ...memoryTools(projectId),
      defineAgentTool({
        name: "share_file",
        title: "Share a file with the project",
        description:
          "Copy a finished document, image or data file from your folder into the project's Context tab, where the user and other threads can open it.",
        input: z.object({ path: z.string().describe("Path of the file, absolute or relative to your folder") }),
        async execute(input, { agent }) {
          const copy = await engine.files.addProduced(projectId, path.resolve(agent.cwd, input.path));
          return { text: `Shared as ${path.basename(copy)}. The user sees it in the Context tab.` };
        },
      }),
    ];
  }

  function coordinatorTools(projectId: string): AgentToolDefinition[] {
    /** Threads of this project, or of another project the user opened to this one. */
    async function threadIn(id: string): Promise<Thread> {
      const item = store.thread(id);
      if (item.projectId !== projectId) {
        const access = await engine.readProject(projectId, item.projectId);
        if ("asked" in access) throw new Error(access.asked);
      }
      return item;
    }
    const withNotes = (text: string): AgentToolResult => {
      const notes = engine.takeNotes(projectId);
      return { text: notes.length > 0 ? `${text}\n\nSince you last ran:\n${notes.map((n) => `- ${n}`).join("\n")}` : text };
    };
    const agentField = z.string().optional().describe("ID of the agent to route to, from the list in your instructions");
    const repoField = z
      .string()
      .optional()
      .describe("Repository name or full folder path. Leave out when the project has one repository. `none` for work without a repository");

    return [
      ...memoryTools(projectId),
      defineAgentTool({
        name: "thread_start",
        title: "Start a thread",
        description:
          "Hand one piece of work to a new thread, which is a separate agent. In a git repository it gets its own worktree and branch. You get a report when it finishes; do not wait for it.",
        input: z.object({
          title: z.string().describe("Short name for the work, under eight words"),
          prompt: z.string().describe("Everything the thread needs to know; it sees nothing of this conversation"),
          agent: agentField,
          reason: z.string().optional().describe("Why this agent suits the work, in under ten words"),
          repo: repoField,
          in_place: z
            .boolean()
            .optional()
            .describe("Work in the repository's own folder instead of a worktree. Only when the user asks for it"),
        }),
        async execute({ in_place, ...input }) {
          const recent = store.state.threads.filter((t) => Date.now() - Date.parse(t.createdAt) < DAY).length;
          if (recent >= MAX_THREADS_PER_DAY) throw new Error(`The limit of ${MAX_THREADS_PER_DAY} new threads a day is reached.`);
          const result = await engine.startThread(projectId, { ...input, inPlace: in_place });
          if ("asked" in result) return { text: result.asked };
          return withNotes(`Started ${result.id} on ${result.provider}/${result.model}. Its card is shown to the user. You get a report when it finishes.`);
        },
      }),
      defineAgentTool({
        name: "thread_message",
        title: "Message a thread",
        description: "Send a follow-up to an existing thread. A working thread reads it after its current turn. You get a report when it finishes.",
        input: z.object({ thread: z.string(), message: z.string() }),
        async execute({ thread, message }) {
          const item = await threadIn(thread);
          await engine.messageThread(thread, message, { report: true });
          return { text: `Sent to "${item.title}".` };
        },
      }),
      defineAgentTool({
        name: "thread_list",
        title: "List threads",
        description: "List this project's threads with their state, agent, pull request and last message.",
        input: z.object({ include_resolved: z.boolean().optional() }),
        async execute({ include_resolved }) {
          const items = store.threadsOf(projectId).filter((t) => include_resolved || !t.resolvedAt);
          return withNotes(items.map(threadLine).join("\n") || "No open threads.");
        },
      }),
      defineAgentTool({
        name: "thread_read",
        title: "Read a thread",
        description: "Read a thread's task and its full last message.",
        input: z.object({ thread: z.string() }),
        async execute({ thread }) {
          const item = await threadIn(thread);
          return { text: `${threadLine(item)}\nFolder: ${item.cwd ?? "none"}\n\nTask:\n${item.task}\n\nLast message:\n${item.lastReply || "(none yet)"}` };
        },
      }),
      defineAgentTool({
        name: "thread_update",
        title: "Update a thread",
        description:
          "Rename a thread, stop its current turn, mark it resolved once nothing is left to do, or reopen it.",
        input: z.object({
          thread: z.string(),
          title: z.string().optional(),
          action: z.enum(["stop", "resolve", "reopen"]).optional(),
        }),
        async execute({ thread, title, action }) {
          await threadIn(thread);
          if (title) store.patchThread(thread, { title });
          if (action === "stop") await engine.stopThread(thread);
          if (action === "resolve") store.patchThread(thread, { resolvedAt: new Date().toISOString() });
          if (action === "reopen") store.patchThread(thread, { resolvedAt: null });
          return { text: threadLine(store.thread(thread)) };
        },
      }),
      defineAgentTool({
        name: "threads_suggest",
        title: "Suggest threads",
        description:
          "Show the user a list of threads they can start with one click, instead of starting them. Do not repeat the list in your message.",
        input: z.object({
          threads: z
            .array(z.object({ title: z.string(), prompt: z.string(), agent: agentField, reason: z.string().optional(), repo: repoField }))
            .min(1)
            .max(8),
        }),
        async execute({ threads }) {
          await engine.postCard({
            id: newId("card"), projectId, createdAt: new Date().toISOString(), kind: "suggestions",
            items: threads.map((item) => ({ ...item, id: newId("sug"), threadId: null })),
          });
          return { text: "The suggestions are shown to the user." };
        },
      }),
      defineAgentTool({
        name: "setup_recommend",
        title: "Recommend setup",
        description:
          "Offer changes to the project's setup as one card: repositories to add, scheduled tasks and standing instructions. Nothing changes until the user applies it.",
        input: z.object({
          summary: z.string().optional(),
          repositories: z.array(z.object({ path: z.string(), why: z.string() })).optional(),
          schedules: z.array(z.object({ name: z.string(), cron: z.string(), prompt: z.string() })).optional(),
          instructions: z.array(z.string()).optional(),
        }),
        async execute({ summary, repositories = [], schedules = [], instructions = [] }) {
          const items = [
            ...repositories.map((item) => ({ ...item, id: newId("rec"), kind: "repo" as const })),
            ...schedules.map((item) => ({ ...item, id: newId("rec"), kind: "schedule" as const })),
            ...instructions.map((text) => ({ text, id: newId("rec"), kind: "instruction" as const })),
          ];
          if (items.length === 0) throw new Error("Recommend at least one thing.");
          await engine.postCard({
            id: newId("card"), projectId, createdAt: new Date().toISOString(), kind: "setup", summary: summary ?? "", items, applied: null,
          });
          return { text: "The recommendations are shown to the user." };
        },
      }),
      defineAgentTool({
        name: "conversation_search",
        title: "Search the conversation",
        description:
          "Look up earlier messages of this conversation that you no longer see: what the user said, what you answered, and what threads reported.",
        input: z.object({
          query: z.string().optional().describe("Words to look for. Use the few words the message most likely holds"),
          message: z.string().optional().describe("ID of a message from the results, to read it in full with the ones around it"),
        }),
        async execute({ query, message }) {
          if (message) return { text: await engine.readMessage(projectId, message) };
          if (!query?.trim()) throw new Error("Pass a query, or the ID of a message.");
          return { text: await engine.searchConversation(projectId, query) };
        },
      }),
      defineAgentTool({
        name: "agents_available",
        title: "See available agents",
        description: "List the agents you can route threads to, with what each is good at and how much usage is left.",
        input: z.object({}),
        async execute() {
          return { text: rosterText(await engine.roster.list(store.project(projectId))) || "No agent is ready." };
        },
      }),
      defineAgentTool({
        name: "schedule_save",
        title: "Schedule a task",
        description:
          "Create or change a scheduled task. Each run starts a new thread with the prompt. Times are in the host's time zone.",
        input: z.object({
          id: z.string().optional().describe("Set to change an existing task"),
          name: z.string(),
          cron: z.string().describe("Five cron fields, such as `0 9 * * 1-5`"),
          prompt: z.string(),
        }),
        async execute(input) {
          engine.saveSchedule({ projectId, ...input });
          return { text: `Saved the scheduled task "${input.name}".` };
        },
      }),
      defineAgentTool({
        name: "schedule_list",
        title: "List scheduled tasks",
        description: "List this project's scheduled tasks.",
        input: z.object({}),
        async execute() {
          const items = store.state.schedules.filter((item) => item.projectId === projectId);
          const lines = items.map((item) => `- ${item.id} "${item.name}" \`${item.cron}\` ${item.enabled ? `next ${item.nextRunAt}` : "off"}`);
          return { text: lines.join("\n") || "No scheduled tasks." };
        },
      }),
      defineAgentTool({
        name: "schedule_delete",
        title: "Delete a scheduled task",
        description: "Delete a scheduled task when the user asks for it.",
        input: z.object({ id: z.string() }),
        async execute({ id }) {
          if (store.schedule(id).projectId !== projectId) throw new Error("That task belongs to another project.");
          store.change((s) => void (s.schedules = s.schedules.filter((item) => item.id !== id)));
          return { text: "Deleted." };
        },
      }),
      defineAgentTool({
        name: "project_add_repository",
        title: "Add a repository",
        description: "Add a repository or folder on this computer to the project, when the user asks for it.",
        input: z.object({ path: z.string() }),
        async execute({ path: folder }) {
          engine.addRepo(projectId, folder);
          return { text: `Added ${folder}. New threads can use it.` };
        },
      }),
      defineAgentTool({
        name: "project_message",
        title: "Message another project",
        description: "Send a message to another project's coordinator, when the user asks for it or to answer a <project-message>.",
        input: z.object({ project: z.string().describe("The project's name"), message: z.string() }),
        async execute({ project, message }) {
          return { text: await engine.messageProject(projectId, project, message) };
        },
      }),
      defineAgentTool({
        name: "project_read",
        title: "Read another project",
        description: "Read another project's goal, instructions, memory index and threads, when the user asks about it.",
        input: z.object({ project: z.string().describe("The project's name") }),
        async execute({ project }) {
          const target = await engine.readProject(projectId, project);
          if ("asked" in target) return { text: target.asked };
          const memory = await engine.files.readMemory(target.id, "MEMORY.md").catch(() => "");
          const threads = store.threadsOf(target.id).map(threadLine).join("\n");
          return { text: `# ${target.name}\nGoal: ${target.goal}\n\nInstructions:\n${target.instructions}\n\nMemory:\n${memory}\n\nThreads:\n${threads}` };
        },
      }),
    ];
  }

  const cache = new Map<string, AgentToolDefinition[]>();
  return function toolsFor(role: Role): AgentToolDefinition[] {
    const key = `${role.role}:${role.projectId}`;
    const existing = cache.get(key);
    if (existing) return existing;
    const tools = role.role === "coordinator" ? coordinatorTools(role.projectId) : role.role === "notes" ? memoryTools(role.projectId) : threadTools(role.projectId);
    cache.set(key, tools);
    return tools;
  };
}
