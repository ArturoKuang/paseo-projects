import { type PluginScreenProps, useComposers } from "@getpaseo/plugin/client";
import { AgentChat } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, View } from "react-native";
import { attentionOf, type Project } from "../shared/model";
import { openProject, projectAction, saveDraft, takeDraft } from "../shared/rpc";
import { EarlierList } from "./cards";
import { Overview, ThreadView } from "./overview";
import { Screen } from "./screen";
import { Settings } from "./settings";
import { app, errorText, inform, setState, setView, showProject, showSettings, useProject, useStore, useThreads, useView } from "./store";
import { Button, Empty, IconButton, Label, Loader, ProjectMark, useCall, useUi, when } from "./ui";

const MIN_PANE = 300;
const MIN_CHAT = 380;

function Missing() {
  const loaded = useStore((s) => s.data !== null);
  if (!loaded) return <Loader />;
  return <Empty icon="CircleSlash" title="Project not found" body="It was deleted, or it is on another host."><Button title="All projects" onPress={() => app().openScreen({ screenId: "projects" })} /></Empty>;
}

export function ProjectScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const { projectId = "", threadId } = params;
  const project = useProject(projectId);
  const view = useView(projectId);
  useEffect(() => {
    // A notification or a link can name the thread to show.
    if (projectId && threadId) openThread(projectId, threadId);
  }, [projectId, threadId]);
  const alone = layout.compact && view.threadOnly ? view.openThread : null;
  const looking = alone ? { projectId, threadId: alone } : project && !view.settings ? { projectId } : null;
  return (
    <Screen theme={theme} layout={layout} looking={looking}>
      {!project ? <Missing />
        : alone ? <ThreadView threadId={alone} navigation={navigation} onBack={() => setView(projectId, { threadOnly: false })} />
        : <Workspace key={project.id} project={project} navigation={navigation} />}
    </Screen>
  );
}

/** Shows a thread when its project's screen opens: in the Overview pane, or on its own on phones. */
export function openThread(projectId: string, threadId: string) {
  setView(projectId, { openThread: threadId, pane: true, settings: false, threadOnly: true });
}

// Phones open the three screens below on top of the project, so Back leads to where the user was.

export function ThreadScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const { projectId = "", threadId = "" } = params;
  return (
    <Screen theme={theme} layout={layout} looking={{ projectId, threadId }}>
      <ThreadView threadId={threadId} navigation={navigation} onBack={layout.compact ? undefined : () => showProject(projectId, false)} />
    </Screen>
  );
}

export function OverviewScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const project = useProject(params.projectId ?? "");
  return (
    <Screen theme={theme} layout={layout}>
      {project ? <Overview project={project} navigation={navigation} onClose={layout.compact ? undefined : () => showProject(project.id, false)} /> : <Missing />}
    </Screen>
  );
}

/** The conversation before its current agent, on phones. */
export function HistoryScreen({ theme, layout, params }: PluginScreenProps) {
  return (
    <Screen theme={theme} layout={layout}>
      <EarlierList projectId={params.projectId ?? ""} upTo={params.upTo ?? ""} before={params.before ?? ""} />
    </Screen>
  );
}

export function SettingsScreen({ theme, layout, params }: PluginScreenProps) {
  const project = useProject(params.projectId ?? "");
  return (
    <Screen theme={theme} layout={layout}>
      {project ? <Settings project={project} onClose={layout.compact ? undefined : () => showProject(project.id, false)} /> : <Missing />}
    </Screen>
  );
}

