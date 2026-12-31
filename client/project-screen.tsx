import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { AgentChat } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, View } from "react-native";
import { attentionOf, type Project } from "../shared/model";
import { openProject, projectAction } from "../shared/rpc";
import { Overview, ThreadView } from "./overview";
import { Settings } from "./settings";
import { app, setState, setView, useProject, useStore, useThreads, useView } from "./store";
import { Button, Empty, IconButton, Label, Loader, ProjectMark, Themed, useCall, useUi, when } from "./ui";
import { isVisible } from "./web";

const SEEN_MS = 20_000;
const MIN_PANE = 300;
const MIN_CHAT = 380;
/** The project screen opened last. Phones keep the ones under it mounted. */
let topProject = "";

function Missing() {
  const loaded = useStore((s) => s.data !== null);
  const { colors } = useUi();
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {loaded ? <Empty icon="CircleSlash" title="Project not found" body="It was deleted, or it is on another host."><Button title="All projects" onPress={() => app().openScreen({ screenId: "projects" })} /></Empty> : <Loader />}
    </View>
  );
}

export function ProjectScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const project = useProject(params.projectId ?? "");
  useEffect(() => {
    // A notification or a link can name the thread to show.
    if (params.projectId && params.threadId) setView(params.projectId, { openThread: params.threadId, pane: true, settings: false });
  }, [params.projectId, params.threadId]);
  return (
    <Themed theme={theme} compact={layout.compact}>
      {project ? <Workspace key={project.id} project={project} navigation={navigation} /> : <Missing />}
    </Themed>
  );
}

/** A thread on its own screen, for phones. */
export function ThreadScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const back = () => app().openScreen({ screenId: "project", params: { projectId: params.projectId ?? "" } });
  return (
    <Themed theme={theme} compact={layout.compact}>
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}><ThreadView threadId={params.threadId ?? ""} navigation={navigation} onBack={back} /></View>
    </Themed>
  );
}

function Workspace({ project, navigation }: { project: Project; navigation: PluginScreenProps["navigation"] }) {
  const { colors, compact } = useUi();
  const view = useView(project.id);
  const threads = useThreads();
  const call = useCall();
  const savedWidth = useStore((s) => s.paneWidth);
  const [width, setWidth] = useState(0);
  const [phonePane, setPhonePane] = useState(false);
  const paneWidth = Math.max(MIN_PANE, Math.min(savedWidth, Math.max(MIN_PANE, width - MIN_CHAT)));

  const screen = useRef<View>(null);
  useEffect(() => {
    topProject = project.id;
    // Tells the host the user is looking, which clears the dot and holds notifications.
    const seen = () => {
      if (isVisible(screen.current, topProject === project.id)) void app().rpc(projectAction, { projectId: project.id, action: "seen" }).catch(() => {});
    };
    seen();
    const timer = setInterval(seen, SEEN_MS);
    return () => clearInterval(timer);
  }, [project.id]);

  const drag = useRef({ start: 0, width: 0 });
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => void (drag.current.start = drag.current.width),
    onPanResponderMove: (_event, gesture) => setState({ paneWidth: drag.current.start - gesture.dx }),
  }), []);
  drag.current.width = paneWidth;

  const paneOpen = compact ? phonePane : view.pane;
  const waiting = attentionOf(project, threads) === "waiting";
  const togglePane = () => (compact ? setPhonePane(!phonePane) : setView(project.id, { pane: !view.pane }));
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 10 : 16, height: 44 }}>
      <ProjectMark icon={project.icon} color={project.color} />
      <Label bold lines={1} style={{ flexShrink: 0, maxWidth: compact ? 170 : 320 }}>{project.name}</Label>
      <Label tone="muted" lines={1} style={{ flex: 1 }}>{compact ? "" : project.goal}</Label>
      <IconButton name="Settings" label="Project settings" active={view.settings} onPress={() => setView(project.id, { settings: !view.settings })} />
      <IconButton name="PanelRight" label={paneOpen ? "Hide overview" : "Show overview"} active={paneOpen} dot={!paneOpen && waiting} onPress={togglePane} />
    </View>
  );
  if (view.settings) {
    return <View ref={screen} onTouchStart={() => void (topProject = project.id)} style={{ flex: 1, backgroundColor: colors.surface0 }}><Settings project={project} onClose={() => setView(project.id, { settings: false })} /></View>;
  }
  if (compact && phonePane) {
    return <View ref={screen} onTouchStart={() => void (topProject = project.id)} style={{ flex: 1, backgroundColor: colors.surface0 }}><Overview project={project} navigation={navigation} onClose={() => setPhonePane(false)} /></View>;
  }
  return (
    <View ref={screen} onTouchStart={() => void (topProject = project.id)} style={{ flex: 1, flexDirection: "row", backgroundColor: colors.surface0 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ flex: 1, minWidth: 0 }}>
        {header}
        <Conversation project={project} />
        {project.archivedAt ? <Banner text="This project is archived." action="Unarchive" onPress={() => void call(projectAction, { projectId: project.id, action: "unarchive" })} />
          : project.paused ? <Banner text="This project is paused. Threads, scheduled tasks and messages are on hold." action="Resume" onPress={() => void call(projectAction, { projectId: project.id, action: "resume" })} />
          : project.coordinatorResumeAt ? <Banner text={`Usage limit reached. Continues ${when(project.coordinatorResumeAt)}.`} /> : null}
      </View>
      {!compact && view.pane ? (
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

function Conversation({ project }: { project: Project }) {
  const locked = project.paused || project.archivedAt !== null;
  const opened = useQuery({
    // A new agent ID means the conversation was replaced; opening again confirms or creates it.
    queryKey: ["projects-open", project.id, project.coordinatorAgentId],
    queryFn: () => app().rpc(openProject, { projectId: project.id }),
    enabled: !locked,
    retry: 1,
  });
  const agentId = opened.data?.agentId ?? project.coordinatorAgentId;
  if (opened.isError) return <View style={{ flex: 1 }}><Empty icon="CircleAlert" title="The conversation could not open" body={opened.error.message}><Button title="Try again" onPress={() => void opened.refetch()} /></Empty></View>;
  if (!agentId) return locked ? <View style={{ flex: 1 }} /> : <Loader label="Starting the project" />;
  return <View style={{ flex: 1, minHeight: 0 }}><AgentChat agentId={agentId} composer={locked ? false : { controls: "all", placeholder: "Describe work to hand off, or ask a question" }} /></View>;
}
