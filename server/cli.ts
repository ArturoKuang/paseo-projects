import { access, constants } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execCommand } from "@getpaseo/plugin/server";

async function findCli(): Promise<string> {
  const folders = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.PASEO_CLI,
    ...[...folders, path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"].map((folder) =>
      path.join(folder, "paseo"),
    ),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
  }
  throw new Error("The paseo command was not found on this host, so the agent cannot be interrupted.");
}

let cli: Promise<string> | null = null;

/** Interrupts an agent's turn. The plugin SDK has no call for this, so it goes through the CLI. */
export async function stopAgent(home: string, agentId: string): Promise<void> {
  cli ??= findCli();
  cli.catch(() => (cli = null));
  await execCommand(await cli, ["stop", agentId, "--home", home, "--json"], { timeout: 30_000 });
}
