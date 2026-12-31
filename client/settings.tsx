import { useAgent } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Switch, View } from "react-native";
import type { Project, RosterEntry } from "../shared/model";
import { deleteMemory, listMemory, projectAction, saveMemory, updateProject } from "../shared/rpc";
import { AgentPicker, useRoster } from "./agent-picker";
import { RepoList } from "./projects-screen";
import { app, errorText, useThreads } from "./store";
import { AgentIcon, Button, Empty, Field, IconButton, Label, Loader, Page, Press, PROJECT_COLORS, PROJECT_ICONS, ProjectMark, useCall, useUi } from "./ui";

const SECTIONS = [
  ["general", "General", "SlidersHorizontal"], ["agents", "Agents", "Waypoints"], ["environment", "Environment", "Server"],
  ["memory", "Memory", "Brain"], ["usage", "Usage", "ChartLine"], ["advanced", "Advanced", "Wrench"],
] as const;
type Section = (typeof SECTIONS)[number][0];
type Patch = Parameters<ReturnType<typeof useSave>>[0];

function useSave(project: Project) {
  const call = useCall();
  return (patch: Omit<Partial<Project>, "id">) => call(updateProject, { projectId: project.id, patch });
}

/** `onClose` is missing on phones, where Paseo's own header goes back. */
export function Settings({ project, onClose }: { project: Project; onClose?(): void }) {
  const { colors, compact } = useUi();
  const [section, setSection] = useState<Section>("general");
  const nav = SECTIONS.map(([id, title, icon]) => (
    <Press key={id} label={title} active={section === id} onPress={() => setSection(id)} style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7 }}>
      <Icon name={icon} size={15} color={section === id ? colors.foreground : colors.foregroundMuted} />
      <Label tone={section === id ? "default" : "muted"}>{title}</Label>
    </Press>
  ));
  const body = { general: <General project={project} />, agents: <Agents project={project} />, environment: <Environment project={project} />, memory: <Memory project={project} />, usage: <Usage project={project} />, advanced: <Advanced project={project} onClose={onClose} /> }[section];
  return (
    <View style={{ flex: 1 }}>
      {onClose ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, height: 44 }}>
          <IconButton name="ArrowLeft" label="Back to the project" onPress={onClose} />
          <Label bold lines={1}>{project.name} settings</Label>
        </View>
      ) : null}
      <View style={{ flex: 1, flexDirection: compact ? "column" : "row" }}>
        {compact ? <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 10, paddingTop: onClose ? 0 : 6, gap: 2 }}>{nav}</ScrollView> : <View style={{ width: 190, padding: 10, gap: 2 }}>{nav}</View>}
        <Page style={{ padding: compact ? 14 : 24, paddingTop: 10, paddingBottom: 60 }} key={section}>
          <View style={{ maxWidth: 680, width: "100%", gap: 28 }}>{body}</View>
        </Page>
      </View>
    </View>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 2 }}><Label bold>{title}</Label>{hint ? <Label tone="muted" size="small">{hint}</Label> : null}</View>
      {children}
    </View>
  );
}

function Toggle({ title, hint, value, onChange }: { title: string; hint: string; value: boolean; onChange(value: boolean): void }) {
  const { colors } = useUi();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
      <View style={{ flex: 1, gap: 2 }}><Label bold>{title}</Label><Label tone="muted" size="small">{hint}</Label></View>
      <Switch accessibilityLabel={title} value={value} onValueChange={onChange} trackColor={{ true: colors.accent, false: colors.surface2 }} thumbColor={colors.surface0} {...({ activeThumbColor: colors.accentForeground } as object)} />
    </View>
  );
}

function Choice<Value extends string>({ value, options, onChange }: { value: Value; options: readonly (readonly [Value, string])[]; onChange(value: Value): void }) {
  const { colors } = useUi();
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", alignSelf: "flex-start", borderWidth: 1, borderColor: colors.border, borderRadius: 9, padding: 2, gap: 2 }}>
      {options.map(([id, title]) => <Press key={id} label={title} active={id === value} onPress={() => onChange(id)} style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 7 }}><Label tone={id === value ? "default" : "muted"}>{title}</Label></Press>)}
    </View>
  );
}

/**
 * A text setting with its own draft. Save and Discard show only while it differs. `onSave` also gets
 * the `version` that was current when the edit began, so a save can be refused if the text moved on.
 */
