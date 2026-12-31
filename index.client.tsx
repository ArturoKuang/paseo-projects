import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AddScreen } from "./client/add-screen";
import { addTimeline } from "./client/cards";
import { HistoryScreen, openThread, OverviewScreen, ProjectScreen, SettingsScreen, ThreadScreen } from "./client/project-screen";
import { ProjectsScreen } from "./client/projects-screen";
import { ProjectsItem } from "./client/sidebar";
import { connect, setState } from "./client/store";

export default function contribute(client: PluginClientContext) {
  const disconnect = connect(client);
  client.addScreen({ id: "projects", title: "Projects", Component: ProjectsScreen });
  client.addScreen({ id: "project", title: "Projects", Component: ProjectScreen });
  client.addScreen({ id: "thread", title: "Thread", Component: ThreadScreen });
  client.addScreen({ id: "overview", title: "Overview", Component: OverviewScreen });
  client.addScreen({ id: "history", title: "Earlier messages", Component: HistoryScreen });
  client.addScreen({ id: "settings", title: "Project settings", Component: SettingsScreen });
  client.addScreen({ id: "add", title: "Move to project", Component: AddScreen });
  client.addSidebarHeaderItem({ id: "projects", title: "Projects", Component: ProjectsItem });
  addTimeline(client);

  client.addCommandCenterItem({ id: "open", title: "Open projects", icon: "Layers", context: "global", onSelect: ({ openScreen }) => openScreen({ screenId: "projects" }) });
  client.addCommandCenterItem({
    id: "new", title: "New project", icon: "Plus", keywords: ["coordinator", "threads"], context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "projects" });
      setState({ creating: true });
    },
  });
  client.addCommandCenterItem({
    id: "move", title: "Move this chat to a project", icon: "FolderInput", context: "agent",
    onSelect: ({ openScreen, agent }) => openScreen({ screenId: "add", params: { agentId: agent.id, title: agent.title ?? "" } }),
  });
  client.addSlashCommand({
    name: "send-to-project", description: "Hand a message to one of your projects", argumentHint: "<message>", context: "workspace",
    onSubmit: ({ openScreen, args }) => openScreen({ screenId: "add", params: { text: args } }),
  });
  client.onNotificationOpen(({ event, openScreen }) => {
    const { projectId, threadId } = event.data ?? {};
    if (typeof projectId !== "string") return;
    if (typeof threadId === "string") openThread(projectId, threadId);
    openScreen({ screenId: "project", params: { projectId, ...(typeof threadId === "string" ? { threadId } : {}) } });
  });
  return disconnect;
}
