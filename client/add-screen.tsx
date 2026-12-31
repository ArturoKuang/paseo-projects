import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { adoptAgent, sendToProject } from "../shared/rpc";
import { app, setState, useProjects } from "./store";
import { Button, Empty, Label, Press, ProjectMark, Themed, useCall, useUi } from "./ui";

/** Picks the project that an existing chat moves into, or that a message goes to. */
export function AddScreen({ theme, layout, params }: PluginScreenProps) {
  return <Themed theme={theme} compact={layout.compact}><Pick agentId={params.agentId} title={params.title} text={params.text} /></Themed>;
}

function Pick({ agentId, title, text }: { agentId?: string; title?: string; text?: string }) {
  const projects = useProjects().filter((item) => !item.archivedAt);
  const call = useCall();
  const { colors, compact } = useUi();
  const [busy, setBusy] = useState(false);
  async function choose(projectId: string) {
    setBusy(true);
    const result = agentId ? await call(adoptAgent, { projectId, agentId }, "Moved into the project") : await call(sendToProject, { projectId, text: text ?? "" }, "Sent");
    setBusy(false);
    if (result) app().openScreen({ screenId: "project", params: { projectId } });
  }
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: compact ? 14 : 28, alignItems: "center" }}>
      <View style={{ width: "100%", maxWidth: 560, gap: 6 }}>
        <Label tone="muted" style={{ marginBottom: 8 }}>{agentId ? `“${title || "This chat"}” becomes a thread of the project you choose. It keeps its history and folder.` : `Send to a project: “${text}”`}</Label>
        {projects.map((item) => (
          <Press key={item.id} label={item.name} disabled={busy} onPress={() => void choose(item.id)} style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 10 }}>
            <ProjectMark icon={item.icon} color={item.color} size={18} />
            <View style={{ flex: 1 }}><Label bold>{item.name}</Label>{item.goal ? <Label tone="muted" size="small" lines={1}>{item.goal}</Label> : null}</View>
          </Press>
        ))}
        {projects.length === 0 ? <Empty icon="Layers" title="No projects yet" body="Create a project first."><Button title="New project" primary onPress={() => { app().openScreen({ screenId: "projects" }); setState({ creating: true }); }} /></Empty> : null}
      </View>
    </ScrollView>
  );
}
