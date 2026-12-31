import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginRpcContract } from "@getpaseo/plugin";
import { Icon, Modal, ProviderIcon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Dimensions, Keyboard, Modal as NativeModal, Platform, Pressable, ScrollView, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
import type { input as ZodInput, output as ZodOutput, ZodType } from "zod";
import { groupOf, type Thread, type ThreadGroup } from "../shared/model";
import { app, errorText } from "./store";

const ThemeContext = createContext<{ theme: PluginTheme; compact: boolean } | null>(null);

/** Gives the components below a surface's theme. Wrap every screen, card and popover in it. */
export function Themed({ theme, compact, children }: { theme: PluginTheme; compact: boolean; children: ReactNode }) {
  const value = useMemo(() => ({ theme, compact }), [theme, compact]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useUi() {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("Render this inside Themed");
  const { theme, compact } = value;
  const { colors } = theme;
  return { theme, compact, colors, small: theme.fontSize?.sm ?? 12, base: theme.fontSize?.base ?? 14, large: theme.fontSize?.lg ?? 16 };
}

/** The colors a project can have. They identify a project, so they stay the same in every theme. */
export const PROJECT_COLORS: Record<string, string> = {
  red: "#e5484d", orange: "#e8873a", green: "#3fa66a", aqua: "#2ba5b5", blue: "#4a7fe0", violet: "#8465d6", magenta: "#cc5aa5",
};
export const PROJECT_ICONS = [
  "Folder", "Code", "Database", "FlaskConical", "Wrench", "Activity", "ChartLine", "Users", "Book", "Box", "FileText",
  "Lightbulb", "Palette", "Star", "Flag", "House", "Sun", "Moon", "Clock", "Calendar", "Globe", "Cloud", "Hammer", "Key",
  "Camera", "Mic", "Coffee", "Gift", "Ghost", "GraduationCap", "Heart", "Zap", "Shapes", "Rocket", "Megaphone", "Gamepad2",
];

type Tone = "default" | "muted" | "danger" | "warning" | "success" | "accent";
export function useTone() {
  const { colors } = useUi();
  return (tone: Tone) =>
    ({
      default: colors.foreground, muted: colors.foregroundMuted, danger: colors.statusDanger, warning: colors.statusWarning,
      success: colors.statusSuccess, accent: colors.accent,
    })[tone];
}

export function Label({ children, tone = "default", size = "base", bold, lines, style }: {
  children: ReactNode; tone?: Tone; size?: "small" | "base" | "large"; bold?: boolean; lines?: number; style?: TextStyle;
}) {
  const ui = useUi();
  const color = useTone()(tone);
  return (
    <Text numberOfLines={lines} style={[{ color, fontSize: ui[size], lineHeight: ui[size] * 1.45 }, bold && { fontWeight: "600" }, style]}>
      {children}
    </Text>
  );
}

/** A pressable with one hover and press style, used by every row and icon button. */
export function Press({ onPress, children, style, active, label, disabled, plain }: {
  onPress(): void; children: ReactNode; style?: ViewStyle; active?: boolean; label?: string; disabled?: boolean;
  /** Keeps the background as styled, for filled buttons. */
  plain?: boolean;
}) {
  const { colors } = useUi();
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => [
        style,
        !plain && (active || hovered || pressed) && { backgroundColor: colors.surface2 },
        plain && (hovered || pressed) && { opacity: 0.88 },
        disabled && { opacity: 0.5 },
      ]}
    >
      {children}
    </Pressable>
  );
}

export function IconButton({ name, label, onPress, active, dot, tone = "muted" }: {
  name: string; label: string; onPress(): void; active?: boolean; dot?: boolean; tone?: Tone;
}) {
  const { colors, compact } = useUi();
  const color = useTone()(active ? "default" : tone);
  const size = compact ? 40 : 30;
  return (
    <Press label={label} onPress={onPress} active={active} style={{ width: size, height: size, borderRadius: 7, alignItems: "center", justifyContent: "center" }}>
      <Icon name={name} size={compact ? 19 : 16} color={color} />
      {dot ? <View style={{ position: "absolute", top: 5, right: 5, width: 7, height: 7, borderRadius: 4, backgroundColor: colors.statusWarning }} /> : null}
    </Press>
  );
}

export function Button({ title, onPress, primary, danger, busy, disabled, icon }: {
  title: string; onPress(): void; primary?: boolean; danger?: boolean; busy?: boolean; disabled?: boolean; icon?: string;
}) {
  const { colors, compact, base } = useUi();
  const color = primary ? colors.accentForeground : danger ? colors.statusDanger : colors.foreground;
  return (
    <Press
      plain
      label={title}
      disabled={disabled || busy}
      onPress={onPress}
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: compact ? 40 : 32,
        paddingHorizontal: 12, borderRadius: 8, borderWidth: 1,
        backgroundColor: primary ? colors.accent : colors.surface1, borderColor: primary ? colors.accent : colors.border,
      }}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={{ color, fontSize: base, fontWeight: "500" }}>{title}</Text>
    </Press>
  );
}