function Workspace({ project, navigation }: { project: Project; navigation: PluginScreenProps["navigation"] }) {
  const { colors, compact } = useUi();
  const view = useView(project.id);
  const threads = useThreads();
  const call = useCall();
  const savedWidth = useStore((s) => s.paneWidth);
  const [width, setWidth] = useState(0);
  const paneWidth = Math.max(MIN_PANE, Math.min(savedWidth, Math.max(MIN_PANE, width - MIN_CHAT)));

  const drag = useRef({ start: 0, width: 0 });
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => void (drag.current.start = drag.current.width),
    onPanResponderMove: (_event, gesture) => setState({ paneWidth: drag.current.start - gesture.dx }),
  }), []);
  drag.current.width = paneWidth;

  const paneOpen = !compact && view.pane;
  const waiting = attentionOf(project, threads) === "waiting";
  const togglePane = () => (compact ? app().openScreen({ screenId: "overview", params: { projectId: project.id } }) : setView(project.id, { pane: !view.pane }));
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 10 : 16, height: 44 }}>
      <ProjectMark icon={project.icon} color={project.color} />
      <Label bold lines={1} style={{ flexShrink: 0, maxWidth: compact ? 170 : 320 }}>{project.name}</Label>
      <Label tone="muted" lines={1} style={{ flex: 1 }}>{compact ? "" : project.goal}</Label>
      <IconButton name="Settings" label="Project settings" onPress={() => showSettings(project.id, compact)} />
      <IconButton name="PanelRight" label={paneOpen ? "Hide overview" : "Show overview"} active={paneOpen} dot={!paneOpen && waiting} onPress={togglePane} />
    </View>
  );
  if (view.settings) return <Settings project={project} onClose={() => setView(project.id, { settings: false })} />;
  return (
    <View style={{ flex: 1, flexDirection: "row" }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ flex: 1, minWidth: 0 }}>
        {header}
        <Conversation project={project} />
        {project.archivedAt ? <Banner text="This project is archived." action="Unarchive" onPress={() => void call(projectAction, { projectId: project.id, action: "unarchive" })} />
          : project.paused ? <Banner text="This project is paused. Threads, scheduled tasks and messages are on hold." action="Resume" onPress={() => void call(projectAction, { projectId: project.id, action: "resume" })} />
          : project.coordinatorResumeAt ? <Banner text={`Usage limit reached. Continues ${when(project.coordinatorResumeAt)}.`} /> : null}
      </View>
      {paneOpen ? (
        <>
          <View {...responder.panHandlers} accessibilityLabel="Resize overview" style={[{ width: 9, marginRight: -4, marginLeft: -4, zIndex: 2, alignItems: "center" }, { cursor: "col-resize" } as object]}>
            <View style={{ width: 1, flex: 1, backgroundColor: colors.border }} />
          </View>
          <View style={{ width: paneWidth }}><Overview project={project} navigation={navigation} /></View>
        </>
      ) : null}
    </View>
  );
}

function Banner({ text, action, onPress }: { text: string; action?: string; onPress?(): void }) {
  const { colors } = useUi();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, margin: 12, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <Label tone="muted" style={{ flex: 1 }}>{text}</Label>
      {action && onPress ? <Button title={action} primary onPress={onPress} /> : null}
    </View>
  );
}

/** What this app's message box held last, by project, with the agent it belongs to. */
const drafts = new Map<string, { agentId: string; text: string }>();
const saving = new Map<string, ReturnType<typeof setTimeout>>();

/** The host keeps the text too, for when the app closes, and does not move a conversation that is being written in. */
function tellHost(projectId: string, agentId: string, text: string) {
  clearTimeout(saving.get(projectId));
  const save = () => inform(saveDraft, { projectId, agentId, text });
  // Sending empties the box first. The host has to know at once that a message is on its way.
  if (text === "") save();
  else saving.set(projectId, setTimeout(save, 1000));
}

/** Takes an unsent message along when the conversation goes on with another agent. */
function KeepDraft({ projectId, agentId }: { projectId: string; agentId: string }) {
  const [composer] = useComposers({ agentId });
  const text = composer?.prompt;
  useEffect(() => {
    if (!composer || text === undefined) return;
    const known = drafts.get(projectId);
    drafts.set(projectId, { agentId, text });
    if (known?.agentId === agentId ? known.text !== text : text !== "") tellHost(projectId, agentId, text);
    else if (known) {
      if (known.agentId !== agentId && known.text) composer.setPrompt(known.text);
    } else {
      const fill = ({ text: kept }: { text: string }) => {
        if (kept && !drafts.get(projectId)?.text) composer.setPrompt(kept);
      };
      void app().rpc(takeDraft, { projectId, agentId }).then(fill, () => {});
    }
  }, [projectId, agentId, text, composer === undefined]);
  return null;
}

function Conversation({ project }: { project: Project }) {
  const { compact } = useUi();
  const locked = project.paused || project.archivedAt !== null;
  const opened = useQuery({
    // A new agent ID means the conversation was replaced; opening again confirms or creates it.
    queryKey: ["projects-open", project.id, project.coordinatorAgentId],
    queryFn: () => app().rpc(openProject, { projectId: project.id }),
    enabled: !locked,
    retry: 1,
  });
  const agentId = opened.data?.agentId ?? project.coordinatorAgentId;
  if (opened.isError) return <View style={{ flex: 1 }}><Empty icon="CircleAlert" title="The conversation could not open" body={errorText(opened.error)}><Button title="Try again" onPress={() => void opened.refetch()} /></Empty></View>;
  if (!agentId) return locked ? <View style={{ flex: 1 }} /> : <Loader label="Starting the project" />;
  return <View style={{ flex: 1, minHeight: 0 }}><KeepDraft projectId={project.id} agentId={agentId} /><AgentChat agentId={agentId} composer={locked ? false : { controls: "all", placeholder: compact ? "Hand off work, or ask" : "Describe work to hand off, or ask a question" }} /></View>;
}
