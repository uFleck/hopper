import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/schibsted-grotesk/400.css";
import "@fontsource/schibsted-grotesk/500.css";
import "@fontsource/schibsted-grotesk/600.css";
import "@fontsource/schibsted-grotesk/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/pixelify-sans/400.css";
import "@fontsource/pixelify-sans/600.css";
import "@phosphor-icons/web/regular/style.css";
import "./styles/tokens.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { inTauri } from "./ipc";
import "./styles/panel.css";
import { EdgeWindow } from "./views/FloatingHopper";

const params = new URLSearchParams(window.location.search);
const edge = inTauri() ? getCurrentWindow().label === "edge" : ["tab", "compact"].includes(params.get("mode") ?? "");

const root = ReactDOM.createRoot(document.getElementById("root")!);
if (edge) {
  root.render(<React.StrictMode><EdgeWindow /></React.StrictMode>);
} else {
  // The background widget never needs CodeMirror, the store or the workspace UI.
  void import("./App").then(({ default: App }) => root.render(<React.StrictMode><App /></React.StrictMode>));
}
