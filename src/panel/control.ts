import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { inTauri, type Settings } from "../ipc";

export type PanelMode = "hidden" | "tab" | "compact" | "open";

/** The mode, and the screen edge Hopper is stuck to. */
export interface PanelModeInfo {
  mode: PanelMode;
  right: boolean;
  theme?: Settings["theme"];
  notice?: { title: string; detail: string; count: number; serial: number } | null;
  /** Agent prompts waiting for the user: the newest one and how many. */
  approval?: { detail: string; count: number } | null;
}

/** User gestures the page may report. The backend decides what they do; the page can never take focus on its own. */
export type PanelGesture = "open" | "idle" | "approval";

export function panelEvent(name: PanelGesture, serial?: number): void {
  if (inTauri()) void tauriInvoke("panel_event", { name, serial: serial ?? null });
}

/** Matches the native input region to the visible edge grip. */
export function panelGrip(expanded: boolean): void {
  if (inTauri()) void tauriInvoke("panel_grip", { expanded });
}

/** Starts dragging Hopper off its edge; it snaps to the nearest one on release. Resolves when the button is released, with whether it moved; a press that did not move is a click. */
export async function panelDrag(): Promise<boolean> {
  return inTauri() ? tauriInvoke<boolean>("panel_drag") : false;
}

/** The mode the window is in now. In a browser, `?mode=tab|compact` previews the floating views and the default is the open panel. */
export async function panelMode(): Promise<PanelModeInfo> {
  if (inTauri()) {
    const info = await tauriInvoke<PanelModeInfo | null>("panel_mode");
    if (info) return info;
  }
  const asked = new URLSearchParams(window.location.search).get("mode");
  const mode: PanelMode = asked === "tab" || asked === "compact" ? asked : "open";
  return { mode, right: true };
}

export function onEdgeMode(handler: (info: PanelModeInfo) => void) {
  if (!inTauri()) return () => {};
  const subscription = listen<PanelModeInfo>("panel://mode", (e) => handler(e.payload));
  return () => void subscription.then((off) => off());
}
