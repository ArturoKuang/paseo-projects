import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import type { Project, Snapshot, Thread } from "../shared/model";
import { watch } from "../shared/rpc";

export type Tab = "threads" | "context" | "schedules";
interface View {
  openThread: string | null;
  tab: Tab;
  pane: boolean;
  settings: boolean;
}
interface State {
  data: Snapshot | null;
  error: string | null;
  views: Record<string, View>;
  paneWidth: number;
  creating: boolean;
}

const FIRST_VIEW: View = { openThread: null, tab: "threads", pane: true, settings: false };
let state: State = { data: null, error: null, views: {}, paneWidth: 400, creating: false };
let host: PluginClientContext | null = null;
const listeners = new Set<() => void>();

export function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Selects from the live state. The selector must return a stored value, not build a new one. */
export function useStore<T>(select: (value: State) => T): T {
  const read = () => select(state);
  return useSyncExternalStore(subscribe, read, read);
}

export function app(): PluginClientContext {
  if (!host) throw new Error("Projects is not running on this host.");
  return host;
}

export function connect(client: PluginClientContext) {
  host = client;
  const stop = client.subscribe(watch, {}, (data) => setState({ data, error: null }), {
    onClosed: ({ error }) => setState({ error: error?.message ?? null }),
  });
  stop.ready.catch((error: Error) => setState({ error: error.message }));
  return () => {
    stop();
    host = null;
  };
}

const NO_PROJECTS: Project[] = [];
const NO_THREADS: Thread[] = [];
export const useProjects = () => useStore((s) => s.data?.projects ?? NO_PROJECTS);
export const useProject = (id: string) => useStore((s) => s.data?.projects.find((p) => p.id === id) ?? null);
export const useThreads = () => useStore((s) => s.data?.threads ?? NO_THREADS);
export const useThread = (id: string | null) => useStore((s) => s.data?.threads.find((t) => t.id === id) ?? null);
export const useCard = (id: string) => useStore((s) => s.data?.cards.find((c) => c.id === id) ?? null);
export const useView = (projectId: string) => useStore((s) => s.views[projectId] ?? FIRST_VIEW);
export const projectName = (id: string) => state.data?.projects.find((p) => p.id === id)?.name ?? null;

export function setView(projectId: string, patch: Partial<View>) {
  setState({ views: { ...state.views, [projectId]: { ...(state.views[projectId] ?? FIRST_VIEW), ...patch } } });
}

/** Shows a thread in its project's Overview pane, from anywhere in the app. */
export function showThread(item: Pick<Thread, "id" | "projectId">, compact: boolean) {
  setView(item.projectId, { openThread: item.id, pane: true, settings: false });
  if (!compact) app().openScreen({ screenId: "project", params: { projectId: item.projectId } });
  else app().openScreen({ screenId: "thread", params: { projectId: item.projectId, threadId: item.id } });
}
