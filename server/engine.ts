import { mkdir, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import {
  type AgentPick,
  type Card,
  groupOf,
  type Project,
  ROLE_KEY,
  type Schedule,
  type Thread,
} from "../shared/model";
import { stopAgent } from "./cli";
import { nextRun } from "./cron";
import { createFiles, expandHome, MEMORY_INDEX } from "./files";
import { coordinatorPrompt, rosterText, threadPrompt } from "./prompts";
import { readPullRequest } from "./pull-requests";
import { createRoster } from "./roster";
import { newId, type Store } from "./store";

const WEEK = 7 * 24 * 3600_000;
const LIMIT = /usage limit|rate.?limit|limit (was )?reached|hit your .*limit|out of (credits|usage)|quota/i;
const REPORT_CHARS = 6000;
/** The project screen reports itself this often; past twice that, the user is not looking. */
const SEEN_MS = 45_000;

const now = () => new Date().toISOString();
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const attribute = (text: string) => text.replace(/[<>"\n]/g, " ").trim();
const slug = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "thread";

export interface Role {
  role: "coordinator" | "thread";
  projectId: string;
  threadId?: string;
}

export interface StartInput {
  title: string;
  prompt: string;
  agent?: string;
  reason?: string;
  repo?: string;
  /** Work in the repository's own folder instead of a new worktree. */
  inPlace?: boolean;
  scheduleId?: string;
  /** Continue in this thread's folder and branch. */
  base?: Thread;
  /** Set once the user allowed a folder outside the project. */
  folderAllowed?: boolean;
}

export function createEngine(server: PluginServerContext, store: Store) {
  const paseo = server.paseo;
  const home = path.dirname(path.dirname(server.dataDir));
  const files = createFiles(store.dir);
  const roster = createRoster(paseo);
  const watching = new Map<string, number>();
  const opening = new Map<string, Promise<string>>();
  /** Agents whose provider ignores appended instructions. They get them in their first message. */
  const inlineBrief = new Map<string, string>();
  let closed = false;

  const isWatched = (projectId: string) => Date.now() - (watching.get(projectId) ?? 0) < SEEN_MS;

  async function notify(project: Project, input: { title: string; body: string; threadId?: string; key: string }) {
    if (project.notify === "off" || isWatched(project.id)) return;
    const params = { projectId: project.id, ...(input.threadId ? { threadId: input.threadId } : {}) };
    await server.notifications
      .send({
        title: input.title,
        body: input.body.slice(0, 300),
        key: input.key,
        open: { type: "screen", screenId: "project", params },
        data: params,
      })
      .catch((error) => console.error("Could not notify", messageOf(error)));
  }

  interface Row {
    id: string;
    kind: string;
    data: Record<string, string>;
  }
  /**
   * Adds a row to the conversation. Paseo folds what comes before the last reply of a finished
   * turn, so a row that arrives while the coordinator works waits until its turn ends.
   */
  async function post(project: Project, id: string, kind: string, data: Record<string, string>) {
    const row: Row = { id, kind, data };
    if (project.coordinatorBusy) store.change((s) => void (s.outbox[`rows:${project.id}`] ??= []).push(JSON.stringify(row)));
    else await append(project.id, [row]);
  }

  async function append(projectId: string, rows: Row[]) {
    const agentId = store.project(projectId).coordinatorAgentId;
    if (!agentId) return;
    for (const row of rows) {
      await paseo.agents
        .ref(agentId)
        .timeline.append({ type: "plugin", version: 1, ...row })
        .catch((error) => console.error(`Could not post ${row.kind}`, messageOf(error)));
    }
  }

  async function postHeld(projectId: string) {
    const rows = store.state.outbox[`rows:${projectId}`] ?? [];
    if (rows.length === 0) return;
    store.change((s) => void delete s.outbox[`rows:${projectId}`]);
    await append(projectId, rows.map((row) => JSON.parse(row) as Row));
  }

  async function postCard(card: Card) {
    store.change((s) => void s.cards.push(card));
    await post(store.project(card.projectId), card.id, "project-card", { cardId: card.id });
  }

  // ---- Working folders

  const paseoProjects = new Map<string, Promise<string>>();
  /** The Paseo project registered for a folder. Registers the folder the first time. */
  function paseoProjectOf(folder: string): Promise<string> {
    const pending = paseoProjects.get(folder);
    if (pending) return pending;
    const lookup = (async () => {
      const roots = new Set([folder, await realpath(folder)]);
      const known = (await paseo.projects.list()).projects.find((item) => roots.has(item.projectRootPath));
      if (known) return known.projectId;
      const first = await paseo.workspaces.create({ source: { kind: "directory", path: folder }, title: "Projects", background: true });
      const { projectId } = first;
      await first.archive().catch(() => {});
      if (!projectId) throw new Error(`Paseo did not register ${folder}.`);
      return projectId;
    })().finally(() => paseoProjects.delete(folder));
    paseoProjects.set(folder, lookup);
    return lookup;
  }

  /**
   * A folder for an agent that works outside a repository. Paseo files every folder under one of its
   * own projects: the project's first repository, or one shared folder when it has none.
   */
  async function ownFolder(project: Project, name: string) {
    const folder = path.join(store.workRoot, project.id, name);
    await mkdir(folder, { recursive: true });
    const home = project.repos[0]?.path ?? store.workRoot;
    const projectId = await paseoProjectOf(home).catch(() => paseoProjectOf(store.workRoot));
    return { kind: "directory", path: folder, projectId } as const;
  }

  // ---- Coordinator

  /** Instructions and tools for an agent of this plugin, built each time its session opens. */
  async function briefFor(role: Role): Promise<string> {
    const project = store.project(role.projectId);
    await files.prepare(project.id);
    const memoryIndex = await files.readMemory(project.id, MEMORY_INDEX);
    const contextDir = files.contextDir(project.id);
    if (role.role === "thread" && role.threadId) {
      return threadPrompt({ project, thread: store.thread(role.threadId), memoryIndex, contextDir });
    }
    const agents = await roster.list(project);
    return coordinatorPrompt({ project, memoryIndex, contextDir, roster: rosterText(agents) });
  }

  function withBrief(agentId: string, text: string): string {
    const brief = inlineBrief.get(agentId);
    if (!brief) return text;
    inlineBrief.delete(agentId);
    return `<project-brief>\n${brief}\n</project-brief>\n\n${text}`;
  }

  function claudeOptions(project: Project, role: Role["role"]) {
    return {
      additionalDirectories: [store.dir(project.id), ...(role === "coordinator" ? project.repos.map((r) => r.path) : [])],
      // The coordinator hands work to threads. These tools would do it out of the project's sight.
      ...(role === "coordinator"
        ? {
            disallowedTools: [
              "Edit", "Write", "NotebookEdit", "Agent", "Task", "Workflow", "CronCreate", "ScheduleWakeup",
              "mcp__paseo__create_agent", "mcp__paseo__create_workspace", "mcp__paseo__create_schedule",
              "mcp__paseo__create_heartbeat",
            ],
          }
        : {}),
    };
  }

  async function createCoordinator(project: Project): Promise<string> {
    await files.prepare(project.id);
    const pick = await roster.complete(project.coordinator, project.permission);
    const metadata = { [ROLE_KEY]: { role: "coordinator", projectId: project.id } };
    const workspace = await paseo.workspaces.create({
      source: await ownFolder(project, "conversation"),
      title: `${project.name} (project)`,
      background: true,
      metadata,
    });
    const agent = await workspace.agents.create({
      title: project.name,
      metadata,
      config: {
        provider: `${pick.provider}/${pick.model}`,
        modeId: pick.modeId,
        thinkingOptionId: pick.thinkingOptionId,
        ...(pick.provider === "claude" ? { options: claudeOptions(project, "coordinator") } : {}),
      },
    });
    store.patchProject(project.id, { coordinatorAgentId: agent.id, coordinatorBusy: false, coordinatorResumeAt: null });
    return agent.id;
  }

  /** The project's conversation, created on first use and again if its agent was archived. */
  async function ensureCoordinator(projectId: string): Promise<string> {
    const pending = opening.get(projectId);
    if (pending) return pending;
    const run = (async () => {
      const project = store.project(projectId);
      if (project.coordinatorAgentId) {
        const current = await paseo.agents.ref(project.coordinatorAgentId).refresh();
        if (current && !current.agent.archivedAt) return project.coordinatorAgentId;
      }
      return createCoordinator(project);
    })();
    opening.set(projectId, run);
    try {
      return await run;
    } finally {
      opening.delete(projectId);
    }
  }

  /** Queues a message for the coordinator. Messages that arrive while it works go out together. */
  function tell(projectId: string, text: string) {
    store.change((s) => void (s.outbox[projectId] ??= []).push(text));
    void flush(projectId);
  }

  async function flush(projectId: string) {
    const project = store.state.projects.find((p) => p.id === projectId);
    const waiting = store.state.outbox[projectId] ?? [];
    if (!project || closed || project.paused || project.archivedAt || project.coordinatorBusy || waiting.length === 0) return;
    if (project.coordinatorResumeAt) return;
    store.change((s) => {
      s.outbox[projectId] = [];
      project.coordinatorBusy = true;
    });
    try {
      const agentId = await ensureCoordinator(projectId);
      store.patchProject(projectId, { coordinatorBusy: true });
      await paseo.agents.ref(agentId).send(withBrief(agentId, [...noteText(projectId), ...waiting].join("\n\n")), { activeTurnBehavior: "queue" });
    } catch (error) {
      console.error("Could not reach the coordinator", messageOf(error));
      store.change((s) => {
        s.outbox[projectId] = [...waiting, ...(s.outbox[projectId] ?? [])];
        project.coordinatorBusy = false;
      });
    }
  }

  // ---- Threads

  async function isGit(folder: string): Promise<boolean> {
    return execCommand("git", ["rev-parse", "--git-dir"], { cwd: folder, timeout: 10_000 }).then(
      () => true,
      () => false,
    );
  }

  function findRepo(project: Project, name: string | undefined): string | null {
    if (!name) return project.repos.length === 1 ? project.repos[0].path : null;
    const wanted = name.trim();
    if (wanted.toLowerCase() === "none") return null;
    const known = project.repos.find((r) => r.name.toLowerCase() === wanted.toLowerCase() || r.path === wanted);
    if (known) return known.path;
    if (wanted.startsWith("/") || wanted.startsWith("~")) return expandHome(wanted);
    throw new Error(
      `No repository named ${wanted}. This project has: ${project.repos.map((r) => r.name).join(", ") || "none"}. Pass a full path to use another folder.`,
    );
  }

  async function choose(project: Project, name: string | undefined) {
    if (project.threads.routing === "fixed" && project.threads.pick && !name) {
      const pick = await roster.complete(project.threads.pick, project.permission);
      return { ...pick, label: pick.model };
    }
    const entries = await roster.list(project);
    const usable = entries.filter((entry) => !entry.excluded);
    if (!name) {
      const first = usable.find((entry) => entry.provider === project.coordinator.provider) ?? usable[0];
      if (!first) throw new Error("No agent is ready on this host.");
      return first;
    }
    const entry = roster.match(entries, name);
    if (!entry) throw new Error(`No agent matches ${name}. Available:\n${rosterText(entries)}`);
    if (entry.remainingPct !== null && entry.remainingPct <= 1) {
      const others = usable.filter((other) => other.remainingPct === null || other.remainingPct > 1);
      throw new Error(`${entry.label} has no usage left until ${entry.resetsAt ?? "its limit resets"}. Pick another:\n${rosterText(others)}`);
    }
    return entry;
  }

  /** Creates the thread and starts it in the background. Its card shows how the start goes. */
  async function startThread(projectId: string, input: StartInput): Promise<Thread | { asked: string }> {
    const project = store.project(projectId);
    if (project.paused) throw new Error("The project is paused.");
    if (project.archivedAt) throw new Error("The project is archived.");
    const repoPath = input.base ? input.base.repoPath : findRepo(project, input.repo);
    if (repoPath && !input.base) {
      const info = await stat(repoPath).catch(() => null);
      if (!info?.isDirectory()) throw new Error(`No folder at ${repoPath}`);
      const known = [...project.repos.map((r) => r.path), ...project.folders].includes(repoPath);
      if (!known && !input.folderAllowed) {
        await postCard({
          id: newId("card"), projectId, createdAt: now(), kind: "approval", ask: "folder", answer: null,
          title: `Allow “${project.name}” to work in a folder on your computer`,
          detail: repoPath,
          action: JSON.stringify({ start: { ...input, repo: repoPath } }),
        });
        return { asked: `The user was asked to allow work in ${repoPath}. The thread starts if they do.` };
      }
    }
    const pick = await choose(project, input.agent);
    const created: Thread = {
      id: newId("thr"), projectId, title: input.title.trim(), task: input.prompt, agentId: null,
      workspaceId: input.base?.workspaceId ?? null, provider: pick.provider, model: pick.model,
      reason: input.reason?.trim() ?? "", repoPath, cwd: input.base?.cwd ?? null,
      adopted: false,
      keepWorkspace: input.base?.keepWorkspace ?? false,
      worktree: input.base ? input.base.worktree : Boolean(repoPath && !input.inPlace && (await isGit(repoPath))),
      status: "starting", error: null, summary: "", lastReply: "", reportDue: true, createdAt: now(), activeAt: now(),
      turnEndedAt: null, resolvedAt: null, pr: null, watchPr: true, prHandled: "", prSeenAt: null, tokens: 0,
      resumeAt: null, scheduleId: input.scheduleId ?? null,
    };
    store.change((s) => void s.threads.push(created));
    await post(project, created.id, "project-thread", { threadId: created.id });
    void launch(project, created, pick).catch((error) => failThread(created.id, messageOf(error)));
    return created;
  }

  async function launch(project: Project, item: Thread, pick: AgentPick) {
    const metadata = { [ROLE_KEY]: { role: "thread", projectId: project.id, threadId: item.id } };
    let workspace = item.workspaceId ? paseo.workspaces.ref(item.workspaceId) : null;
    if (!workspace) {
      const source = !item.repoPath
        ? await ownFolder(project, item.id)
        : item.worktree
          ? ({
              kind: "worktree",
              cwd: item.repoPath,
              action: "branch-off",
              branchName: `${slug(item.title)}-${item.id.slice(-4)}`,
            } as const)
          : ({ kind: "directory", path: item.repoPath } as const);
      workspace = await paseo.workspaces.create({ source, title: item.title, background: true, metadata });
      store.patchThread(item.id, { workspaceId: workspace.id, cwd: workspace.directory });
    }
    const agent = await workspace.agents.create({
      title: item.title,
      metadata,
      config: {
        provider: `${pick.provider}/${pick.model}`,
        modeId: pick.modeId,
        thinkingOptionId: pick.thinkingOptionId,
        ...(pick.provider === "claude" ? { options: claudeOptions(project, "thread") } : {}),
      },
    });
    store.patchThread(item.id, { agentId: agent.id });
    // The project can be paused or the thread deleted while its worktree is being made.
    const latest = store.state.threads.find((t) => t.id === item.id);
    if (!latest) return void (await agent.archive());
    if (store.project(project.id).paused) return store.patchThread(item.id, { status: "idle" });
    await agent.send(withBrief(agent.id, item.task), { activeTurnBehavior: "queue" });
  }

  function failThread(threadId: string, error: string) {
    const item = store.state.threads.find((t) => t.id === threadId);
    if (!item) return;
    store.patchThread(threadId, { status: "failed", error, reportDue: false, turnEndedAt: now() });
    const project = store.project(item.projectId);
    tell(project.id, report(item, "failed", error));
    void notify(project, { title: item.title, body: error, threadId, key: `failed:${threadId}` });
  }

  function report(item: Thread, status: string, text: string) {
    const pr = item.pr ? ` pr="${item.pr.url}"` : "";
    const body = text.length > REPORT_CHARS ? `${text.slice(0, REPORT_CHARS)}\n[cut; read the rest with thread_read]` : text;
    return `<thread-report thread="${item.id}" title="${attribute(item.title)}" agent="${item.provider}/${item.model}" status="${status}"${pr}>\n${body}\n</thread-report>`;
  }

  /** Sends a message to a thread. `report` says whether the coordinator hears how it ends. */
  async function messageThread(threadId: string, text: string, options: { report: boolean }) {
    const item = store.thread(threadId);
    if (store.project(item.projectId).paused) throw new Error("The project is paused.");
    if (!item.agentId) throw new Error("The thread has not started yet.");
    store.patchThread(threadId, {
      resolvedAt: null, status: "working", error: null, resumeAt: null, activeAt: now(),
      reportDue: options.report || item.reportDue,
    });
    await paseo.agents.ref(item.agentId).send(withBrief(item.agentId, text), { activeTurnBehavior: "queue" });
  }

  async function stopThread(threadId: string) {
    const item = store.thread(threadId);
    if (item.agentId) await stopAgent(home, item.agentId);
    store.patchThread(threadId, { status: item.status === "waiting" ? "waiting" : "idle", summary: "Stopped before it finished", reportDue: false, resumeAt: null });
    await syncThread(threadId);
  }

  async function deleteThread(threadId: string) {
    const item = store.thread(threadId);
    const shared = store.state.threads.some((t) => t.id !== threadId && t.workspaceId === item.workspaceId);
    const handle = item.agentId ? paseo.agents.ref(item.agentId) : null;
    if (!item.adopted) await handle?.archive().catch(() => {});
    store.change((s) => void (s.threads = s.threads.filter((t) => t.id !== threadId)));
    if (item.adopted) return void (await handle?.setMetadata({ [ROLE_KEY]: null }).catch(() => {}));
    if (!item.workspaceId || shared || item.keepWorkspace) return;
    // Not forced: Paseo keeps a worktree that still holds uncommitted work.
    const result = await paseo.workspaces.ref(item.workspaceId).archive().catch(() => null);
    if (result?.warnings?.length) console.log(`Kept the workspace of ${item.title}: ${result.warnings[0].message}`);
    const ownRoot = path.join(store.workRoot, item.projectId) + path.sep;
    if (item.cwd?.startsWith(ownRoot)) await rm(item.cwd, { recursive: true, force: true });
  }

  /** Continues a thread's work with another agent, in the same folder and branch. */
  async function rerouteThread(threadId: string, agent: string) {
    const base = store.thread(threadId);
    if (base.status === "working" || base.status === "waiting") await stopThread(threadId);
    const started = await startThread(base.projectId, {
      title: base.title,
      agent,
      reason: "You picked this agent",
      base,
      prompt: `${base.task}\n\nAnother agent worked on this first, in this same folder. Check what it left (git status and git log) before you go on.${
        base.lastReply ? `\n\nIts last message:\n${base.lastReply.slice(0, REPORT_CHARS)}` : ""
      }`,
    });
    if ("asked" in started) throw new Error(started.asked);
    store.patchThread(threadId, { resolvedAt: now(), reportDue: false });
    return started;
  }

  async function adoptAgent(projectId: string, agentId: string): Promise<Thread> {
    const project = store.project(projectId);
    const existing = store.state.threads.find((t) => t.agentId === agentId);
    if (existing) throw new Error(`That chat is already a thread of ${store.project(existing.projectId).name}.`);
    if (store.state.projects.some((p) => p.coordinatorAgentId === agentId)) throw new Error("That chat is a project's conversation.");
    const found = await paseo.agents.ref(agentId).refresh();
    if (!found) throw new Error("That chat no longer exists.");
    const { agent } = found;
    const reply = await lastReply(agentId);
    const item: Thread = {
      id: newId("thr"), projectId, title: agent.title ?? "Untitled chat", task: "", agentId,
      workspaceId: agent.workspaceId ?? null, provider: agent.provider, model: agent.model ?? "",
      reason: "Moved into the project", repoPath: null, cwd: agent.cwd, worktree: false, adopted: true, keepWorkspace: true,
      status: agent.status === "running" ? "working" : "idle", error: null, summary: summaryOf(reply), lastReply: reply,
      reportDue: false, createdAt: now(), activeAt: now(), turnEndedAt: now(), resolvedAt: null, pr: null, watchPr: true,
      prHandled: "", prSeenAt: null, tokens: 0, resumeAt: null, scheduleId: null,
    };
    store.change((s) => void s.threads.push(item));
    const handle = paseo.agents.ref(agentId);
    await handle.setMetadata({ [ROLE_KEY]: { role: "thread", projectId, threadId: item.id } });
    // Reopening gives the chat the project's tools. A running turn is not worth interrupting for them.
    if (agent.status !== "running") await handle.reload().catch(() => {});
    await post(project, item.id, "project-thread", { threadId: item.id });
    tell(projectId, `<project-event type="moved">The user moved an existing chat into this project as the thread "${attribute(item.title)}" (${item.id}). Its last message was:\n${reply.slice(0, 1500)}\nAcknowledge it in one sentence.</project-event>`);
    return item;
  }

  async function lastReply(agentId: string, turnId?: string | null): Promise<string> {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    const own = turnId ? page.entries.filter((entry) => entry.turnId === turnId) : page.entries;
    let text = "";
    let previous = "";
    for (const { item } of own) {
      if (item.type === "user_message" || item.type === "tool_call") {
        // Only the message after the last tool call is the reply; earlier text is narration.
        if (text) previous = text;
        text = "";
      } else if (item.type === "assistant_message") text += item.text;
    }
    return (text || previous).trim();
  }

  function summaryOf(text: string): string {
    const lines = text.split("\n");
    // A heading says little on its own, so it is the summary only when there is nothing else.
    const body = lines.filter((l) => !/^\s*(#|```|\|)/.test(l) && l.trim());
    const line = (body.length > 0 ? body : lines).map((l) => l.replace(/^[#>*\-\s]+|[*`_]/g, "").trim()).find((l) => l.length > 0);
    return (line ?? "").slice(0, 200);
  }

  const taken = (usage: { inputTokens?: number; outputTokens?: number } | null | undefined) =>
    (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);

  /** Brings a thread's status in line with its agent, for changes no hook reported. */
  async function syncThread(threadId: string) {
    const item = store.state.threads.find((t) => t.id === threadId);
    if (!item?.agentId) return;
    const found = await paseo.agents.ref(item.agentId).refresh();
    if (!found || found.agent.archivedAt) {
      return store.patchThread(threadId, { status: "idle", resolvedAt: item.resolvedAt ?? now(), reportDue: false });
    }
    const { agent } = found;
    if (agent.pendingPermissions.length > 0) store.patchThread(threadId, { status: "waiting" });
    else if (agent.status === "running" || agent.status === "initializing") store.patchThread(threadId, { status: "working" });
    else if (item.status === "working" || item.status === "waiting") {
      const failed = agent.status === "error";
      store.patchThread(threadId, { status: failed ? "failed" : "idle", error: failed ? (agent.lastError ?? "The agent stopped.") : null });
    }
  }

  // ---- Turns

  async function coordinatorTurnEnded(project: Project, turnId: string | null, outcome: Outcome) {
    const agentId = project.coordinatorAgentId;
    if (!agentId) return;
    await postHeld(project.id);
    const [text, found] = await Promise.all([lastReply(agentId, turnId).catch(() => ""), paseo.agents.ref(agentId).refresh()]);
    store.patchProject(project.id, {
      coordinatorBusy: found?.agent.status === "running",
      coordinatorTokens: project.coordinatorTokens + taken(found?.agent.lastUsage),
      ...(outcome.kind === "completed" && text ? { lastPostAt: now() } : {}),
      ...(isWatched(project.id) ? { lastSeenAt: now() } : {}),
    });
    if (outcome.kind === "failed") {
      if (LIMIT.test(outcome.error.message) && project.continueAfterLimit) {
        const resumeAt = await resumeTime(found?.agent.provider ?? project.coordinator.provider, found?.agent.model ?? project.coordinator.model);
        store.patchProject(project.id, { coordinatorResumeAt: resumeAt });
      }
      void notify(project, { title: project.name, body: outcome.error.message, key: `coordinator-failed:${project.id}` });
    } else if (outcome.kind === "completed" && text) {
      void notify(project, { title: project.name, body: summaryOf(text), key: `post:${turnId ?? now()}` });
    }
    void flush(project.id);
  }

  async function resumeTime(provider: string, model: string): Promise<string> {
    const reset = await roster.resetTime(provider, model);
    // A minute of slack past the reset; an hour when the provider does not say when it is.
    return new Date(reset ? Date.parse(reset) + 60_000 : Date.now() + 3600_000).toISOString();
  }

  async function threadTurnEnded(item: Thread, turnId: string | null, outcome: Outcome) {
    if (!item.agentId) return;
    const project = store.project(item.projectId);
    const [text, found, pull] = await Promise.all([
      lastReply(item.agentId, turnId).catch(() => ""),
      paseo.agents.ref(item.agentId).refresh(),
      item.worktree && item.cwd ? readPullRequest(item.cwd) : null,
    ]);
    const limited = outcome.kind === "failed" && LIMIT.test(outcome.error.message) && project.continueAfterLimit;
    const due = item.reportDue;
    store.patchThread(item.id, {
      status: found?.agent.status === "running" ? "working" : outcome.kind === "failed" ? "failed" : "idle",
      error: outcome.kind === "failed" ? outcome.error.message : null,
      resumeAt: limited ? await resumeTime(item.provider, item.model) : null,
      reportDue: limited ? due : false,
      tokens: item.tokens + taken(found?.agent.lastUsage),
      activeAt: now(),
      turnEndedAt: now(),
      ...(text ? { lastReply: text, summary: summaryOf(text) } : {}),
      ...(outcome.kind === "canceled" ? { summary: "Stopped before it finished" } : {}),
      ...(pull ? { pr: pull.pr } : {}),
    });
    if (outcome.kind === "failed") {
      if (!limited && due) tell(project.id, report(item, "failed", outcome.error.message));
      void notify(project, { title: item.title, body: outcome.error.message, threadId: item.id, key: `failed:${item.id}` });
      return;
    }
    if (outcome.kind === "canceled") return;
    if (due) tell(project.id, report(store.thread(item.id), "finished", text || "The thread ended without a message."));
    if (project.notify === "every_turn") {
      void notify(project, { title: item.title, body: summaryOf(text) || "Finished", threadId: item.id, key: `turn:${turnId ?? now()}` });
    }
  }

  // ---- Time

  async function checkPullRequest(item: Thread) {
    if (!item.cwd) return;
    const found = await readPullRequest(item.cwd);
    if (!found) return;
    // A turn may have started while gh ran. Its own push and comments are not news to it.
    const current = store.state.threads.find((t) => t.id === item.id);
    if (!current) return;
    store.patchThread(item.id, { pr: found.pr });
    if (found.pr.state === "merged") {
      store.patchThread(item.id, { resolvedAt: now() });
      return;
    }
    if (found.pr.state !== "open" || !current.watchPr || current.status !== "idle" || store.project(item.projectId).paused) return;
    const since = [current.turnEndedAt ?? current.createdAt, current.prSeenAt ?? ""].sort().at(-1) ?? "";
    const remarks = found.remarks.filter((remark) => Date.parse(remark.at) > Date.parse(since));
    const failure = found.failed.length > 0 ? `${found.head}:${found.failed.map((f) => f.name).sort().join(",")}` : "";
    const newFailure = failure !== "" && failure !== current.prHandled;
    if (remarks.length === 0 && !newFailure) return;
    store.patchThread(item.id, { prSeenAt: now(), ...(newFailure ? { prHandled: failure } : {}) });
    const parts = [
      ...(newFailure ? [`These checks failed:\n${found.failed.map((f) => `- ${f.name} ${f.url}`).join("\n")}`] : []),
      ...remarks.map((remark) => `${remark.author} commented:\n${remark.text.slice(0, 4000)}`),
    ];
    await messageThread(
      item.id,
      `<pull-request-event url="${found.pr.url}" summary="${newFailure ? "Checks failed" : "New review comments"}">\n${parts.join("\n\n")}\n</pull-request-event>`,
      { report: false },
    );
  }

  async function runSchedule(item: Schedule) {
    const project = store.project(item.projectId);
    store.patchSchedule(item.id, { lastRunAt: now(), nextRunAt: nextRun(item.cron, new Date())?.toISOString() ?? null });
    await startThread(project.id, {
      title: item.name, prompt: item.prompt, scheduleId: item.id, reason: "Scheduled task",
      ...(project.repos.length === 1 ? {} : { repo: "none" }),
    });
  }

  let lastSlow = 0;
  async function tick() {
    const time = now();
    const active = store.state.projects.filter((p) => !p.paused && !p.archivedAt);
    const ids = new Set(active.map((p) => p.id));
    const jobs: Promise<unknown>[] = [];
    for (const item of store.state.schedules) {
      if (item.enabled && ids.has(item.projectId) && item.nextRunAt && item.nextRunAt <= time) jobs.push(runSchedule(item));
    }
    for (const project of active) {
      if (project.coordinatorResumeAt && project.coordinatorResumeAt <= time) {
        store.patchProject(project.id, { coordinatorResumeAt: null });
        tell(project.id, `<project-event type="resume">Your usage limit has reset. Continue where you left off.</project-event>`);
      } else jobs.push(flush(project.id));
    }
    for (const item of store.state.threads) {
      if (!ids.has(item.projectId)) continue;
      if (item.resumeAt && item.resumeAt <= time) {
        jobs.push(messageThread(item.id, `<project-event type="resume">Your usage limit has reset. Continue where you left off.</project-event>`, { report: item.reportDue }));
      }
    }
    if (Date.now() - lastSlow > 60_000) {
      lastSlow = Date.now();
      for (const item of store.state.threads) {
        if (!ids.has(item.projectId) || item.resolvedAt) continue;
        if (Date.now() - Date.parse(item.activeAt) > WEEK && groupOf(item) === "idle") {
          store.patchThread(item.id, { resolvedAt: time });
        } else if (item.status === "working" || item.status === "waiting") jobs.push(syncThread(item.id));
        else if (item.worktree && item.status === "idle") jobs.push(checkPullRequest(item));
      }
    }
    for (const result of await Promise.allSettled(jobs)) {
      if (result.status === "rejected") console.error("Background work failed", messageOf(result.reason));
    }
  }

  // ---- Projects

  async function createProject(input: { name: string; goal: string; repos: Project["repos"]; paths: string[] }) {
    const agents = await roster.list(null);
    // Claude coordinates unless this host has no Claude.
    const claude = agents.filter((entry) => entry.provider === "claude" && !entry.profile);
    const pick = claude.find((entry) => /opus/i.test(entry.model)) ?? claude[0] ?? agents.find((entry) => !entry.profile) ?? agents[0];
    if (!pick) throw new Error("Set up an agent provider in Paseo first. No agent is ready on this host.");
    const project: Project = {
      id: newId("proj"), name: input.name, icon: "Folder", color: "blue", goal: input.goal.trim(), instructions: "",
      coordinator: { provider: pick.provider, model: pick.model }, threads: { routing: "auto", pick: null },
      excludedAgents: [], agentNotes: {}, repos: input.repos, folders: [], permission: "auto", continueAfterLimit: true,
      allowAccess: false, allowMessages: true, trustedPeers: [], notify: "default", paused: false, archivedAt: null,
      createdAt: now(), coordinatorAgentId: null, coordinatorBusy: false, coordinatorTokens: 0, lastPostAt: null,
      lastSeenAt: now(), coordinatorResumeAt: null,
    };
    await files.prepare(project.id);
    const problems: string[] = [];
    for (const source of input.paths) await files.addPath(project.id, source).catch((error) => problems.push(messageOf(error)));
    store.change((s) => void s.projects.push(project));
    if (project.goal || project.repos.length > 0) {
      tell(
        project.id,
        `<project-event type="created">The user just created this project. ${
          project.repos.length > 0
            ? "Look over the repository briefly yourself (README, recent commits, layout). Then "
            : ""
        }say in two or three sentences what you understand the project to be, and propose two to four useful first pieces of work with threads_suggest. If a scheduled task or a standing instruction would clearly help, offer it with setup_recommend. Do not start a thread yet.</project-event>`,
      );
    }
    return { projectId: project.id, problems };
  }

  async function pauseProject(projectId: string) {
    store.patchProject(projectId, { paused: true });
    const project = store.project(projectId);
    const running = store.threadsOf(projectId).filter((t) => t.status === "working" || t.status === "waiting");
    const ids = [...running.map((t) => t.agentId), project.coordinatorAgentId].filter((id) => id !== null);
    const results = await Promise.allSettled(ids.map((id) => stopAgent(home, id)));
    for (const item of running) store.patchThread(item.id, { status: "idle", summary: "Stopped before it finished", reportDue: false });
    if (running.length > 0) note(projectId, `The user paused the project, which stopped these threads before they finished: ${running.map((t) => `"${t.title}" (${t.id})`).join(", ")}. Continue one only when the user wants it, with thread_message.`);
    store.patchProject(projectId, { coordinatorBusy: false });
    await postHeld(projectId);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw new Error(`The project is paused, but an agent could not be stopped: ${messageOf(failed.reason)}`);
  }

  async function archiveProject(projectId: string) {
    await pauseProject(projectId);
    store.patchProject(projectId, { paused: false, archivedAt: now() });
  }

  async function deleteProject(projectId: string) {
    const project = store.project(projectId);
    if (!project.archivedAt) await pauseProject(projectId);
    for (const item of store.threadsOf(projectId)) await deleteThread(item.id);
    if (project.coordinatorAgentId) {
      const handle = paseo.agents.ref(project.coordinatorAgentId);
      const found = await handle.refresh().catch(() => null);
      await handle.archive().catch(() => {});
      if (found?.agent.workspaceId) await paseo.workspaces.ref(found.agent.workspaceId).archive().catch(() => {});
    }
    store.change((s) => {
      s.projects = s.projects.filter((p) => p.id !== projectId);
      s.schedules = s.schedules.filter((x) => x.projectId !== projectId);
      s.cards = s.cards.filter((c) => c.projectId !== projectId);
      delete s.outbox[projectId];
      delete s.outbox[`note:${projectId}`];
      delete s.outbox[`rows:${projectId}`];
    });
    await files.removeAll(projectId);
    await rm(path.join(store.workRoot, projectId), { recursive: true, force: true });
  }

  /** Leaves the current conversation in Paseo's history and starts another on the saved agent. */
  async function newConversation(projectId: string) {
    const previous = store.project(projectId).coordinatorAgentId;
    const recent = previous ? await lastReply(previous).catch(() => "") : "";
    if (previous) await paseo.agents.ref(previous).archive().catch(() => {});
    store.patchProject(projectId, { coordinatorAgentId: null, coordinatorBusy: false });
    tell(projectId, `<project-event type="new-conversation">The user started a new conversation for this project. Threads, memory and files carried over; call thread_list to see where things stand. The last thing said in the previous conversation was:\n${recent.slice(0, 2000)}\nGreet the user with a two-sentence status.</project-event>`);
  }

  // ---- Cards

  async function startSuggestions(cardId: string, itemIds: string[]) {
    const card = store.card(cardId);
    if (card.kind !== "suggestions") throw new Error("Not a list of suggestions.");
    const started: string[] = [];
    for (const item of card.items.filter((entry) => itemIds.includes(entry.id) && !entry.threadId)) {
      const result = await startThread(card.projectId, item);
      if ("asked" in result) continue;
      store.change(() => void (item.threadId = result.id));
      started.push(`"${item.title}" (${result.id})`);
    }
    if (started.length > 0) note(card.projectId, `The user started these suggested threads: ${started.join(", ")}.`);
  }

  /** Something the coordinator should know next time it runs, but should not answer now. */
  function note(projectId: string, text: string) {
    store.change((s) => void (s.outbox[`note:${projectId}`] ??= []).push(text));
  }
  function noteText(projectId: string): string[] {
    const notes = takeNotes(projectId);
    return notes.length > 0 ? [`<project-event type="notes">\n${notes.join("\n")}\n</project-event>`] : [];
  }
  function takeNotes(projectId: string): string[] {
    const notes = store.state.outbox[`note:${projectId}`] ?? [];
    if (notes.length > 0) store.change((s) => void delete s.outbox[`note:${projectId}`]);
    return notes;
  }

  async function applySetup(cardId: string, itemIds: string[]) {
    const card = store.card(cardId);
    if (card.kind !== "setup") throw new Error("Not a setup card.");
    if (card.applied) throw new Error("This setup was already applied.");
    const project = store.project(card.projectId);
    for (const item of card.items.filter((entry) => itemIds.includes(entry.id))) {
      if (item.kind === "repo") addRepo(project.id, item.path);
      else if (item.kind === "schedule") saveSchedule({ projectId: project.id, ...item, id: undefined });
      else {
        const instructions = [store.project(project.id).instructions.trim(), item.text.trim()].filter(Boolean).join("\n");
        store.patchProject(project.id, { instructions: instructions.slice(0, 16_000) });
      }
    }
    store.change(() => void (card.applied = itemIds));
    note(project.id, `The user applied ${itemIds.length} of ${card.items.length} setup recommendations.`);
  }

  function addRepo(projectId: string, folder: string) {
    const target = expandHome(folder);
    const project = store.project(projectId);
    if (project.repos.some((r) => r.path === target)) return;
    store.patchProject(projectId, { repos: [...project.repos, { path: target, name: path.basename(target) }] });
  }

  async function answerApproval(cardId: string, answer: "once" | "always" | "deny") {
    const card = store.card(cardId);
    if (card.kind !== "approval") throw new Error("Nothing to approve here.");
    if (card.answer) throw new Error("This was already answered.");
    store.change(() => void (card.answer = answer));
    if (answer === "deny") return note(card.projectId, `The user declined: ${card.title} (${card.detail}).`);
    const action = JSON.parse(card.action) as { start?: StartInput; to?: string; text?: string };
    if (card.ask === "folder" && action.start) {
      const project = store.project(card.projectId);
      if (answer === "always") store.patchProject(project.id, { folders: [...project.folders, card.detail] });
      await startThread(project.id, { ...action.start, folderAllowed: true });
    } else if (card.ask === "message" && action.to && action.text) {
      if (answer === "always") trustPeers(card.projectId, action.to);
      deliver(card.projectId, action.to, action.text);
    } else if (card.ask === "access" && action.to) {
      if (answer === "always") store.patchProject(action.to, { allowAccess: true });
      else granted.set(`${card.projectId}:${action.to}`, Date.now());
      tell(card.projectId, `<project-event type="access">The user allowed you to read the project "${attribute(store.project(action.to).name)}". Go on with project_read.</project-event>`);
    }
  }

  // ---- Other projects

  /** One-time access grants, by reader and target. They last an hour. */
  const granted = new Map<string, number>();
  function trustPeers(a: string, b: string) {
    for (const [from, to] of [[a, b], [b, a]]) {
      const project = store.project(from);
      if (!project.trustedPeers.includes(to)) store.patchProject(from, { trustedPeers: [...project.trustedPeers, to] });
    }
  }
  function deliver(from: string, to: string, text: string) {
    tell(to, `<project-message from="${attribute(store.project(from).name)}">\n${text}\n</project-message>`);
  }
  function findProject(name: string, except: string): Project {
    const wanted = name.trim().toLowerCase();
    const others = store.state.projects.filter((p) => p.id !== except && !p.archivedAt);
    const found = others.find((p) => p.id === name) ?? others.find((p) => p.name.toLowerCase() === wanted);
    if (!found) throw new Error(`No project named ${name}. Others: ${others.map((p) => p.name).join(", ") || "none"}.`);
    return found;
  }
  async function messageProject(from: string, name: string, text: string): Promise<string> {
    const sender = store.project(from);
    const target = findProject(name, from);
    if (!sender.allowMessages || !target.allowMessages) throw new Error("Messages between these projects are turned off in project settings.");
    if (sender.trustedPeers.includes(target.id)) {
      deliver(from, target.id, text);
      return `Sent to ${target.name}. A reply arrives in this conversation.`;
    }
    await postCard({
      id: newId("card"), projectId: from, createdAt: now(), kind: "approval", ask: "message", answer: null,
      title: `Send this message to “${target.name}”?`, detail: text, action: JSON.stringify({ to: target.id, text }),
    });
    return "The user was asked to allow this message. It is sent if they do.";
  }
  async function readProject(from: string, name: string): Promise<Project | { asked: string }> {
    const target = findProject(name, from);
    if (target.allowAccess || Date.now() - (granted.get(`${from}:${target.id}`) ?? 0) < 3600_000) return target;
    await postCard({
      id: newId("card"), projectId: from, createdAt: now(), kind: "approval", ask: "access", answer: null,
      title: `Let this project read “${target.name}”?`, detail: "Its conversation status, threads, instructions and memory.",
      action: JSON.stringify({ to: target.id }),
    });
    return { asked: `The user was asked to allow access to ${target.name}. You are told if they do.` };
  }

  // ---- Schedules

  function saveSchedule(input: { projectId: string; id?: string; name: string; cron: string; prompt: string }) {
    const next = nextRun(input.cron, new Date())?.toISOString() ?? null;
    if (!next) throw new Error("That schedule never runs.");
    const { name, cron, prompt } = input;
    if (input.id) return store.patchSchedule(store.schedule(input.id).id, { name, cron, prompt, nextRunAt: next });
    store.change((s) => {
      s.schedules.push({ id: newId("sch"), projectId: input.projectId, name, cron, prompt, enabled: true, createdAt: now(), lastRunAt: null, nextRunAt: next });
    });
  }

  // ---- Start

  /** Catches up with what happened while the plugin was not running. */
  async function recover() {
    const live = store.state.threads.filter((t) => !t.resolvedAt);
    for (const item of live) if (!item.agentId && item.status === "starting") failThread(item.id, "Paseo restarted while this thread was starting.");
    await Promise.allSettled(live.map((item) => syncThread(item.id)));
    for (const project of store.state.projects) {
      if (project.coordinatorAgentId) {
        const found = await paseo.agents.ref(project.coordinatorAgentId).refresh().catch(() => null);
        store.patchProject(project.id, { coordinatorBusy: found?.agent.status === "running" });
        if (found && found.agent.status !== "running") await postHeld(project.id);
      }
      void flush(project.id);
    }
    for (const item of store.state.schedules) {
      // A run missed while the host was off is skipped, not run late.
      if (item.enabled && item.nextRunAt && item.nextRunAt < now()) {
        store.patchSchedule(item.id, { nextRunAt: nextRun(item.cron, new Date())?.toISOString() ?? null });
      }
    }
  }

  return {
    files, roster, home, watching, inlineBrief, briefFor, withBrief, ensureCoordinator, tell, flush, note, takeNotes,
    startThread, messageThread, stopThread, deleteThread, rerouteThread, adoptAgent, syncThread,
    coordinatorTurnEnded, threadTurnEnded, notify, tick, recover, postCard, createProject, pauseProject,
    archiveProject, deleteProject, newConversation, startSuggestions, applySetup, answerApproval, addRepo,
    messageProject, readProject, saveSchedule, runSchedule,
    close: () => void (closed = true),
  };
}
export type Engine = ReturnType<typeof createEngine>;

type Outcome =
  | { kind: "completed" }
  | { kind: "failed"; error: { message: string } }
  | { kind: "canceled"; reason: string };
