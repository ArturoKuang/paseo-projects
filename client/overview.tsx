import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { type ContextFile, GROUPS, groupOf, type Project, type Schedule, type Thread } from "../shared/model";
import {
  addContextPath, listContext, readContext, removeContext, renameThread, rerouteThread, saveSchedule, scheduleAction, threadAction, uploadContext,
} from "../shared/rpc";
import { agentItems, useRoster } from "./agent-picker";
import { Chat } from "./chat";
import { describeCron } from "./cron-text";
import { app, errorText, setView, showThread, type Tab, useStore, useThread, useThreads, useView } from "./store";
import { ago, Button, Dialog, Empty, Field, IconButton, Label, Loader, Menu, type MenuItem, Page, Press, StatusMark, statusText, useCall, useUi, when } from "./ui";
import { canPickFiles, openExternal, pickFiles, toBase64 } from "./web";

type Navigation = PluginScreenProps["navigation"];

export function Overview({ project, navigation, onClose }: { project: Project; navigation: Navigation; onClose?(): void }) {
  const view = useView(project.id);
  const { compact } = useUi();
  const hasSchedules = useStore((s) => s.data?.schedules.some((item) => item.projectId === project.id) ?? false);
  if (view.openThread && !compact) {
    return <ThreadView threadId={view.openThread} navigation={navigation} onBack={() => setView(project.id, { openThread: null })} />;
  }
  const tabs: [Tab, string][] = [["threads", "Threads"], ["context", "Context"]];
  if (hasSchedules || view.tab === "schedules") tabs.push(["schedules", "Scheduled tasks"]);
  return (
    <View style={{ flex: 1 }}>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: 10, height: 44 }}>
        {tabs.map(([id, title]) => (
          <Press key={id} label={title} active={view.tab === id} onPress={() => setView(project.id, { tab: id })} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 }}>
            <Label tone={view.tab === id ? "default" : "muted"}>{title}</Label>
          </Press>
        ))}
        {tabs.length < 3 ? <IconButton name="Plus" label="Scheduled tasks" onPress={() => setView(project.id, { tab: "schedules" })} /> : null}
        <View style={{ flex: 1 }} />
        {onClose ? <IconButton name="X" label="Close overview" onPress={onClose} /> : null}
      </View>
      {view.tab === "threads" ? <Threads project={project} navigation={navigation} /> : view.tab === "context" ? <Context project={project} /> : <Schedules project={project} />}
    </View>
  );
}

// ---- Threads

function useThreadMenu(item: Thread, navigation: Navigation, onRename: () => void, onReroute: () => void) {
  const call = useCall();
  return (): MenuItem[] => {
    const act = (action: "stop" | "resolve" | "reopen" | "delete" | "watch_pr" | "unwatch_pr" | "retry") => () => void call(threadAction, { threadId: item.id, action });
    const running = item.status === "working" || item.status === "waiting";
    const { workspaceId, agentId } = item;
    return [
      ...(running ? [{ label: "Stop", icon: "CircleStop", onPress: act("stop") }] : []),
      ...(item.status === "failed" ? [{ label: "Try again", icon: "RotateCcw", onPress: act("retry") }] : []),
      item.resolvedAt ? { label: "Reopen", icon: "Undo2", onPress: act("reopen") } : { label: "Mark as resolved", icon: "CircleCheck", onPress: act("resolve") },
      { label: "Hand to another agent…", icon: "ArrowLeftRight", onPress: onReroute },
      { label: "Rename", icon: "Pencil", onPress: onRename },
      ...(item.pr ? [
        { label: `Open pull request #${item.pr.number}`, icon: "GitPullRequest", onPress: () => void openExternal(item.pr?.url ?? "") },
        item.watchPr ? { label: "Stop watching the pull request", icon: "EyeOff", onPress: act("unwatch_pr") } : { label: "Watch the pull request", icon: "Eye", onPress: act("watch_pr") },
      ] : []),
      ...(navigation && agentId ? [{ label: "Open as a workspace", icon: "PanelsTopLeft", hint: "Files, diff and terminals", onPress: () => (workspaceId ? navigation.openAgent({ agentId }) : undefined) }] : []),
      item.adopted
        ? { label: "Remove from project", icon: "FolderOutput", hint: "The chat stays in Paseo", onPress: act("delete") }
        : { label: "Delete", icon: "Trash2", danger: true, onPress: act("delete") },
    ];
  };
}

