import { type PluginScreenProps, useProjects as usePaseoProjects, usePaseo } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { attentionOf, groupOf, type Project, type Repo } from "../shared/model";
import { createProject, projectAction, uploadContext } from "../shared/rpc";
import { app, setState, useProjects, useStore, useThreads } from "./store";
import { ago, Button, Dialog, Empty, Field, IconButton, Label, Loader, Menu, Press, ProjectMark, Themed, useCall, useUi } from "./ui";
import { canPickFiles, pickFiles, toBase64 } from "./web";

const MAX_UPLOAD = 60 * 1024 * 1024;
type Upload = Awaited<ReturnType<typeof pickFiles>>[number];

/** Paseo's own registered projects: the folders the user already works in. */
export function useKnownRepos(): Repo[] {
  const paseo = usePaseo();
  // A mounted collection keeps this list current when the user adds a project elsewhere.
  const refs = usePaseoProjects();
  const query = useQuery({
    queryKey: ["projects-known-repos", refs.length],
    queryFn: async () => (await paseo.projects.list()).projects
      // The plugin's own folder is registered in Paseo too, but it is not a place to work.
      .filter((item) => !item.projectRootPath.endsWith("/plugin-data/projects/Projects"))
      .map((item) => ({ path: item.projectRootPath, name: item.projectDisplayName })),
  });
  return query.data ?? [];
}

export function RepoList({ value, onChange }: { value: readonly Repo[]; onChange(repos: Repo[]): void }) {
  const known = useKnownRepos();
  const { colors } = useUi();
  const [path, setPath] = useState<string | null>(null);
  const add = (item: Repo) => {
    if (!value.some((repo) => repo.path === item.path)) onChange([...value, item]);
  };
  function addPath() {
    const folder = path?.trim().replace(/\/+$/, "");
    if (folder) add({ path: folder, name: folder.split("/").at(-1) ?? folder });
    setPath(null);
  }
  return (
    <View style={{ gap: 6 }}>
      {value.map((item) => (
        <View key={item.path} style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingLeft: 10, paddingVertical: 3 }}>
          <Icon name="GitBranch" size={14} color={colors.foregroundMuted} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label lines={1}>{item.name}</Label>
            <Label tone="muted" size="small" lines={1}>{item.path}</Label>
          </View>
          <IconButton name="X" label={`Remove ${item.name}`} onPress={() => onChange(value.filter((repo) => repo.path !== item.path))} />
        </View>
      ))}
      {path === null ? (
        <View style={{ alignItems: "flex-start" }}>
          <Menu label="Add a repository" items={() => [
            ...known.filter((item) => !value.some((repo) => repo.path === item.path)).map((item) => ({ label: item.name, hint: item.path, icon: "GitBranch", onPress: () => add(item) })),
            { label: "Another folder…", icon: "FolderOpen", onPress: () => setPath("") },
          ]}>
            {(open) => <Button icon="Plus" title="Add repository" onPress={open} />}
          </Menu>
        </View>
      ) : (
        <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
          <View style={{ flex: 1 }}><Field value={path} onChange={setPath} placeholder="/path/to/folder" autoFocus onSubmit={addPath} /></View>
          <Button title="Add" onPress={addPath} />
        </View>
      )}
    </View>
  );
}

function NewProject() {
  const open = useStore((s) => s.creating);
  return (
    <Dialog title="New project" open={open} onClose={() => setState({ creating: false })}><NewProjectForm /></Dialog>
  );
}

function NewProjectForm() {
  const call = useCall();
  const { colors } = useUi();
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [repos, setRepos] = useState<Repo[]>([]);
  const [paths, setPaths] = useState<string[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [typing, setTyping] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!name.trim() || busy) return;
    setBusy(true);
    const result = await call(createProject, { name, goal, repos, paths });
    if (result) {
      for (const file of uploads) await call(uploadContext, { projectId: result.projectId, name: file.name, base64: await toBase64(file) });
      setState({ creating: false });
      app().openScreen({ screenId: "project", params: { projectId: result.projectId } });
    }
    setBusy(false);
  }
  const files = [...paths.map((path) => ({ key: path, label: path })), ...uploads.map((file) => ({ key: `up:${file.name}`, label: file.name }))];
  return (
    <View style={{ gap: 18 }}>
      <Field label="Name" value={name} onChange={setName} placeholder="Payments API" autoFocus onSubmit={() => void submit()} />
      <Field label="What do you want to work on?" value={goal} onChange={setGoal} lines={2} placeholder="Hold p95 latency under 200 ms" />
      <View style={{ gap: 6 }}>
        <Label bold>Context</Label>
        <RepoList value={repos} onChange={setRepos} />
        {files.map((file) => (
          <View key={file.key} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 10 }}>
            <Icon name="FileText" size={14} color={colors.foregroundMuted} />
            <Label lines={1} style={{ flex: 1 }}>{file.label}</Label>
            <IconButton name="X" label={`Remove ${file.label}`} onPress={() => {
              setPaths(paths.filter((path) => path !== file.key));
              setUploads(uploads.filter((item) => `up:${item.name}` !== file.key));
            }} />
          </View>
        ))}
        {typing === null ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {canPickFiles ? <Button icon="Paperclip" title="Add files" onPress={() => void pickFiles().then((picked) => setUploads([...uploads, ...picked.filter((file) => file.size <= MAX_UPLOAD)]))} /> : null}
            <Button icon="FolderOpen" title="Add from this host" onPress={() => setTyping("")} />
          </View>
        ) : (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}><Field value={typing} onChange={setTyping} placeholder="Path of a file or folder" autoFocus /></View>
            <Button title="Add" onPress={() => {
              if (typing.trim()) setPaths([...paths, typing.trim()]);
              setTyping(null);
            }} />
          </View>
        )}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button title="Create project" primary busy={busy} disabled={!name.trim()} onPress={() => void submit()} />
      </View>
    </View>
  );
}

