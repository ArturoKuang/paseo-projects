import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Card, type Project, type Schedule, type Snapshot, snapshot, type Thread } from "../shared/model";

const stateFile = snapshot.extend({
  /** Messages waiting for a coordinator to be free, by project. */
  outbox: z.record(z.string(), z.array(z.string())).default({}),
  /** Agents that a conversation moved on from, with its project. */
  former: z.record(z.string(), z.string()).default({}),
  /** What the user typed and did not send, by project, with the agent whose message box holds it. */
  drafts: z.record(z.string(), z.object({ agentId: z.string(), text: z.string(), at: z.string() })).default({}),
});
type State = z.infer<typeof stateFile>;

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

/** Project state in one JSON file. Every write goes through `change`, which saves and publishes. */
export async function openStore(dataDir: string) {
  const file = path.join(dataDir, "state.json");
  let state: State = { projects: [], threads: [], schedules: [], cards: [], outbox: {}, former: {}, drafts: {} };
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  // A file that does not parse stops the plugin here, so a later save cannot overwrite it.
  if (text !== null) state = stateFile.parse(JSON.parse(text));

  const listeners = new Set<(value: Snapshot) => void>();
  let publishTimer: NodeJS.Timeout | null = null;
  let saving: Promise<void> = Promise.resolve();

  function view(): Snapshot {
    // Replies can be long and no row shows them; the thread's own chat has the text.
    return {
      projects: state.projects,
      threads: state.threads.map((t) => ({ ...t, lastReply: "", task: t.task.slice(0, 400) })),
      schedules: state.schedules,
      cards: state.cards,
    };
  }

  function save(): Promise<void> {
    saving = saving
      .catch(() => {})
      .then(async () => {
        await mkdir(dataDir, { recursive: true });
        const temporary = `${file}.${process.pid}.tmp`;
        await writeFile(temporary, JSON.stringify(state, null, 1), { mode: 0o600 });
        await rename(temporary, file);
      });
    saving.catch((error) => console.error("Could not save project state", error));
    return saving;
  }

  function change(edit: (draft: State) => void): void {
    edit(state);
    if (publishTimer) return;
    publishTimer = setTimeout(() => {
      publishTimer = null;
      void save();
      const value = view();
      for (const listener of listeners) listener(value);
    }, 40);
  }

  function find<Item extends { id: string }>(items: Item[], id: string, what: string): Item {
    const item = items.find((entry) => entry.id === id);
    if (!item) throw new Error(`${what} not found: ${id}`);
    return item;
  }

  return {
    get state(): Readonly<State> {
      return state;
    },
    view,
    change,
    /** Holds the working folders of agents that have no repository, one level per project. */
    workRoot: path.join(dataDir, "Projects"),
    dir: (projectId: string) => path.join(dataDir, "files", projectId),
    project: (id: string): Project => find(state.projects, id, "Project"),
    thread: (id: string): Thread => find(state.threads, id, "Thread"),
    schedule: (id: string): Schedule => find(state.schedules, id, "Scheduled task"),
    card: (id: string): Card => find(state.cards, id, "Card"),
    threadsOf: (projectId: string) => state.threads.filter((t) => t.projectId === projectId),
    /** Edits one record in place. A record that is gone is left alone. */
    patchProject(id: string, patch: Partial<Project>) {
      change((s) => void Object.assign(s.projects.find((p) => p.id === id) ?? {}, patch));
    },
    patchThread(id: string, patch: Partial<Thread>) {
      change((s) => void Object.assign(s.threads.find((t) => t.id === id) ?? {}, patch));
    },
    patchSchedule(id: string, patch: Partial<Schedule>) {
      change((s) => void Object.assign(s.schedules.find((x) => x.id === id) ?? {}, patch));
    },
    subscribe(listener: (value: Snapshot) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      if (publishTimer) clearTimeout(publishTimer);
      listeners.clear();
      await save();
    },
  };
}
export type Store = Awaited<ReturnType<typeof openStore>>;