/** The thread menu's button with the dialogs it opens. */
function ThreadMenu({ item, navigation }: { item: Thread; navigation: Navigation }) {
  const call = useCall();
  const { compact } = useUi();
  const [dialog, setDialog] = useState<"rename" | "reroute" | null>(null);
  const [title, setTitle] = useState(item.title);
  const items = useThreadMenu(item, navigation, () => {
    setTitle(item.title);
    setDialog("rename");
  }, () => setDialog("reroute"));
  const agents = useRoster(dialog === "reroute" ? item.projectId : null);
  async function rename() {
    if (await call(renameThread, { threadId: item.id, title })) setDialog(null);
  }
  return (
    <>
      <Menu label="Thread actions" items={items}>{(open) => <IconButton name="Ellipsis" label={`Actions for ${item.title}`} onPress={open} />}</Menu>
      <Dialog title={dialog === "rename" ? "Rename thread" : "Hand to another agent"} open={dialog !== null} onClose={() => setDialog(null)}>
        
          {dialog === "rename" ? (
            <View style={{ gap: 14 }}>
              <Field value={title} onChange={setTitle} autoFocus onSubmit={() => void rename()} />
              <View style={{ alignItems: "flex-end" }}><Button title="Rename" primary disabled={!title.trim()} onPress={() => void rename()} /></View>
            </View>
          ) : (
            <View style={{ gap: 4 }}>
              <Label tone="muted" style={{ marginBottom: 6 }}>The new agent continues in the same folder and branch, and gets the task with this thread's last message.</Label>
              {agents.isPending ? <Loader /> : agentItems((agents.data ?? []).filter((entry) => entry.model !== item.model || entry.provider !== item.provider), (entry) => {
                setDialog(null);
                void call(rerouteThread, { threadId: item.id, agent: entry.id }).then((result) => result && showThread({ id: result.threadId, projectId: item.projectId }, compact));
              }).map((entry) => (
                <Press key={entry.label + entry.hint} label={entry.label} onPress={entry.onPress} style={{ flexDirection: "row", gap: 10, alignItems: "center", padding: 10, borderRadius: 8 }}>
                  {entry.leading}
                  <View style={{ flex: 1 }}><Label>{entry.label}</Label><Label tone="muted" size="small">{entry.hint}</Label></View>
                </Press>
              ))}
            </View>
          )}
        
      </Dialog>
    </>
  );
}

function ThreadRow({ item, navigation }: { item: Thread; navigation: Navigation }) {
  const { compact, colors } = useUi();
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Press label={`Open thread ${item.title}`} onPress={() => showThread(item, compact)} style={{ flexDirection: "row", gap: 10, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8 }}>
          <View style={{ paddingTop: 3 }}><StatusMark thread={item} /></View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label lines={1}>{item.title}</Label>
            <Label tone={item.status === "failed" && !item.resumeAt ? "danger" : "muted"} size="small" lines={1}>{statusText(item)}</Label>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 1 }}>
              <ProviderIcon provider={item.provider} size={12} color={colors.foregroundMuted} />
              <Label tone="muted" size="small" lines={1} style={{ flexShrink: 1 }}>
                {[item.model, item.pr ? `#${item.pr.number}` : "", item.pr?.checks === "failure" ? "checks failed" : item.pr?.checks === "pending" ? "checks running" : item.pr?.checks === "success" ? "checks passed" : "", ago(item.activeAt)].filter(Boolean).join(" · ")}
              </Label>
            </View>
          </View>
        </Press>
      </View>
      <ThreadMenu item={item} navigation={navigation} />
    </View>
  );
}