export function Field({ label, hint, value, onChange, placeholder, lines = 1, autoFocus, mono, onSubmit }: {
  label?: string; hint?: string; value: string; onChange(value: string): void; placeholder?: string; lines?: number;
  autoFocus?: boolean; mono?: boolean; onSubmit?(): void;
}) {
  const { colors, base } = useUi();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      {label ? <Label bold>{label}</Label> : null}
      <TextInput
        accessibilityLabel={label ?? placeholder}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        multiline={lines > 1}
        autoFocus={autoFocus}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSubmitEditing={lines === 1 ? onSubmit : undefined}
        style={[
          {
            color: colors.foreground, backgroundColor: colors.surface0, borderColor: focused ? colors.accent : colors.border,
            borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: base, lineHeight: base * 1.45,
          },
          lines > 1 && { minHeight: base * 1.45 * lines + 18, textAlignVertical: "top" },
          mono && { fontFamily: "monospace" },
          { outlineStyle: "none" } as object,
        ]}
      />
      {hint ? <Label tone="muted" size="small">{hint}</Label> : null}
    </View>
  );
}

export interface MenuItem {
  label: string;
  icon?: string;
  leading?: ReactNode;
  hint?: string;
  danger?: boolean;
  checked?: boolean;
  onPress(): void;
}

const MENU_WIDTH = 260;
/** Clears the phone's own navigation bar. Android's row of three buttons is the tallest. */
const MENU_BOTTOM = Platform.OS === "android" ? 56 : 24;

/** An anchored menu on wide layouts and a bottom sheet on phones. */
export function Menu({ items, children, label, title }: {
  items: () => MenuItem[]; label: string; title?: string; children: (open: () => void, isOpen: boolean) => ReactNode;
}) {
  const { theme, compact, colors } = useUi();
  const anchor = useRef<View>(null);
  const [place, setPlace] = useState<{ x: number; y: number; bottom: boolean } | null>(null);
  const open = useCallback(() => {
    anchor.current?.measureInWindow((x, y, width, height) => {
      const screen = windowSize();
      const bottom = y > screen.height * 0.6;
      setPlace({
        x: Math.max(8, Math.min(x + width - MENU_WIDTH, screen.width - MENU_WIDTH - 8)),
        y: bottom ? screen.height - y + 4 : y + height + 4,
        bottom,
      });
    });
  }, []);
  const box: ViewStyle = compact
    ? { position: "absolute", left: 8, right: 8, bottom: MENU_BOTTOM, maxHeight: "70%" }
    : { position: "absolute", left: place?.x, width: MENU_WIDTH, maxHeight: 380, ...(place?.bottom ? { bottom: place.y } : { top: place?.y }) };
  return (
    <View ref={anchor} collapsable={false}>
      {children(open, place !== null)}
      <NativeModal visible={place !== null} transparent animationType={compact ? "slide" : "none"} onRequestClose={() => setPlace(null)}>
        <Themed theme={theme} compact={compact}>
          <Pressable accessibilityLabel="Close menu" style={StyleSheet.absoluteFill} onPress={() => setPlace(null)} />
          <View
            accessibilityRole="menu"
            accessibilityLabel={label}
            style={[box, {
              backgroundColor: colors.surface1, borderColor: colors.border, borderWidth: 1, borderRadius: compact ? 14 : 10, padding: 4,
              shadowColor: colors.foreground, shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 6 }, elevation: 8,
            }]}
          >
            {title ? <Label tone="muted" size="small" style={{ paddingHorizontal: 10, paddingVertical: 6 }}>{title}</Label> : null}
            {/* Not Paseo's ScrollView: inside a sheet, that one scrolls the sheet behind this menu. */}
            <ScrollView keyboardShouldPersistTaps="handled">
              {(place ? items() : []).map((item) => (
                <Press
                  key={item.label}
                  label={item.label}
                  onPress={() => {
                    setPlace(null);
                    item.onPress();
                  }}
                  style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 10, paddingVertical: compact ? 12 : 7, borderRadius: 7 }}
                >
                  {item.leading ?? (item.icon ? <Icon name={item.icon} size={15} color={item.danger ? colors.statusDanger : colors.foregroundMuted} /> : null)}
                  <View style={{ flex: 1 }}>
                    <Label tone={item.danger ? "danger" : "default"} lines={1}>{item.label}</Label>
                    {item.hint ? <Label tone="muted" size="small" lines={2}>{item.hint}</Label> : null}
                  </View>
                  {item.checked ? <Icon name="Check" size={15} color={colors.foreground} /> : null}
                </Press>
              ))}
            </ScrollView>
          </View>
        </Themed>
      </NativeModal>
    </View>
  );
}

