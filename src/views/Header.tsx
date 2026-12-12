import { Mascot } from "../components/Mascot";
import WindowControls from "../components/WindowControls";
import { useMascot } from "../components/useMascot";
import { closeWorkspace, openRun, openSheet, selectActiveEnv, setActiveEnv, useStore } from "../store";
import { Icon } from "../ui";
import { EnvPicker } from "./EnvPicker";
import { Menu, type MenuItem } from "./find/Menu";
import UpdateButton from "./UpdateButton";
import "../styles/header.css";

export default function Header() {
  const workspace = useStore((s) => s.workspace);
  const ready = useStore((s) => s.ready);
  const approvals = useStore((s) => s.approvals.length);
  const hasWorkspace = !!workspace;
  const active = useStore(selectActiveEnv);
  const mascot = useMascot();
  const latest = useStore((s) => s.route === "find" ? s.historyAll[0] : undefined);

  const menu: MenuItem[] = [
    { key: "collections", label: "Collections", icon: "folders", onSelect: () => openSheet("collections") },
    { key: "environments", label: "Environments", icon: "sliders-horizontal", onSelect: () => openSheet("environments") },
    {
      key: "agent",
      label: "Agent access",
      icon: "robot",
      onSelect: () => openSheet("agent"),
      trailing: approvals > 0 ? <span className="hdr-badge" aria-label={`${approvals} pending`}>{approvals}</span> : undefined,
    },
    { key: "settings", label: "Settings", icon: "gear", onSelect: () => openSheet("settings") },
    ...(active ? [{ key: "clear-env", label: "Clear environment", icon: "prohibit", onSelect: () => void setActiveEnv(null) }] : []),
    { key: "switch", label: "Switch workspace", icon: "swap", separated: true, onSelect: () => void closeWorkspace() },
  ];

  return (
    <header className="panel-header hdr" data-tauri-drag-region="">
      <span className="hdr-mark" data-tauri-drag-region="">
        <Mascot state={mascot} />
      </span>
      <div className="panel-title" data-tauri-drag-region="">
        <span className="hdr-brand" data-tauri-drag-region="">Hopper</span>
        <span className="workspace-name" data-tauri-drag-region="">{workspace?.name ?? (ready ? "No workspace" : "Loading")}</span>
      </div>
      <UpdateButton />
      {hasWorkspace && latest && <button type="button" className="latest" onClick={() => void openRun(latest)} data-tip={latest.name} aria-label="Latest response">
        <Icon name="pulse" /><span>Latest response</span>
      </button>}
      {hasWorkspace && <EnvPicker />}
      <Menu
        label="Menu"
        items={hasWorkspace ? menu : menu.filter((m) => m.key === "agent" || m.key === "settings")}
        trigger={(props) => (
          <span className="hdr-menu-btn">
            <button {...props} type="button" className="ui-iconbtn" aria-label="Menu" data-tip="Menu">
              <Icon name="list" />
            </button>
            {approvals > 0 && <span className="hdr-warn-dot hdr-menu-dot" aria-hidden="true" />}
          </span>
        )}
      />
      <WindowControls />
    </header>
  );
}