function Threads({ project, navigation }: { project: Project; navigation: Navigation }) {
  const threads = useThreads().filter((item) => item.projectId === project.id).sort((a, b) => b.activeAt.localeCompare(a.activeAt));
  const [showResolved, setShowResolved] = useState(false);
  if (threads.length === 0) return <Empty icon="ListTree" title="No threads yet" body="Describe some work in the conversation. Each task runs in its own thread and shows up here." />;
  return (
    <Page style={{ paddingHorizontal: 6, paddingBottom: 24 }}>
      {GROUPS.map((group) => {
        const items = threads.filter((item) => groupOf(item) === group.id);
        if (items.length === 0) return null;
        const folded = group.id === "resolved" && !showResolved;
        const heading = <Label tone="muted" size="small" bold>{group.label}  {items.length}</Label>;
        return (
          <View key={group.id} style={{ marginTop: 8 }}>
            {group.id === "resolved" ? (
              <Press label="Toggle resolved threads" onPress={() => setShowResolved(!showResolved)} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 }}>
                {heading}<ResolvedChevron open={!folded} />
              </Press>
            ) : <View style={{ paddingHorizontal: 10, paddingVertical: 5 }}>{heading}</View>}
            {folded ? null : items.map((item) => <ThreadRow key={item.id} item={item} navigation={navigation} />)}
          </View>
        );
      })}
    </Page>
  );
}

function ResolvedChevron({ open }: { open: boolean }) {
  const { colors } = useUi();
  return <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />;
}

/** `onBack` is missing where Paseo's own header goes back. */
export function ThreadView({ threadId, navigation, onBack }: { threadId: string; navigation: Navigation; onBack?(): void }) {
  const item = useThread(threadId);
  const locked = useStore((s) => {
    const project = s.data?.projects.find((p) => p.id === item?.projectId);
    return Boolean(project?.paused || project?.archivedAt);
  });
  const { colors } = useUi();
  if (!item) return <Empty icon="CircleSlash" title="This thread is gone" body="It was deleted.">{onBack ? <Button title="Back" onPress={onBack} /> : null}</Empty>;
  const place = item.worktree ? "Own worktree" : item.repoPath ? item.repoPath : "Own folder";
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: onBack ? 8 : 16, paddingRight: 8, height: 44 }}>
        {onBack ? <IconButton name="ArrowLeft" label="Back" onPress={onBack} /> : null}
        <StatusMark thread={item} />
        <Label bold lines={1} style={{ flex: 1 }}>{item.title}</Label>
        <ThreadMenu item={item} navigation={navigation} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingBottom: 8, borderBottomWidth: 1, borderColor: colors.border }}>
        <ProviderIcon provider={item.provider} size={13} color={colors.foregroundMuted} />
        <Label tone="muted" size="small" lines={1} style={{ flex: 1 }}>{[item.model, item.reason, place].filter(Boolean).join(" · ")}</Label>
        {item.pr ? (
          <Press label={`Open pull request ${item.pr.number}`} onPress={() => void openExternal(item.pr?.url ?? "")} style={{ flexDirection: "row", gap: 5, alignItems: "center", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
            <Icon name="GitPullRequest" size={13} color={item.pr.checks === "failure" ? colors.statusDanger : colors.foregroundMuted} />
            <Label size="small">#{item.pr.number}</Label>
            <Label size="small" tone="success">+{item.pr.additions}</Label>
            <Label size="small" tone="danger">-{item.pr.deletions}</Label>
          </Press>
        ) : null}
      </View>
      {item.agentId ? (
        <View style={{ flex: 1, minHeight: 0 }}><Chat projectId={item.projectId} threadId={item.id} agentId={item.agentId} composer={locked ? false : { controls: "all", placeholder: "Message this thread" }} /></View>
      ) : item.status === "failed" ? <Empty icon="CircleAlert" title="The thread could not start" body={item.error ?? "Try again."} /> : <Loader label="Setting up the thread" />}
    </View>
  );
}