function Draft({ label, hint, value, version = "", lines, placeholder, max, mono, onSave }: { label?: string; hint?: string; value: string; version?: string; lines?: number; placeholder?: string; max?: number; mono?: boolean; onSave(value: string, version: string): Promise<unknown> }) {
  const [draft, setDraft] = useState<{ text: string; version: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const text = draft?.text ?? value;
  const over = max !== undefined && text.length > max;
  async function save() {
    setBusy(true);
    if (await onSave(text, draft?.version ?? version)) setDraft(null);
    setBusy(false);
  }
  return (
    <View style={{ gap: 8 }}>
      <Field label={label} value={text} onChange={(next) => setDraft({ text: next, version: draft?.version ?? version })} lines={lines} placeholder={placeholder} mono={mono} hint={over ? `${text.length} of ${max} characters. Shorten it to save.` : hint} />
      {text !== value ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button title="Save changes" primary busy={busy} disabled={over} onPress={() => void save()} />
          <Button title="Discard" onPress={() => setDraft(null)} />
        </View>
      ) : null}
    </View>
  );
}

function General({ project }: { project: Project }) {
  const save = useSave(project);
  const { colors } = useUi();
  const [icons, setIcons] = useState(false);
  return (
    <>
      <View style={{ gap: 10 }}>
        <Draft label="Name" value={project.name} onSave={(name) => (name.trim() ? save({ name: name.trim() }) : Promise.resolve(null))} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Press label="Change icon" active={icons} onPress={() => setIcons(!icons)} style={{ width: 34, height: 34, borderRadius: 8, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" }}><ProjectMark icon={project.icon} color={project.color} size={18} /></Press>
          {Object.entries(PROJECT_COLORS).map(([name, color]) => (
            <Press key={name} label={name} active={project.color === name} onPress={() => void save({ color: name })} style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" }}>
              <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: color }} />
            </Press>
          ))}
        </View>
        {icons ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{PROJECT_ICONS.map((icon) => <Press key={icon} label={icon} active={project.icon === icon} onPress={() => void save({ icon })} style={{ width: 34, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center" }}><ProjectMark icon={icon} color={project.color} size={17} /></Press>)}</View> : null}
      </View>
      <Draft label="Project instructions" lines={7} max={16_000} value={project.instructions} placeholder="Standing rules for every new thread, such as “run the full test suite before opening a pull request”." hint="Every new thread gets these. The conversation gets them when it restarts." onSave={(instructions) => save({ instructions })} />
      <Toggle title="Continue threads automatically when usage limits reset" hint="Threads and the conversation pick up where they stopped." value={project.continueAfterLimit} onChange={(continueAfterLimit) => void save({ continueAfterLimit })} />
      <Toggle title="Let other projects read this project" hint="Their conversation can see its threads, instructions and memory without asking." value={project.allowAccess} onChange={(allowAccess) => void save({ allowAccess })} />
      <Toggle title="Let this project and other projects message each other" hint="You approve the first message. Turning this off clears every “Always allow”." value={project.allowMessages} onChange={(allowMessages) => void save({ allowMessages })} />
    </>
  );
}

function Agents({ project }: { project: Project }) {
  const save = useSave(project);
  const roster = useRoster(project.id);
  const client = useQueryClient();
  const running = useAgent(project.coordinatorAgentId ?? "", ({ provider, model }) => ({ provider, model }));
  const differs = running && (running.provider !== project.coordinator.provider || (running.model !== null && running.model !== project.coordinator.model));
  const call = useCall();
  const { routing, pick } = project.threads;
  const refresh = (patch: Patch) => save(patch).then(() => client.invalidateQueries({ queryKey: ["projects-roster", project.id] }));
  return (
    <>
      <Group title="Coordinator" hint="Runs the project conversation: it splits up work, picks agents and reports back.">
        <AgentPicker projectId={project.id} value={project.coordinator} onChange={(coordinator) => void save({ coordinator })} />
        {differs ? (
          <View style={{ gap: 8, alignItems: "flex-start" }}>
            <Label tone="muted" size="small">The current conversation runs on {running.model ?? running.provider}. To switch it and keep its history, use the model picker in its message box. Or start a new conversation on the saved model.</Label>
            <Button title="Start a new conversation" onPress={() => void call(projectAction, { projectId: project.id, action: "new_conversation" }, "Started a new conversation")} />
          </View>
        ) : null}
      </Group>
      <Group title="Threads" hint={routing === "auto" ? "The coordinator routes each thread to the agent that suits the work." : "Every new thread runs on this agent, unless you name another one."}>
        <Choice value={routing} options={[["auto", "Best agent for the work"], ["fixed", "Always the same agent"]]} onChange={(next) => void save({ threads: { routing: next, pick: pick ?? project.coordinator } })} />
        {routing === "fixed" ? <AgentPicker projectId={project.id} value={pick ?? project.coordinator} onChange={(next) => void save({ threads: { routing, pick: next } })} /> : null}
      </Group>
      {routing === "auto" ? (
        <Group title="Agents it can route to" hint="Edit what each one is good at to steer the routing. Changes reach the conversation when it restarts.">
          {roster.isPending ? <Loader /> : roster.isError ? <Empty icon="CircleAlert" title="Agents could not load" body={errorText(roster.error)} /> : roster.data.map((entry) => (
            <AgentRow key={entry.id} entry={entry}
              onToggle={() => void refresh({ excludedAgents: entry.excluded ? project.excludedAgents.filter((id) => id !== entry.id) : [...project.excludedAgents, entry.id] })}
              onNotes={(notes) => refresh({ agentNotes: { ...project.agentNotes, [entry.id]: notes } })} />
          ))}
        </Group>
      ) : null}
    </>
  );
}

function AgentRow({ entry, onToggle, onNotes }: { entry: RosterEntry; onToggle(): void; onNotes(notes: string): Promise<unknown> }) {
  const { colors } = useUi();
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState(entry.notes);
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12, gap: 6, opacity: entry.excluded ? 0.6 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
        <AgentIcon provider={entry.provider} size={16} />
        <Label bold lines={1} style={{ flexShrink: 1 }}>{entry.label}</Label>
        <Label tone="muted" size="small" lines={1} style={{ flex: 1 }}>{[entry.providerLabel, entry.profile ? "profile" : "", entry.remainingPct === null ? "" : `${entry.remainingPct}% usage left`].filter(Boolean).join(" · ")}</Label>
        <IconButton name="Pencil" label={`Edit what ${entry.label} is good at`} active={editing} onPress={() => { setNotes(entry.notes); setEditing(!editing); }} />
        <Switch accessibilityLabel={`Route to ${entry.label}`} value={!entry.excluded} onValueChange={onToggle} trackColor={{ true: colors.accent, false: colors.surface2 }} thumbColor={colors.surface0} {...({ activeThumbColor: colors.accentForeground } as object)} />
      </View>
      {editing ? (
        <View style={{ gap: 8 }}>
          <Field value={notes} onChange={setNotes} lines={2} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button title="Save changes" primary onPress={() => void onNotes(notes).then(() => setEditing(false))} />
            {entry.notes !== entry.defaultNotes ? <Button title="Use the default" onPress={() => void onNotes("").then(() => setEditing(false))} /> : null}
          </View>
        </View>
      ) : <Label tone="muted" size="small">{entry.notes}</Label>}
    </View>
  );
}

function Environment({ project }: { project: Project }) {
  const save = useSave(project);
  const { colors } = useUi();
  const [folder, setFolder] = useState("");
  return (
    <>
      <Group title="Repositories" hint="Each thread that works on code gets its own worktree and branch of one of these."><RepoList value={project.repos} onChange={(repos) => void save({ repos })} /></Group>
      <Group title="Folders threads can use without asking" hint="Work in any other folder needs your approval first.">
        {project.folders.map((path) => (
          <View key={path} style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingLeft: 10 }}>
            <Icon name="Folder" size={14} color={colors.foregroundMuted} /><Label lines={1} style={{ flex: 1 }}>{path}</Label>
            <IconButton name="X" label={`Remove ${path}`} onPress={() => void save({ folders: project.folders.filter((item) => item !== path) })} />
          </View>
        ))}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Field value={folder} onChange={setFolder} placeholder="/path/to/folder" /></View>
          <Button title="Add" disabled={!folder.trim().startsWith("/")} onPress={() => void save({ folders: [...project.folders, folder.trim().replace(/\/+$/, "")] }).then(() => setFolder(""))} />
        </View>
      </Group>
      <Group title="Permissions for new threads" hint={{ auto: "Each agent's automatic mode, which asks only for risky actions. Agent profiles keep the mode you gave them.", full: "Threads never ask. They can run any command on this computer.", ask: "Threads ask before edits and commands." }[project.permission]}>
        <Choice value={project.permission} options={[["auto", "Automatic"], ["ask", "Ask first"], ["full", "Full access"]]} onChange={(permission) => void save({ permission })} />
      </Group>
    </>
  );
}

function Memory({ project }: { project: Project }) {
  const save = useSave(project);
  const call = useCall();
  const client = useQueryClient();
  const { colors } = useUi();
  const [open, setOpen] = useState<string | null>(null);
  const key = ["projects-memory", project.id];
  const memory = useQuery({ queryKey: key, queryFn: async () => (await app().rpc(listMemory, { projectId: project.id })).files, refetchInterval: 15_000 });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  return (
    <>
      <Draft label="Goal" lines={2} value={project.goal} placeholder="What this project should achieve" onSave={(goal) => save({ goal })} />
      <Group title="Project memory" hint="Notes the project keeps on decisions, requirements, pitfalls and how you like to work. Every thread reads the MEMORY.md index.">
        {memory.isPending ? <Loader /> : memory.isError ? <Label tone="danger">{errorText(memory.error)}</Label> : memory.data.map((file) => (
          <View key={file.name} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1 }}>
                <Press label={`Open ${file.name}`} onPress={() => setOpen(open === file.name ? null : file.name)} style={{ flexDirection: "row", gap: 9, alignItems: "center", padding: 10, borderRadius: 9 }}>
                  <Icon name={open === file.name ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
                  <Label lines={1}>{file.name}</Label>
                  {file.text.trim() ? null : <Label tone="muted" size="small">Empty</Label>}
                </Press>
              </View>
              {file.name === "MEMORY.md" ? null : <IconButton name="Trash2" label={`Delete ${file.name}`} onPress={() => void call(deleteMemory, { projectId: project.id, name: file.name }).then(refresh)} />}
            </View>
            {open === file.name ? <View style={{ padding: 10, paddingTop: 0 }}><Draft value={file.text.trimEnd()} version={file.modifiedAt} lines={6} mono onSave={(text, base) => call(saveMemory, { projectId: project.id, name: file.name, text, base }).then(async (result) => { await refresh(); return result; })} /></View> : null}
          </View>
        ))}
      </Group>
    </>
  );
}

const count = (tokens: number) => (tokens >= 1e6 ? `${(tokens / 1e6).toFixed(1)}M` : tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));

