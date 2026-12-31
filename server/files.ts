import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ContextFile } from "../shared/model";

const MAX_FILE_BYTES = 480 * 1024 * 1024;
const MAX_FILES = 1000;
const PREVIEW_BYTES = 200_000;
const SKIP = new Set(["node_modules", ".git"]);
export const MEMORY_INDEX = "MEMORY.md";

export function expandHome(input: string): string {
  const trimmed = input.trim();
  return path.resolve(trimmed === "~" || trimmed.startsWith("~/") ? path.join(os.homedir(), trimmed.slice(1)) : trimmed);
}

/** Resolves a name inside `root`, refusing anything that leaves it. */
export function inside(root: string, name: string): string {
  const target = path.resolve(root, name);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Path leaves the project: ${name}`);
  return target;
}

/** A project's memory notes and context files, stored in the plugin's own folder. */
export function createFiles(dir: (projectId: string) => string) {
  const memoryDir = (id: string) => path.join(dir(id), "memory");
  const contextDir = (id: string) => path.join(dir(id), "context");
  const producedDir = (id: string) => path.join(contextDir(id), "from-threads");

  function memoryPath(id: string, name: string): string {
    const file = name.endsWith(".md") ? name : `${name}.md`;
    if (!/^[\w][\w .-]*\.md$/.test(file)) throw new Error(`Use a plain file name such as decisions.md, not ${name}`);
    return path.join(memoryDir(id), file);
  }

  async function prepare(id: string) {
    await mkdir(memoryDir(id), { recursive: true });
    await mkdir(producedDir(id), { recursive: true });
    await writeFile(path.join(memoryDir(id), MEMORY_INDEX), "", { flag: "a" });
  }

  async function listMemory(id: string) {
    const names = await readdir(memoryDir(id)).catch(() => [] as string[]);
    const files = await Promise.all(
      names
        .filter((name) => name.endsWith(".md"))
        .map(async (name) => {
          const file = path.join(memoryDir(id), name);
          const [text, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
          return { name, text, modifiedAt: info.mtime.toISOString() };
        }),
    );
    return files.sort((a, b) => Number(b.name === MEMORY_INDEX) - Number(a.name === MEMORY_INDEX) || a.name.localeCompare(b.name));
  }

  async function readMemory(id: string, name: string) {
    return readFile(memoryPath(id, name), "utf8");
  }
  /** With `base`, the `modifiedAt` an edit started from, refuses to replace a newer text. */
  async function saveMemory(id: string, name: string, text: string, base?: string) {
    await prepare(id);
    const file = memoryPath(id, name);
    if (base !== undefined && (await stat(file)).mtime.toISOString() !== base) {
      throw new Error("This note changed while you were editing. Copy your text, discard the edit to see the new version, then save again.");
    }
    await writeFile(file, text.endsWith("\n") || text === "" ? text : `${text}\n`);
  }
  /** The last change to each project's memory. An agent can save several notes at once, and all share the index. */
  const changes = new Map<string, Promise<unknown>>();
  function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (changes.get(id) ?? Promise.resolve()).then(work, work);
    changes.set(id, next);
    return next;
  }

  /** Adds or replaces a note and its line in the index, so new threads learn that it exists. */
  async function remember(id: string, name: string, text: string, hook: string) {
    const file = path.basename(memoryPath(id, name));
    if (file === MEMORY_INDEX) return saveMemory(id, MEMORY_INDEX, text);
    await saveMemory(id, file, text);
    const index = await readMemory(id, MEMORY_INDEX);
    const lines = index.split("\n").filter((line) => line.trim() && !line.includes(`](${file})`));
    lines.push(`- [${file.replace(/\.md$/, "")}](${file}): ${hook.replace(/\s+/g, " ").trim()}`);
    await saveMemory(id, MEMORY_INDEX, lines.join("\n"));
  }
  async function forget(id: string, name: string) {
    const file = path.basename(memoryPath(id, name));
    if (file === MEMORY_INDEX) throw new Error("MEMORY.md is the index and cannot be deleted.");
    await rm(memoryPath(id, file));
    const index = await readMemory(id, MEMORY_INDEX);
    await saveMemory(id, MEMORY_INDEX, index.split("\n").filter((line) => !line.includes(`](${file})`)).join("\n"));
  }

  async function listContext(id: string): Promise<ContextFile[]> {
    const root = contextDir(id);
    async function read(folder: string, source: ContextFile["source"]) {
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      return Promise.all(
        entries
          .filter((entry) => !entry.name.startsWith(".") && path.join(folder, entry.name) !== producedDir(id))
          .map(async (entry) => {
            const file = path.join(folder, entry.name);
            const info = await stat(file);
            return {
              path: path.relative(root, file),
              name: entry.name,
              size: info.size,
              modifiedAt: info.mtime.toISOString(),
              source,
              folder: entry.isDirectory(),
            };
          }),
      );
    }
    const files = (await Promise.all([read(root, "you"), read(producedDir(id), "thread")])).flat();
    return files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  /** Copies a file or folder in. Adding the same name again replaces the copy. */
  async function copyIn(id: string, source: string, target: string) {
    const info = await stat(source).catch(() => null);
    if (!info) throw new Error(`Nothing found at ${source}`);
    if (info.isFile() && info.size > MAX_FILE_BYTES) throw new Error("A file can be up to 480 MB.");
    if (info.isDirectory()) {
      let count = 0;
      const queue = [source];
      for (let folder = queue.pop(); folder; folder = queue.pop()) {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
          if (entry.isDirectory()) queue.push(path.join(folder, entry.name));
          else count += 1;
          if (count > MAX_FILES) throw new Error(`A folder can hold up to ${MAX_FILES} files. Add it as a repository instead.`);
        }
      }
    }
    await mkdir(target, { recursive: true });
    const destination = path.join(target, path.basename(source));
    await rm(destination, { recursive: true, force: true });
    await cp(source, destination, {
      recursive: true,
      filter: (from) => from === source || (!path.basename(from).startsWith(".") && !SKIP.has(path.basename(from))),
    });
    return destination;
  }

  return {
    prepare,
    memoryDir,
    contextDir,
    listMemory,
    readMemory,
    saveMemory: (...input: Parameters<typeof saveMemory>) => inTurn(input[0], () => saveMemory(...input)),
    remember: (...input: Parameters<typeof remember>) => inTurn(input[0], () => remember(...input)),
    forget: (...input: Parameters<typeof forget>) => inTurn(input[0], () => forget(...input)),
    listContext,
    async addPath(id: string, source: string) {
      await prepare(id);
      return copyIn(id, expandHome(source), contextDir(id));
    },
    async addProduced(id: string, source: string) {
      await prepare(id);
      return copyIn(id, source, producedDir(id));
    },
    async upload(id: string, name: string, base64: string) {
      await prepare(id);
      const safe = path.basename(name).replace(/^\.+/, "");
      if (!safe) throw new Error("The file needs a name.");
      await writeFile(path.join(contextDir(id), safe), Buffer.from(base64, "base64"));
    },
    async removeContext(id: string, name: string) {
      const target = inside(contextDir(id), name);
      if (target === contextDir(id) || target === producedDir(id)) throw new Error("Choose a file to remove.");
      await rm(target, { recursive: true });
    },
    async readContext(id: string, name: string) {
      const target = inside(contextDir(id), name);
      const info = await stat(target);
      if (info.isDirectory()) return { text: (await readdir(target)).join("\n"), truncated: false };
      const data = await readFile(target);
      const head = data.subarray(0, PREVIEW_BYTES);
      if (head.includes(0)) return { text: null, truncated: false };
      return { text: head.toString("utf8"), truncated: data.length > PREVIEW_BYTES };
    },
    async removeAll(id: string) {
      // Something may still be writing here, for example a move that has just been cut short.
      await rm(dir(id), { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export type Files = ReturnType<typeof createFiles>;