// ---- Context

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Context({ project }: { project: Project }) {
  const call = useCall();
  const client = useQueryClient();
  const { colors } = useUi();
  const [path, setPath] = useState<string | null>(null);
  const [open, setOpen] = useState<ContextFile | null>(null);
  const key = ["projects-context", project.id];
  // Threads add files while this tab is open, and their last activity changes when they do.
  const activity = useThreads().filter((item) => item.projectId === project.id).map((item) => item.activeAt).sort().at(-1);
  const files = useQuery({ queryKey: key, queryFn: () => app().rpc(listContext, { projectId: project.id }), refetchInterval: 15_000 });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  useEffect(() => void client.invalidateQueries({ queryKey: ["projects-context", project.id] }), [activity, client, project.id]);
  async function upload() {
    for (const file of await pickFiles()) await call(uploadContext, { projectId: project.id, name: file.name, base64: await toBase64(file) });
    await refresh();
  }
  async function addPath() {
    if (path?.trim() && !(await call(addContextPath, { projectId: project.id, path }))) return;
    setPath(null);
    await refresh();
  }
  const list = files.data?.files ?? [];
  const section = (title: string, source: ContextFile["source"]) => {
    const items = list.filter((file) => file.source === source);
    if (items.length === 0) return null;
    return (
      <View style={{ marginTop: 10 }}>
        <Label tone="muted" size="small" bold style={{ paddingHorizontal: 10, paddingVertical: 5 }}>{title}</Label>
        {items.map((file) => (
          <View key={file.path} style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Press label={`Open ${file.name}`} onPress={() => setOpen(file)} style={{ flexDirection: "row", gap: 10, alignItems: "center", paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 }}>
                <Icon name={file.folder ? "Folder" : "FileText"} size={15} color={colors.foregroundMuted} />
                <Label lines={1} style={{ flex: 1 }}>{file.name}</Label>
                <Label tone="muted" size="small">{file.folder ? "Folder" : size(file.size)}</Label>
              </Press>
            </View>
            <IconButton name="X" label={`Remove ${file.name}`} onPress={() => void call(removeContext, { projectId: project.id, path: file.path }).then(refresh)} />
          </View>
        ))}
      </View>
    );
  };
  return (
    <Page style={{ paddingHorizontal: 6, paddingBottom: 24 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 10 }}>
        {canPickFiles ? <Button icon="Paperclip" title="Add files" onPress={() => void upload()} /> : null}
        <Button icon="FolderOpen" title="Add from this host" onPress={() => setPath("")} />
      </View>
      {path !== null ? (
        <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 10 }}>
          <View style={{ flex: 1 }}><Field value={path} onChange={setPath} placeholder="Path of a file or folder" autoFocus onSubmit={() => void addPath()} /></View>
          <Button title="Add" onPress={() => void addPath()} />
        </View>
      ) : null}
      {project.repos.length > 0 ? (
        <View style={{ marginTop: 10 }}>
          <Label tone="muted" size="small" bold style={{ paddingHorizontal: 10, paddingVertical: 5 }}>Repositories</Label>
          {project.repos.map((item) => (
            <View key={item.path} style={{ flexDirection: "row", gap: 10, alignItems: "center", paddingHorizontal: 10, paddingVertical: 7 }}>
              <Icon name="GitBranch" size={15} color={colors.foregroundMuted} />
              <Label lines={1} style={{ flexShrink: 0 }}>{item.name}</Label>
              <Label tone="muted" size="small" lines={1} style={{ flex: 1 }}>{item.path}</Label>
            </View>
          ))}
        </View>
      ) : null}
      {section("Added by you", "you")}
      {section("From threads", "thread")}
      {files.isError ? <Empty icon="CircleAlert" title="Files could not load" body={errorText(files.error)} /> : null}
      {files.isSuccess && list.length === 0 ? <Empty icon="Files" title="No files yet" body="Add specs, notes or data that every thread should have. Documents that threads share show up here too." /> : null}
      <FilePreview project={project} file={open} onClose={() => setOpen(null)} />
    </Page>
  );
}

function FilePreview({ project, file, onClose }: { project: Project; file: ContextFile | null; onClose(): void }) {
  const text = useQuery({
    queryKey: ["projects-file", project.id, file?.path, file?.modifiedAt],
    queryFn: () => app().rpc(readContext, { projectId: project.id, path: file?.path ?? "" }),
    enabled: file !== null,
  });
  const content = text.data?.text;
  return (
    <Dialog title={file?.name ?? "File"} open={file !== null} onClose={() => onClose()}>
      
        {text.isError ? <Label tone="danger">{errorText(text.error)}</Label>
          : text.isPending ? <Loader />
          : content == null ? <Label tone="muted">This file has no text preview.</Label>
          : file?.name.endsWith(".md") ? <Markdown>{content}</Markdown>
          : <Label size="small" style={{ fontFamily: "monospace" }}>{content}</Label>}
        {text.data?.truncated ? <Label tone="muted" size="small">Only the start of this file is shown.</Label> : null}
      
    </Dialog>
  );
}

