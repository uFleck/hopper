import { useEffect } from "react";
import type { Settings } from "../ipc";
import "../styles/tokens-light.css";

/** Applies the theme to `<html data-theme>`; "system" follows the OS and updates live. */
export function useTheme(theme: Settings["theme"] | undefined) {
  useEffect(() => {
    if (!theme) return;
    const root = document.documentElement;
    if (theme !== "system") return void (root.dataset.theme = theme);
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => (root.dataset.theme = mq.matches ? "light" : "dark");
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
}
