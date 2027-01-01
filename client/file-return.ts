import type { PluginWorkspaceLayout, PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";

/** The conversation to come back to, and the workspace that Paseo shows its files in. */
export interface Place {
  projectId: string;
  threadId?: string;
  workspaceId: string;
}

let waiting: { place: Place; stop: () => void } | null = null;

/** Survives a reload of the plugin, which starts a new copy of this module. */
const HANDOVER = Symbol.for("paseo-projects/return-after-file");

/** Call this as the plugin stops. A file that is still open then leads back through the plugin's next copy. */
export function handOver() {
  if (waiting) Reflect.set(globalThis, HANDOVER, waiting.place);
  waiting?.stop();
}

/** The place that the plugin's previous copy was waiting to go back to, once. */
export function takeOver(): Place | undefined {
  const place = Reflect.get(globalThis, HANDOVER) as Place | undefined;
  Reflect.deleteProperty(globalThis, HANDOVER);
  return place;
}

/** The tab that the workspace shows under its sheets. */
const underneath = (state: PluginWorkspaceLayoutState) => state.panes.find((pane) => pane.id === state.focusedPaneId)?.activeTabId;

/**
 * Call this as a chat leaves the screen. On phones, Paseo opens a file from a chat in a sheet over the
 * chat's own workspace, and takes the plugin's screen off the history to get there. Closing the file
 * would then leave the user in a workspace they never opened, so `goBack` runs once it closes.
 * If Paseo shows the file over the chat instead, the workspace has no focused file here and this does nothing.
 *
 * `onPluginScreen` tells when the user opens one of this plugin's screens by another way.
 */
export function returnAfterFile(place: Place, layout: PluginWorkspaceLayout, onPluginScreen: (listener: () => void) => () => void, goBack: (place: Place) => void) {
  const start = layout.get();
  // A tab without a pane is in a sheet. Wide windows open files in a pane, beside the user's other tabs.
  const file = start.tabs.find((tab) => tab.id === start.focusedTabId && tab.paneId === null && tab.panelId === "paseo/file");
  if (!file) return;
  waiting?.stop();
  /** The file, and what the user opened from it. */
  const files = new Set([file.id]);
  let under = underneath(start);
  /** The file on screen, once turning the phone has moved the sheets into a pane. They stay there until closed. */
  let inPane: string | null = null;
  const stop = () => {
    waiting = null;
    offLayout();
    offScreen();
  };
  const offLayout = layout.subscribe(() => {
    const now = layout.get();
    const sheets = now.tabs.filter((tab) => tab.paneId === null);
    if (sheets.length > 0) {
      for (const sheet of sheets) files.add(sheet.id);
      // Paseo can fill in the workspace's own tabs while the file is open.
      under = underneath(now);
      return;
    }
    if (now.focusedTabId && files.has(now.focusedTabId)) {
      inPane = now.focusedTabId;
      return;
    }
    stop();
    if (now.panes.length === 0) return; // The workspace is gone.
    const closed = inPane
      ? !now.tabs.some((tab) => tab.id === inPane)
      // Opening another chat of the workspace, or "Show in Files", closes the sheet too.
      : underneath(now) === under && !now.explorer.visible;
    if (closed) goBack(place);
  });
  const offScreen = onPluginScreen(stop);
  waiting = { place, stop };
}
