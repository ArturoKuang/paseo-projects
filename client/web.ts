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
declare const document: { hidden: boolean; createElement(tag: "input"): FileInput };
declare function btoa(text: string): string;

export const canPickFiles = Platform.OS === "web";

/** Whether the user can see this screen. `onTop` is the best guess on native, which cannot measure it. */
export function isVisible(view: unknown, onTop: boolean): boolean {
  if (Platform.OS !== "web") return onTop && AppState.currentState === "active";
  // Paseo keeps earlier screens mounted but hidden, so the page being visible is not enough.
  const element = view as { checkVisibility?(): boolean } | null;
  return !document.hidden && (element?.checkVisibility?.() ?? true);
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
