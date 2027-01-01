import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { PluginLayoutTab, PluginWorkspaceLayout, PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";
import { handOver, returnAfterFile, takeOver } from "../client/file-return";

const tab = (id: string, panelId: string, paneId: string | null) => ({ id, panelId, paneId }) as PluginLayoutTab;
const launcher = tab("new", "paseo/new_tab", "main");
const image = tab("image", "paseo/file", null);

/** A workspace as Paseo reports it to plugins: one pane, with sheets on top of it. `active` is the tab the pane shows. */
function workspace(...sheets: PluginLayoutTab[]) {
  const listeners = new Set<() => void>();
  let state: PluginWorkspaceLayoutState;
  const show = (tabs: PluginLayoutTab[], { active = launcher.id, explorer = false } = {}) => {
    const top = tabs.filter((item) => item.paneId === null).at(-1);
    state = { panes: [{ id: "main", kind: "main", tabIds: [], activeTabId: active }], tabs: [launcher, ...tabs], focusedPaneId: "main", focusedTabId: top?.id ?? active, explorer: { visible: explorer } };
    for (const listener of [...listeners]) listener();
  };
  const archive = () => {
    state = { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } };
    for (const listener of [...listeners]) listener();
  };
  show(sheets);
  const layout = { get: () => state, subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)) } as unknown as PluginWorkspaceLayout;
  return { layout, show, archive, listeners };
}

const place = { projectId: "p1", workspaceId: "w1" };
let returns = 0;
const goBack = () => void returns++;
const never = () => () => {};
beforeEach(() => void (returns = 0));

test("closing a file that a chat opened leads back to the chat, once", () => {
  const { layout, show, listeners } = workspace(image);
  returnAfterFile(place, layout, never, goBack);
  show([image, tab("agent", "paseo/agent", "main")], { active: "agent" }); // Paseo fills in the workspace's tabs
  assert.equal(returns, 0);
  show([tab("agent", "paseo/agent", "main")], { active: "agent" });
  show([image]);
  show([]);
  assert.equal(returns, 1);
  assert.equal(listeners.size, 0);
});

test("a file opened from the file has to close too", () => {
  const { layout, show } = workspace(image);
  returnAfterFile(place, layout, never, goBack);
  const second = tab("notes", "paseo/file", null);
  show([image, second]);
  show([image]);
  assert.equal(returns, 0);
  show([]);
  assert.equal(returns, 1);
});

test("leaving a chat without opening a file leads nowhere", () => {
  for (const sheets of [[], [tab("image", "paseo/file", "main")], [tab("agent", "paseo/agent", null)]]) {
    const { layout, show, listeners } = workspace(...sheets);
    returnAfterFile(place, layout, never, goBack);
    assert.equal(listeners.size, 0);
    show([]);
  }
  assert.equal(returns, 0);
});

test("the user stays in the workspace when closing the file took them somewhere in it", () => {
  const ends: ((space: ReturnType<typeof workspace>) => void)[] = [
    ({ show }) => show([], { explorer: true }), // Show in Files
    ({ show }) => show([tab("agent", "paseo/agent", "main")], { active: "agent" }), // a notification of another chat there
    ({ archive }) => archive(),
  ];
  for (const end of ends) {
    const space = workspace(image);
    returnAfterFile(place, space.layout, never, goBack);
    end(space);
    assert.equal(space.listeners.size, 0);
  }
  assert.equal(returns, 0);
});

test("turning the phone moves the files into a pane, and closing them there leads back too", () => {
  const notes = tab("notes", "paseo/file", null);
  const inPane = (item: PluginLayoutTab) => ({ ...item, paneId: "main" });
  const { layout, show, listeners } = workspace(notes);
  returnAfterFile(place, layout, never, goBack);
  show([notes, image]);
  show([inPane(notes), inPane(image)], { active: "image", explorer: true });
  show([inPane(notes)], { active: "notes", explorer: true });
  assert.equal(returns, 0);
  show([], { explorer: true });
  assert.equal(returns, 1);
  assert.equal(listeners.size, 0);

  const other = workspace(image);
  returnAfterFile(place, other.layout, never, goBack);
  other.show([inPane(image)], { active: "image" });
  other.show([inPane(image)]); // the user went on to another tab
  other.show([]);
  assert.equal(returns, 1);
});

test("opening another project screen, or a file from another chat, ends the wait", () => {
  const first = workspace(image);
  let opened = () => {};
  returnAfterFile(place, first.layout, (listener) => ((opened = listener), () => {}), goBack);
  opened();
  first.show([]);
  assert.equal(returns, 0);

  returnAfterFile(place, workspace(image).layout, never, () => assert.fail("the earlier chat came back"));
  const second = workspace(image);
  returnAfterFile(place, second.layout, never, goBack);
  second.show([]);
  assert.equal(returns, 1);
});

test("a reload of the plugin hands the wait over, once", () => {
  const { layout, show, listeners } = workspace(image);
  returnAfterFile(place, layout, never, () => assert.fail("the stopped copy went back"));
  handOver();
  assert.equal(listeners.size, 0);
  const taken = takeOver();
  assert.deepEqual(taken, place);
  assert.equal(takeOver(), undefined);
  returnAfterFile(taken!, layout, never, goBack);
  show([]);
  assert.equal(returns, 1);

  handOver();
  assert.equal(takeOver(), undefined);
});