function Usage({ project }: { project: Project }) {
  const threads = useThreads().filter((item) => item.projectId === project.id);
  const { colors } = useUi();
  const running = useAgent(project.coordinatorAgentId ?? "", ({ provider, model }) => ({ provider, model }));
  const rows = [
    { id: "conversation", title: "Project conversation", provider: running?.provider ?? project.coordinator.provider, model: running?.model ?? project.coordinator.model, tokens: project.coordinatorTokens },
    ...threads.map(({ id, title, provider, model, tokens }) => ({ id, title, provider, model, tokens })),
  ].sort((a, b) => b.tokens - a.tokens);
  const total = rows.reduce((sum, row) => sum + row.tokens, 0);
  return (
    <Group title={`${count(total)} tokens`} hint="Input and output tokens each agent reported after its turns. Deleted threads are not included.">
      {rows.map((row) => (
        <View key={row.id} style={{ gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <AgentIcon provider={row.provider} size={14} /><Label lines={1} style={{ flex: 1 }}>{row.title}</Label>
            <Label tone="muted" size="small" lines={1}>{row.model}</Label><Label style={{ minWidth: 52, textAlign: "right", fontVariant: ["tabular-nums"] }}>{count(row.tokens)}</Label>
          </View>
          <View style={{ height: 3, borderRadius: 2, backgroundColor: colors.surface2 }}><View style={{ height: 3, borderRadius: 2, backgroundColor: colors.foregroundMuted, width: `${total ? (row.tokens / total) * 100 : 0}%` }} /></View>
        </View>
      ))}
    </Group>
  );
}

function Advanced({ project, onClose }: { project: Project; onClose?(): void }) {
  const call = useCall();
  const [confirm, setConfirm] = useState("");
  const act = (action: "restart" | "new_conversation" | "pause" | "resume" | "archive", done: string) => () => void call(projectAction, { projectId: project.id, action }, done);
  const row = (title: string, hint: string, button: ReactNode) => (
    <View key={title} style={{ flexDirection: "row", alignItems: "center", gap: 16 }}><View style={{ flex: 1, gap: 2 }}><Label bold>{title}</Label><Label tone="muted" size="small">{hint}</Label></View>{button}</View>
  );
  return (
    <>
      {row("Restart the coordinator", "Use this when it stops answering or to pick up changed instructions. Its history stays and threads keep running.", <Button title="Restart" onPress={act("restart", "Restarted")} />)}
      {row("New conversation", "Starts over with an empty conversation on the saved model. Threads, memory and files stay.", <Button title="Start over" onPress={act("new_conversation", "Started a new conversation")} />)}
      {project.paused
        ? row("Resume project", "Threads, scheduled tasks and messages work again.", <Button title="Resume" primary onPress={act("resume", "Resumed")} />)
        : row("Pause project", "Stops the conversation and every running thread. Nothing new starts until you resume.", <Button title="Pause" onPress={act("pause", "Paused")} />)}
      {row("Archive project", "Hides it from the sidebar and stops its threads and scheduled tasks.", <Button title="Archive" onPress={act("archive", "Archived")} />)}
      <Group title="Delete project" hint="Removes its conversation, threads, memory and files for good. Branches and pull requests stay, and so does any worktree with uncommitted changes.">
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Field value={confirm} onChange={setConfirm} placeholder={`Type “${project.name}” to confirm`} /></View>
          <Button title="Delete" danger disabled={confirm.trim() !== project.name} onPress={() => void call(projectAction, { projectId: project.id, action: "delete" }, "Project deleted").then((result) => {
            if (!result) return;
            onClose?.();
            app().openScreen({ screenId: "projects" });
          })} />
        </View>
      </Group>
    </>
  );
}