// ---- Scheduled tasks

const NO_SCHEDULES: Schedule[] = [];

function Schedules({ project }: { project: Project }) {
  const items = useStore((s) => s.data?.schedules ?? NO_SCHEDULES).filter((item) => item.projectId === project.id);
  const call = useCall();
  const [editing, setEditing] = useState<Schedule | "new" | null>(null);
  return (
    <Page style={{ paddingHorizontal: 6, paddingBottom: 24 }}>
      <View style={{ flexDirection: "row", padding: 10 }}><Button icon="Plus" title="New task" onPress={() => setEditing("new")} /></View>
      {items.map((item) => (
        <View key={item.id} style={{ flexDirection: "row", alignItems: "center" }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Press label={`Edit ${item.name}`} onPress={() => setEditing(item)} style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8 }}>
              <Label lines={1}>{item.name}</Label>
              <Label tone="muted" size="small" lines={1}>{describeCron(item.cron)}{item.enabled ? (item.nextRunAt ? ` · next ${when(item.nextRunAt)}` : "") : " · off"}</Label>
            </Press>
          </View>
          <Menu label="Task actions" items={() => [
            { label: "Run now", icon: "Play", onPress: () => void call(scheduleAction, { scheduleId: item.id, action: "run" }, "Started") },
            { label: item.enabled ? "Turn off" : "Turn on", icon: item.enabled ? "Pause" : "Clock", onPress: () => void call(scheduleAction, { scheduleId: item.id, action: item.enabled ? "disable" : "enable" }) },
            { label: "Delete", icon: "Trash2", danger: true, onPress: () => void call(scheduleAction, { scheduleId: item.id, action: "delete" }) },
          ]}>{(open) => <IconButton name="Ellipsis" label={`Actions for ${item.name}`} onPress={open} />}</Menu>
        </View>
      ))}
      {items.length === 0 ? <Empty icon="Clock" title="No scheduled tasks" body="Ask for recurring work in the conversation, such as “every weekday at 9, triage new issues”. Each run starts a thread." /> : null}
      <Dialog title={editing === "new" ? "New scheduled task" : "Scheduled task"} open={editing !== null} onClose={() => setEditing(null)}>
        {editing ? <ScheduleForm project={project} item={editing === "new" ? null : editing} onDone={() => setEditing(null)} /> : null}
      </Dialog>
    </Page>
  );
}

const PRESETS = [["Every hour", "0 * * * *"], ["Every day at 9:00", "0 9 * * *"], ["Weekdays at 9:00", "0 9 * * 1-5"], ["Mondays at 9:00", "0 9 * * 1"]] as const;

function ScheduleForm({ project, item, onDone }: { project: Project; item: Schedule | null; onDone(): void }) {
  const call = useCall();
  const [name, setName] = useState(item?.name ?? "");
  const [cron, setCron] = useState(item?.cron ?? "0 9 * * 1-5");
  const [prompt, setPrompt] = useState(item?.prompt ?? "");
  async function save() {
    if (await call(saveSchedule, { projectId: project.id, scheduleId: item?.id, name, cron, prompt }, "Saved")) onDone();
  }
  return (
    <View style={{ gap: 16 }}>
      <Field label="Name" value={name} onChange={setName} placeholder="Triage new issues" />
      <Field label="What should each run do?" value={prompt} onChange={setPrompt} lines={4} />
      <View style={{ gap: 8 }}>
        <Field label="Schedule" value={cron} onChange={setCron} mono hint={`${describeCron(cron)}, in the host's time zone`} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{PRESETS.map(([label, value]) => <Button key={value} title={label} onPress={() => setCron(value)} />)}</View>
      </View>
      <View style={{ alignItems: "flex-end" }}><Button title="Save" primary disabled={!name.trim() || !prompt.trim()} onPress={() => void save()} /></View>
    </View>
  );
}
