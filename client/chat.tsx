import { useAgent, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { AgentChat, type AgentChatProps } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { returnAfterFile } from "./file-return";
import { onPluginScreen, reopen } from "./store";

/** A conversation of a project, or of one of its threads, that the user comes back to after a look at a file. */
export function Chat({ agentId, composer, projectId, threadId }: Pick<AgentChatProps, "agentId" | "composer"> & { projectId: string; threadId?: string }) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const layout = useWorkspaceLayout(workspaceId ?? "");
  useEffect(() => () => {
    if (workspaceId) returnAfterFile({ projectId, threadId, workspaceId }, layout, onPluginScreen, reopen);
  }, [layout, projectId, threadId, workspaceId]);
  return <AgentChat agentId={agentId} composer={composer} />;
}
