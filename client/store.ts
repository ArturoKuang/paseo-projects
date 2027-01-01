import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import type { input as ZodInput, ZodType } from "zod";
import type { Project, Snapshot, Thread } from "../shared/model";
import { watch } from "../shared/rpc";
import { handOver, returnAfterFile, takeOver } from "./file-return";

export type Tab = "threads" | "context" | "schedules";
interface View {
  openThread: string | null;
  tab: Tab;
  pane: boolean;
  settings: boolean;
  /** Phones show the open thread in place of the conversation, after a notification about it. */
  threadOnly: boolean;
}
interface State {
  data: Snapshot | null;
  error: string | null;
  views: Record<string, View>;
  paneWidth: number;
  creating: boolean;
}

const FIRST_VIEW: View = { openThread: null, tab: "threads", pane: true, settings: false, threadOnly: false };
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

/**
 * Tells the host something whose outcome does not matter. When the plugin stops or reloads, its open
 * screens close after it, and an error in one of them then would take the whole app down.
 */
export function inform<Input extends ZodType, Output extends ZodType>(contract: PluginRpcContract<Input, Output>, input: ZodInput<Input>) {
  if (host) void host.rpc(contract, input as never).catch(() => {});
}

/** An error in words for the user, without the request details that Paseo adds around it. */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.replace(/^Request failed:\s*/, "").replace(/\s+requestType=\S+(\s+code=\S+)?$/, "") || "Something went wrong.";
}

export function connect(client: PluginClientContext) {
  host = client;
  const stop = client.subscribe(watch, {}, (data) => setState({ data, error: null }), {
    onClosed: ({ error }) => setState({ error: error ? errorText(error) : null }),
  });
  stop.ready.catch((error: Error) => setState({ error: errorText(error) }));
  const place = takeOver();
  if (place) returnAfterFile(place, client.workspaceLayout(place.workspaceId), onPluginScreen, reopen);
  return () => {
    handOver();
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

/** This plugin's open screen, null while one of Paseo's own is open, or undefined when unknown. */
let current: PluginSidebarItemProps["currentScreen"] | undefined;
const onScreenChange = new Set<() => void>();
export function setCurrentScreen(screen: typeof current) {
  current = screen;
  for (const listener of onScreenChange) listener();
}
export function watchScreen(listener: () => void) {
  onScreenChange.add(listener);
  return () => void onScreenChange.delete(listener);
}
export const isCovered = () => current === null;

/** Calls `listener` when one of this plugin's screens opens. */
export const onPluginScreen = (listener: () => void) => watchScreen(() => void (current && listener()));

/**
 * Opens a conversation again after Paseo left it for a file. That took every screen of this plugin off
 * the history, so the one that Back leads to goes on first.
 */
export function reopen({ projectId, threadId }: { projectId: string; threadId?: string }) {
  if (!host) return;
  setView(projectId, { settings: false, threadOnly: false });
  if (!threadId) host.openScreen({ screenId: "projects" });
  host.openScreen({ screenId: "project", params: { projectId } });
  if (threadId) host.openScreen({ screenId: "thread", params: { projectId, threadId } });
}

function openProjectScreen(projectId: string, compact: boolean) {
  // Opening a screen always adds one to the history, even the same one. Phones need that to close the sidebar.
  if (!compact && current?.screenId === "project" && current.params.projectId === projectId) return;
  app().openScreen({ screenId: "project", params: { projectId } });
}

/** Opens a project on its conversation, from anywhere in the app. */
export function showProject(projectId: string, compact: boolean) {
  setView(projectId, { settings: false, threadOnly: false });
  openProjectScreen(projectId, compact);
}

/** Opens a project's settings: a screen of their own on phones, so Back returns to the conversation. */
export function showSettings(projectId: string, compact: boolean) {
  if (compact) return app().openScreen({ screenId: "settings", params: { projectId } });
  setView(projectId, { settings: true });
  openProjectScreen(projectId, compact);
}

/** Shows a thread in its project's Overview pane, or on a screen of its own on phones. */
export function showThread(item: Pick<Thread, "id" | "projectId">, compact: boolean) {
  setView(item.projectId, { openThread: item.id, pane: true, settings: false, threadOnly: false });
  if (!compact) openProjectScreen(item.projectId, compact);
  else app().openScreen({ screenId: "thread", params: { projectId: item.projectId, threadId: item.id } });
}
