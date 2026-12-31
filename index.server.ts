import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createEngine, type Role } from "./server/engine";
import { openStore } from "./server/store";
import { createTools } from "./server/tools";
import { ROLE_KEY } from "./shared/model";
import * as rpc from "./shared/rpc";

const TICK_MS = 20_000;
const ok = { ok: true } as const;

export default async function contribute(server: PluginServerContext) {
  const store = await openStore(server.dataDir);
  const engine = createEngine(server, store);
  const toolsFor = createTools(engine, store);
  const toolNames = new Map<string, Set<string>>();

  /** The project role stored on an agent, if its project still exists. */
  function roleOf(metadata: Readonly<Record<string, unknown>>): Role | null {
    const role = metadata[ROLE_KEY] as Role | undefined;
    if (!role || !store.state.projects.some((p) => p.id === role.projectId)) return null;
    if (role.role === "thread" && !store.state.threads.some((t) => t.id === role.threadId)) return null;
    return role;
  }
  const threadOf = (agentId: string) => store.state.threads.find((t) => t.agentId === agentId);
  const projectOf = (agentId: string) => store.state.projects.find((p) => p.coordinatorAgentId === agentId);

  server.addHook("agent.open.before", async ({ request }) => {
    const role = roleOf(request.metadata);
    if (!role || request.purpose === "history") return;
    const brief = await engine.briefFor(role, request.agentId);
    const tools = toolsFor(role);
    toolNames.set(request.agentId, new Set(tools.map((tool) => tool.name)));
    const { capabilities } = request;
    if (!capabilities.appendSystemPrompt) {
      engine.ignoresBrief.add(request.agentId);
      if (request.reason === "create") engine.inlineBrief.set(request.agentId, brief);
    }
    return {
      ...request,
      ...(capabilities.appendSystemPrompt
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), brief] }
        : {}),
      ...(capabilities.tools ? { tools: [...request.tools, ...tools] } : {}),
    };
  });

  server.addHook("agent.permission.before", async ({ agent, request }) => {
    const names = toolNames.get(agent.id);
    // The project's own tools ask the user themselves where it matters.
    const called = request.mcp ? request.mcp.server === "paseo" && request.mcp.tool : /^(?:mcp__)?paseo(?:__|[./:_-])(\w+)$/.exec(request.name)?.[1];
    if (called && names?.has(called)) return { type: "allow" };
    // The helper that completes the memory works unseen, so nobody could answer it.
    if (roleOf(agent.metadata)?.role === "notes") return { type: "deny", message: "Only the memory tools are available to you." };
    const item = threadOf(agent.id);
    const project = item ? store.project(item.projectId) : projectOf(agent.id);
    if (!project) return;
    if (item) store.patchThread(item.id, { status: "waiting" });
    void engine.notify(project, {
      title: `${item?.title ?? project.name} needs you`,
      body: request.title ?? request.description ?? "Open the thread to answer.",
      threadId: item?.id,
      key: `permission:${request.id}`,
    });
  });
  server.addHook("agent.permission.after", async ({ agent }) => {
    const item = threadOf(agent.id);
    if (item) await engine.syncThread(item.id);
  });
  server.addHook("agent.turn.before", async ({ agent }) => {
    const item = threadOf(agent.id);
    const time = new Date().toISOString();
    if (item) store.patchThread(item.id, { status: "working", error: null, resolvedAt: null, resumeAt: null, activeAt: time });
    const project = projectOf(agent.id);
    if (!project) return;
    engine.turnStarted(agent.id);
    store.patchProject(project.id, { coordinatorBusy: true, coordinatorResumeAt: null });
  });
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }) => {
    const item = threadOf(agent.id);
    if (item) await engine.threadTurnEnded(item, turnId, outcome);
    const project = projectOf(agent.id);
    if (project) await engine.coordinatorTurnEnded(project, turnId, outcome);
    const role = roleOf(agent.metadata);
    if (role?.role === "notes") await engine.notesTurnEnded(role.projectId, agent.id, outcome);
  });
  server.addHook("agent.archive.after", async ({ agent }) => {
    const item = threadOf(agent.id);
    if (item) store.patchThread(item.id, { status: "idle", resolvedAt: item.resolvedAt ?? new Date().toISOString() });
    // `/clear` in the message box archives the conversation. The next message starts a new one.
    const project = projectOf(agent.id);
    if (!project) return;
    engine.leaveCoordinator(project.id);
    await engine.keepConversation(project.id, agent.id, true);
  });
  // Messages from the user's own message boxes stop here too, so a paused or archived project stays still.
  server.addHook("agent.message.before", async ({ request }) => {
    const item = threadOf(request.agent.id);
    const project = item ? store.project(item.projectId) : projectOf(request.agent.id);
    if (project?.archivedAt) return { type: "deny", message: `${project.name} is archived. Unarchive it to send messages.` };
    if (project?.paused) return { type: "deny", message: `${project.name} is paused. Resume it to send messages.` };
    // An app that has not heard of the move yet still shows the earlier agent, which would answer out of the project's sight.
    if (engine.leaving.has(request.agent.id)) return { type: "deny", message: "This conversation is moving to a fresh session. Send your message again." };
    const movedTo = store.state.former[request.agent.id];
    if (movedTo) {
      if (engine.outgoing.has(request.text) || request.source === "agent" || !request.text.trim()) return { type: "deny", message: "This conversation moved to a fresh session. Open the project to go on." };
      engine.tell(movedTo, request.text);
      return { type: "deny", message: "This conversation moved to a fresh session. Your message was passed on to it, without attachments." };
    }
    if (project && !item) engine.messageArrived(request.agent.id);
  });

  server.handle(rpc.watch, (_input, { push }) => {
    void push(store.view());
    return store.subscribe((value) => void push(value));
  });
  server.handle(rpc.createProject, (input) => engine.createProject(input));
  server.handle(rpc.updateProject, ({ projectId, patch }) => {
    store.project(projectId);
    store.patchProject(projectId, patch);
    if (patch.allowMessages === false) store.patchProject(projectId, { trustedPeers: [] });
    return ok;
  });
  server.handle(rpc.openProject, async ({ projectId }) => ({ agentId: await engine.openConversation(projectId) }));
  server.handle(rpc.projectAction, async ({ projectId, action }) => {
    store.project(projectId);
    if (action === "pause") await engine.pauseProject(projectId);
    else if (action === "resume") {
      store.patchProject(projectId, { paused: false });
      void engine.flush(projectId);
    } else if (action === "archive") await engine.archiveProject(projectId);
    else if (action === "unarchive") store.patchProject(projectId, { archivedAt: null });
    else if (action === "delete") await engine.deleteProject(projectId);
    else if (action === "new_conversation") await engine.newConversation(projectId);
    else {
      await server.paseo.agents.ref(await engine.ensureCoordinator(projectId)).reload();
      store.patchProject(projectId, { coordinatorBusy: false });
      void engine.flush(projectId);
    }
    return ok;
  });
  server.handle(rpc.markSeen, ({ projectId, threadId, viewer, left }) => {
    const project = store.project(projectId);
    if (left) {
      engine.watching.delete(viewer);
      return ok;
    }
    // Apps that closed without a word would pile up here.
    for (const [key, seen] of engine.watching) if (Date.now() - seen.at > 3600_000) engine.watching.delete(key);
    engine.watching.set(viewer, { id: threadId ?? projectId, at: Date.now() });
    if (!threadId && (!project.lastSeenAt || (project.lastPostAt && project.lastPostAt > project.lastSeenAt))) {
      store.patchProject(projectId, { lastSeenAt: new Date().toISOString() });
    }
    return ok;
  });
  server.handle(rpc.saveDraft, ({ projectId, agentId, text }) => (engine.saveDraft(store.project(projectId).id, agentId, text), ok));
  server.handle(rpc.takeDraft, ({ projectId, agentId }) => ({ text: engine.takeDraft(projectId, agentId) }));
  server.handle(rpc.readHistory, ({ projectId, upTo, before }) => engine.readHistory(store.project(projectId).id, upTo, before));
  server.handle(rpc.sendToProject, ({ projectId, text }) => {
    store.project(projectId);
    engine.tell(projectId, text);
    return ok;
  });

  server.handle(rpc.threadAction, async ({ threadId, action }) => {
    const item = store.thread(threadId);
    if (action === "stop") await engine.stopThread(threadId);
    else if (action === "resolve") store.patchThread(threadId, { resolvedAt: new Date().toISOString() });
    else if (action === "reopen") store.patchThread(threadId, { resolvedAt: null, activeAt: new Date().toISOString() });
    else if (action === "delete") await engine.deleteThread(threadId);
    else if (action === "watch_pr" || action === "unwatch_pr") store.patchThread(threadId, { watchPr: action === "watch_pr" });
    else if (item.agentId) await engine.messageThread(threadId, "Try again from where you stopped.", { report: true });
    else await engine.rerouteThread(threadId, `${item.provider}/${item.model}`);
    return ok;
  });
  server.handle(rpc.renameThread, async ({ threadId, title }) => {
    const item = store.thread(threadId);
    store.patchThread(threadId, { title });
    if (item.workspaceId) await server.paseo.workspaces.ref(item.workspaceId).setTitle(title).catch(() => {});
    return ok;
  });
  server.handle(rpc.rerouteThread, async ({ threadId, agent }) => {
    const started = await engine.rerouteThread(threadId, agent);
    engine.note(started.projectId, `The user moved "${started.title}" to ${started.provider}/${started.model} as thread ${started.id}.`);
    return { threadId: started.id };
  });
  server.handle(rpc.adoptAgent, async ({ projectId, agentId }) => ({ threadId: (await engine.adoptAgent(projectId, agentId)).id }));

  server.handle(rpc.startSuggestions, async ({ cardId, itemIds }) => (await engine.startSuggestions(cardId, itemIds), ok));
  server.handle(rpc.applySetup, async ({ cardId, itemIds }) => (await engine.applySetup(cardId, itemIds), ok));
  server.handle(rpc.answerApproval, async ({ cardId, answer }) => (await engine.answerApproval(cardId, answer), ok));

  server.handle(rpc.saveSchedule, ({ scheduleId, ...input }) => (engine.saveSchedule({ ...input, id: scheduleId }), ok));
  server.handle(rpc.scheduleAction, async ({ scheduleId, action }) => {
    const item = store.schedule(scheduleId);
    if (action === "run") await engine.runSchedule(item);
    else if (action === "delete") store.change((s) => void (s.schedules = s.schedules.filter((x) => x.id !== scheduleId)));
    else if (action === "disable") store.patchSchedule(scheduleId, { enabled: false });
    else {
      store.patchSchedule(scheduleId, { enabled: true });
      engine.saveSchedule(item);
    }
    return ok;
  });

  const { files } = engine;
  server.handle(rpc.listContext, async ({ projectId }) => ({ files: await files.listContext(projectId), root: files.contextDir(projectId) }));
  server.handle(rpc.addContextPath, async ({ projectId, path }) => (await files.addPath(store.project(projectId).id, path), ok));
  server.handle(rpc.uploadContext, async ({ projectId, name, base64 }) => (await files.upload(store.project(projectId).id, name, base64), ok));
  server.handle(rpc.removeContext, async ({ projectId, path }) => (await files.removeContext(store.project(projectId).id, path), ok));
  server.handle(rpc.readContext, ({ projectId, path }) => files.readContext(store.project(projectId).id, path));
  server.handle(rpc.listMemory, async ({ projectId }) => ({ files: await files.listMemory(projectId) }));
  server.handle(rpc.saveMemory, async ({ projectId, name, text, base }) => (await files.saveMemory(store.project(projectId).id, name, text, base), ok));
  server.handle(rpc.deleteMemory, async ({ projectId, name }) => (await files.forget(store.project(projectId).id, name), ok));
  server.handle(rpc.getRoster, async ({ projectId }) => ({
    agents: await engine.roster.list(projectId ? store.project(projectId) : null),
  }));

  // Not awaited: the daemon is still starting its plugins and may not answer yet.
  void engine.recover().catch((error) => console.error("Recovery failed", error));
  const timer = setInterval(() => void engine.tick(), TICK_MS);
  return async () => {
    clearInterval(timer);
    engine.close();
    await store.close();
  };
}
