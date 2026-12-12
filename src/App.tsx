import { useEffect, useRef, useState } from "react";
import { inTauri } from "./ipc";
import { listen } from "@tauri-apps/api/event";
import CollectionsSheet from "./sheets/CollectionsSheet";
import Sheets from "./sheets/Sheets";
import { startUpdateChecks } from "./updater";
import { initStore, selectActiveEnv, useStore } from "./store";
import { Busy, ConfirmHost, ContextMenu, ToastHost, Tooltip } from "./ui";
import type { MenuItem } from "./views/find/Menu";
import ApprovalPrompt from "./views/ApprovalPrompt";
import FindView from "./views/FindView";
import { EnvGuard } from "./views/EnvPicker";
import FirstRun from "./views/FirstRun";
import Header from "./views/Header";
import RequestView from "./views/RequestView";

import "./styles/ui.css";
import "./styles/tooltip.css";
import "./styles/desktop.css";
import "./styles/workspace.css";

/** Text fields and the code editor: the targets that get the edit menu. */
const EDITABLE = "input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]):not([type=color]):not([type=file]), textarea, [contenteditable]:not([contenteditable=false]), .cm-content";

/** Cut, Copy, Paste and Select all. execCommand keeps the field's own input handling (undo, CodeMirror, React state). */
function editItems(field: HTMLElement): MenuItem[] {
  const input = field as HTMLInputElement;
  const locked = input.readOnly === true || input.disabled === true;
  const run = (command: string) => () => {
    field.focus();
    document.execCommand(command);
  };
  const paste = async () => {
    field.focus();
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return; // The WebView refused the clipboard: nothing to paste, and no message.
    }
    if (text) document.execCommand("insertText", false, text);
  };
  return [
    { key: "cut", label: "Cut", icon: "scissors", disabled: locked, onSelect: run("cut") },
    { key: "copy", label: "Copy", icon: "copy", onSelect: run("copy") },
    { key: "paste", label: "Paste", icon: "clipboard-text", disabled: locked, onSelect: () => void paste() },
    { key: "all", label: "Select all", icon: "selection-all", separated: true, onSelect: run("selectAll") },
  ];
}

export default function App() {
  const searchBox = useRef<HTMLInputElement>(null);
  const workspace = useStore((s) => s.workspace);
  const ready = useStore((s) => s.ready);
  const route = useStore((s) => s.route);
  const requestKey = useStore((s) => s.draft?.doc.id || s.draft?.doc.source?.key);
  const illustrate = useStore((s) => s.settings?.showMascot ?? true);
  const envKind = useStore(selectActiveEnv) ?? undefined;
  const [edit, setEdit] = useState<{ x: number; y: number; field: HTMLElement } | null>(null);

  // Rows that handle a right-click call preventDefault first, so only unhandled clicks reach this. Production hides the browser menu; dev keeps it for the inspector.
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      const field = e.target instanceof Element ? e.target.closest<HTMLElement>(EDITABLE) : null;
      if (field) setEdit({ x: e.clientX, y: e.clientY, field });
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && searchBox.current?.offsetWidth) {
        e.preventDefault();
        searchBox.current.focus();
        searchBox.current.select();
      }
    };
    window.addEventListener("keydown", onKey);
    const summon = inTauri() && listen("panel://summon", () => searchBox.current?.focus());
    startUpdateChecks();
    const dispose = initStore();
    return () => {
      window.removeEventListener("keydown", onKey);
      if (summon) void summon.then((off) => off());
      dispose();
    };
  }, []);

  return (
    <>
      <main className="panel" data-art={illustrate} data-env={envKind}>
        <Header />
        {ready && workspace && <EnvGuard />}

        {!ready ? (
          <Busy label="Loading" />
        ) : !workspace ? (
          <FirstRun />
        ) : (
          <>
            <div className="browse" hidden={route === "request"}>
              <FindView key={workspace.path} inputRef={searchBox} />
            </div>
            {route === "request" && <RequestView key={requestKey} />}
          </>
        )}

        <CollectionsSheet />
        <Sheets />
        <ApprovalPrompt />

        <ToastHost />
        <ConfirmHost />
      </main>

      {edit && <ContextMenu x={edit.x} y={edit.y} items={editItems(edit.field)} label="Edit" onClose={() => setEdit(null)} />}
      <Tooltip />
    </>
  );
}
