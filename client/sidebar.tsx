import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { attentionOf, type Project } from "../shared/model";
import { projectAction, updateProject } from "../shared/rpc";
import { setCurrentScreen, showProject, showSettings, useProject, useProjects, useThreads } from "./store";
import { Label, Press, ProjectMark, Themed, useCall, useUi } from "./ui";

const NOTIFY_LABELS = { default: "When it needs you", every_turn: "Every finished turn", off: "Off" } as const;

function MenuRow({ icon, label, onPress, danger, checked }: { icon: string; label: string; onPress(): void; danger?: boolean; checked?: boolean }) {
  const { colors, compact } = useUi();
  return (
    <Press label={label} onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: compact ? 12 : 7, borderRadius: 7 }}>
      <Icon name={icon} size={15} color={danger ? colors.statusDanger : colors.foregroundMuted} />
      <View style={{ flex: 1 }}><Label tone={danger ? "danger" : "default"}>{label}</Label></View>
      {checked ? <Icon name="Check" size={14} color={colors.foreground} /> : null}
    </Press>
  );
}

function ProjectMenu({ projectId, close }: { projectId: string } & Pick<PluginPopoverProps, "close">) {
  const item = useProject(projectId);
  const call = useCall();
  const { colors, compact } = useUi();
  const [confirming, setConfirming] = useState(false);
  if (!item) return null;
  const run = (work: () => void) => () => {
    close();
    work();
  };
  return (
    <View style={{ padding: 6 }}>
      <MenuRow icon="Settings" label="Settings" onPress={run(() => showSettings(projectId, compact))} />
      <MenuRow icon={item.paused ? "Play" : "Pause"} label={item.paused ? "Resume" : "Pause"} onPress={run(() => void call(projectAction, { projectId, action: item.paused ? "resume" : "pause" }))} />
      <MenuRow icon="Archive" label="Archive" onPress={run(() => void call(projectAction, { projectId, action: "archive" }, "Project archived"))} />
      {confirming ? (
        <View style={{ padding: 10, gap: 8 }}>
          <Label tone="muted" size="small">Deletes the conversation, threads, memory and files for good. Branches stay.</Label>
          <MenuRow icon="Trash2" label={`Delete ${item.name}`} danger onPress={run(() => void call(projectAction, { projectId, action: "delete" }, "Project deleted"))} />
        </View>
      ) : <MenuRow icon="Trash2" label="Delete…" danger onPress={() => setConfirming(true)} />}
      <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />
      <Label tone="muted" size="small" style={{ paddingHorizontal: 10, paddingVertical: 4 }}>Notifications</Label>
      {(Object.keys(NOTIFY_LABELS) as (keyof typeof NOTIFY_LABELS)[]).map((notify) => (
        <MenuRow key={notify} icon={notify === "off" ? "BellOff" : "Bell"} label={NOTIFY_LABELS[notify]} checked={item.notify === notify}
          onPress={() => void call(updateProject, { projectId, patch: { notify } })} />
      ))}
    </View>
  );
}

/** One stable popover component per project, so an open menu does not remount on every update. */
const menus = new Map<string, (props: PluginPopoverProps) => React.JSX.Element>();
function menuFor(projectId: string) {
  let Content = menus.get(projectId);
  if (!Content) {
    Content = ({ theme, layout, close }) => (
      <Themed theme={theme} compact={layout.compact}><ProjectMenu projectId={projectId} close={close} /></Themed>
    );
    menus.set(projectId, Content);
  }
  return Content;
}

function Row({ item, props }: { item: Project; props: PluginSidebarItemProps }) {
  const { theme, currentScreen, openPopover } = props;
  const threads = useThreads();
  const attention = attentionOf(item, threads);
  const active = currentScreen?.params.projectId === item.id;
  return (
    <SidebarRow
      id={item.id}
      label={item.name}
      icon={({ size }) => <ProjectMark icon={item.icon} color={item.color} size={size} />}
      active={active}
      onPress={() => showProject(item.id, props.layout.compact)}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {item.paused ? <Icon name="Pause" size={12} color={theme.colors.foregroundMuted} /> : null}
          {attention ? (
            <View
              accessibilityLabel={attention === "waiting" ? "Waiting on you" : "New message"}
              style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: attention === "waiting" ? theme.colors.statusWarning : theme.colors.accent }}
            />
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel={`More for ${item.name}`} hitSlop={8} onPress={() => openPopover(menuFor(item.id))}>
            <Icon name="Ellipsis" size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
      }
    />
  );
}

export function ProjectsItem(props: PluginSidebarItemProps) {
  const projects = useProjects();
  // The toast hook keeps the host's toast layer mounted for the menus these rows open.
  useToast();
  useEffect(() => {
    setCurrentScreen(props.currentScreen);
    return () => setCurrentScreen(undefined);
  }, [props.currentScreen]);
  return (
    <>
      <SidebarRow icon="Layers" active={props.currentScreen?.screenId === "projects"} onPress={() => props.openScreen({ screenId: "projects" })} />
      {projects.filter((item) => !item.archivedAt).map((item) => <Row key={item.id} item={item} props={props} />)}
    </>
  );
}