const windowSize = () => Dimensions.get("window");

/** The height of Android's keyboard while it is open. The app is drawn under it. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const shown = Keyboard.addListener("keyboardDidShow", (event) => setHeight(event.endCoordinates.height));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

/** The scrolling part of a screen. It keeps the focused field above the keyboard. */
export function Page({ children, style }: { children: ReactNode; style: ViewStyle }) {
  return (
    <View style={{ flex: 1, paddingBottom: useKeyboardHeight() }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={style} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>{children}</ScrollView>
    </View>
  );
}

export function Empty({ icon, title, body, children }: { icon: string; title: string; body: string; children?: ReactNode }) {
  const { colors } = useUi();
  return (
    <View style={{ alignItems: "center", gap: 8, paddingVertical: 40, paddingHorizontal: 24 }}>
      <Icon name={icon} size={22} color={colors.foregroundMuted} />
      <Label bold style={{ textAlign: "center" }}>{title}</Label>
      <Label tone="muted" style={{ textAlign: "center", maxWidth: 340 }}>{body}</Label>
      {children}
    </View>
  );
}

export function Loader({ label }: { label?: string }) {
  const { colors } = useUi();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 }}>
      <ActivityIndicator color={colors.foregroundMuted} />
      {label ? <Label tone="muted">{label}</Label> : null}
    </View>
  );
}

export function ProjectMark({ icon, color, size = 16 }: { icon: string; color: string; size?: number }) {
  return <Icon name={PROJECT_ICONS.includes(icon) ? icon : "Folder"} size={size} color={PROJECT_COLORS[color] ?? PROJECT_COLORS.blue} />;
}

/** What a thread is doing, as one mark: a spinner while it works, else a dot or an icon. */
export function StatusMark({ thread }: { thread: Thread }) {
  const tone = useTone();
  const group = groupOf(thread);
  if (group === "working") return <ActivityIndicator size="small" color={tone("muted")} style={{ width: 16, height: 16, transform: [{ scale: 0.7 }] }} />;
  const marks: Record<Exclude<ThreadGroup, "working">, readonly [string, Tone]> = {
    waiting: thread.status === "failed" ? ["CircleAlert", "danger"] : ["CircleHelp", "warning"],
    review: ["GitPullRequest", "success"],
    landing: ["GitMerge", "accent"],
    idle: thread.resumeAt ? ["Clock", "muted"] : ["Circle", "muted"],
    resolved: ["CircleCheck", "muted"],
  };
  const [name, color] = marks[group];
  return <Icon name={name} size={15} color={tone(color)} />;
}

export function statusText(item: Thread): string {
  if (item.resumeAt && !item.resolvedAt) return `Usage limit reached. Continues ${when(item.resumeAt)}`;
  if (item.status === "starting") return "Starting";
  if (item.status === "waiting") return "Needs your answer";
  if (item.status === "failed") return item.error ?? "Failed";
  if (item.status === "working") return "Working";
  return item.summary || "Finished";
}

export function ago(time: string): string {
  const seconds = Math.max(0, (Date.now() - Date.parse(time)) / 1000);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}
export function when(time: string): string {
  const date = new Date(time);
  const clock = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return `at ${clock}`;
  return `${date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} at ${clock}`;
}

/** Runs an RPC from an event and shows a failure as a toast. Resolves to null when it failed. */
export function useCall() {
  const toast = useToast();
  return useCallback(
    async <In extends ZodType, Out extends ZodType>(contract: PluginRpcContract<In, Out>, input: ZodInput<In>, done?: string): Promise<ZodOutput<Out> | null> => {
      try {
        const result = await app().rpc(contract, input as never);
        if (done) toast.show(done, { variant: "success" });
        return result as ZodOutput<Out>;
      } catch (error) {
        toast.error(errorText(error));
        return null;
      }
    },
    [toast],
  );
}

/** A provider's mark in the text colour. The host's own default stays black in dark themes. */
export function AgentIcon({ provider, size }: { provider: string; size: number }) {
  return <ProviderIcon provider={provider} size={size} color={useUi().colors.foreground} />;
}

/** A dialog, or a bottom sheet on phones. The sheet renders outside this tree, so it gets the theme again. */
export function Dialog({ title, open, onClose, children }: { title: string; open: boolean; onClose(): void; children: ReactNode }) {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("Render this inside Themed");
  return (
    <Modal title={title} open={open} onOpenChange={(next) => !next && onClose()}>
      <Modal.Content>
        <ThemeContext.Provider value={context}>{open ? children : null}</ThemeContext.Provider>
      </Modal.Content>
    </Modal>
  );
}
