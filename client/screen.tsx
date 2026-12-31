import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { type ReactNode, useEffect, useRef } from "react";
import { AppState, View } from "react-native";
import { markSeen } from "../shared/rpc";
import { inform, isCovered, watchScreen } from "./store";
import { Themed } from "./ui";
import { isVisible, onInput } from "./web";

const REPORT_MS = 10_000;
/** Paseo itself counts someone as away this long after their last input. */
const AWAY_MS = 180_000;

type Looking = { projectId: string; threadId?: string };
interface Mounted {
  /** What the user sees here, or null while this screen is hidden or shows no conversation. */
  looking(onTop: boolean): Looking | null;
}

/** The plugin screens that are mounted, the front one last. Phones keep the ones under it mounted. */
const mounted: Mounted[] = [];
/** Tells this app apart from the user's other devices. */
const viewer = Math.random().toString(36).slice(2);
let told: Looking | null = null;
let lastInput = 0;

/** Tells the host what the user looks at, and once when they stop, so replies notify them again. */
function report() {
  const present = Date.now() - lastInput < AWAY_MS && !isCovered();
  const now = present ? (mounted.map((screen, i) => screen.looking(i === mounted.length - 1)).findLast(Boolean) ?? null) : null;
  const message = now ? { ...now, viewer } : told ? { ...told, viewer, left: true } : null;
  told = now;
  if (message) inform(markSeen, message);
}

function active() {
  const wasAway = Date.now() - lastInput > AWAY_MS;
  lastInput = Date.now();
  if (wasAway) report();
}

function start() {
  const stops = [onInput(active), watchScreen(report)];
  const timer = setInterval(report, REPORT_MS);
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") lastInput = Date.now();
    report();
  });
  return () => {
    for (const stop of stops) stop();
    clearInterval(timer);
    appState.remove();
  };
}
let stop: (() => void) | null = null;

/** The root of every screen. While the user looks at what `looking` names, the host marks it as read and holds its notifications. */
export function Screen({ theme, layout, looking, children }: Pick<PluginScreenProps, "theme" | "layout"> & {
  looking?: Looking | null; children: ReactNode;
}) {
  const view = useRef<View>(null);
  const shown = useRef(looking);
  shown.current = looking;
  useEffect(() => {
    const screen: Mounted = { looking: (onTop) => (shown.current && isVisible(view.current, onTop) ? shown.current : null) };
    mounted.push(screen);
    stop ??= start();
    lastInput = Date.now();
    return () => {
      mounted.splice(mounted.indexOf(screen), 1);
      lastInput = Date.now();
      // Going back shows the screen below, or leaves the plugin.
      report();
      if (mounted.length > 0) return;
      stop?.();
      stop = null;
    };
  }, []);
  useEffect(report, [looking?.projectId, looking?.threadId]);
  return (
    <Themed theme={theme} compact={layout.compact}>
      <View ref={view} onTouchStart={active} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>{children}</View>
    </Themed>
  );
}
