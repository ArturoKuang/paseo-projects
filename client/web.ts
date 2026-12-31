import { AppState, Linking, Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface PickedFile {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
interface FileInput {
  type: string;
  multiple: boolean;
  files: ArrayLike<PickedFile> | null;
  onchange: (() => void) | null;
  click(): void;
}
declare const document: {
  hidden: boolean;
  createElement(tag: "input"): FileInput;
  addEventListener(type: string, listener: () => void, options: object): void;
  removeEventListener(type: string, listener: () => void, options: object): void;
};
declare function btoa(text: string): string;

export const canPickFiles = Platform.OS === "web";
/** Whether `holdPlace` works. A phone's chat cannot be scrolled from here. */
export const canHoldPlace = Platform.OS === "web";

/** Whether the user can see this screen. `onTop` is the best guess on native, which cannot measure it. */
export function isVisible(view: unknown, onTop: boolean): boolean {
  if (Platform.OS !== "web") return onTop && AppState.currentState === "active";
  // Paseo keeps earlier screens mounted but hidden, so the page being visible is not enough.
  const element = view as { checkVisibility?(): boolean } | null;
  return !document.hidden && (element?.checkVisibility?.() ?? true);
}

/** Runs `listener` on every input in the page. Native screens report their own touches instead. */
export function onInput(listener: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const options = { capture: true, passive: true };
  const events = ["pointerdown", "keydown", "wheel"];
  for (const event of events) document.addEventListener(event, listener, options);
  return () => {
    for (const event of events) document.removeEventListener(event, listener, options);
  };
}

interface Box {
  isConnected: boolean;
  parentElement: Box | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  getBoundingClientRect(): { bottom: number };
}
declare function requestAnimationFrame(callback: () => void): number;

/** Keeps what the user reads in place while `view` grows at its top. Call it before the change. */
export function holdPlace(view: unknown): void {
  const box = view as Box | null;
  if (Platform.OS !== "web" || !box) return;
  let scroller = box.parentElement;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) scroller = scroller.parentElement;
  if (!scroller) return;
  const place = scroller;
  const bottom = box.getBoundingClientRect().bottom;
  let height = place.scrollHeight;
  let frames = 0;
  const follow = () => {
    if (!box.isConnected) return;
    // Text and code settle over a few frames. Later moves are the user's own.
    if (place.scrollHeight !== height) {
      height = place.scrollHeight;
      place.scrollTop += box.getBoundingClientRect().bottom - bottom;
    }
    if (++frames < 12) requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}

export function pickFiles(): Promise<PickedFile[]> {
  if (!canPickFiles) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.click();
  });
}

export async function toBase64(file: PickedFile): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

declare const window: { open(url: string, target: string, features: string): unknown };
export async function openExternal(url: string): Promise<void> {
  if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
  else await Linking.openURL(url);
}