function ProjectRow({ item }: { item: Project }) {
  const threads = useThreads().filter((thread) => thread.projectId === item.id);
  const call = useCall();
  const { colors, compact } = useUi();
  const count = (group: string) => threads.filter((thread) => groupOf(thread) === group).length;
  const facts = [
    count("waiting") ? `${count("waiting")} waiting on you` : "",
    count("review") ? `${count("review")} ready for review` : "",
    count("working") ? `${count("working")} working` : "",
  ].filter(Boolean);
  const attention = attentionOf(item, threads);
  const activity = threads.map((thread) => thread.activeAt).concat(item.lastPostAt ?? item.createdAt).sort().at(-1) ?? item.createdAt;
  return (
    <Press label={`Open ${item.name}`} onPress={() => app().openScreen({ screenId: "project", params: { projectId: item.id } })}
      style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 10 }}>
      <ProjectMark icon={item.icon} color={item.color} size={19} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Label bold lines={1} style={{ flexShrink: 1 }}>{item.name}</Label>
          {attention ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: attention === "waiting" ? colors.statusWarning : colors.accent }} /> : null}
        </View>
        <Label tone="muted" size={compact ? "small" : "base"} lines={1}>{item.paused ? "Paused" : facts.join(", ") || item.goal || "No open threads"}</Label>
      </View>
      {item.archivedAt ? (
        <Button title="Unarchive" onPress={() => void call(projectAction, { projectId: item.id, action: "unarchive" })} />
      ) : (
        <Label tone="muted" size="small">{ago(activity)}</Label>
      )}
    </Press>
  );
}

export function ProjectsScreen({ theme, layout }: PluginScreenProps) {
  return (
    <Themed theme={theme} compact={layout.compact}>
      <Projects />
      <NewProject />
    </Themed>
  );
}

function Projects() {
  const projects = useProjects();
  const loaded = useStore((s) => s.data !== null);
  const error = useStore((s) => s.error);
  const { colors, compact } = useUi();
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  if (!loaded) return <View style={{ flex: 1, backgroundColor: colors.surface0 }}>{error ? <Empty icon="CircleAlert" title="Projects could not load" body={error} /> : <Loader />}</View>;
  const create = () => setState({ creating: true });
  const shown = projects
    .filter((item) => Boolean(item.archivedAt) === archived && item.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (b.lastPostAt ?? b.createdAt).localeCompare(a.lastPostAt ?? a.createdAt));
  const archivedCount = projects.filter((item) => item.archivedAt).length;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: compact ? 12 : 28, alignItems: "center" }}>
      <View style={{ width: "100%", maxWidth: 760, gap: 10 }}>
        {projects.length > 0 ? (
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <View style={{ flex: 1 }}><Field value={query} onChange={setQuery} placeholder="Search projects" /></View>
            <Button icon="Plus" title="New project" primary onPress={create} />
          </View>
        ) : null}
        {shown.map((item) => <ProjectRow key={item.id} item={item} />)}
        {projects.length === 0 ? (
          <Empty icon="Layers" title="Hand off a goal, not a chat" body="Tell a project what you want done. It splits the work into threads, sends each one to the agent that suits it, and tells you what needs you.">
            <View style={{ marginTop: 8 }}><Button icon="Plus" title="New project" primary onPress={create} /></View>
          </Empty>
        ) : shown.length === 0 ? <Empty icon="Search" title={archived ? "No archived projects" : "No projects here"} body={query ? "Try another name." : "Create one, or look in the archive."} /> : null}
        {archivedCount > 0 || archived ? (
          <Press label="Toggle archived projects" onPress={() => setArchived(!archived)} style={{ alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 7 }}>
            <Label tone="muted">{archived ? "Show active projects" : `Show ${archivedCount} archived`}</Label>
          </Press>
        ) : null}
      </View>
    </ScrollView>
  );
}
