import { useEffect, useState } from "react";
import { useTheme } from "../components/useTheme";
import { inTauri } from "../ipc";
import { HopperMark } from "../components/HopperMark";
import { onEdgeMode, panelDrag, panelEvent, panelGrip, panelMode, type PanelModeInfo } from "../panel/control";
import "../styles/floating.css";

/** The grip expands into the desktop from its docked edge. */
function Tab({ onClick }: { onClick: () => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const expanded = hovered || focused || dragging;
  useEffect(() => panelGrip(expanded), [expanded, dragging]);

  return (
    <button
      type="button"
      className={expanded ? "fh-tab is-expanded" : "fh-tab"}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={(e) => setFocused(e.currentTarget.matches(":focus-visible"))}
      onBlur={() => setFocused(false)}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        setDragging(true);
        void panelDrag().then((moved) => {
          if (moved) setHovered(false);
          else onClick();
        }, () => setHovered(false)).finally(() => setDragging(false));
      }}
      onClick={(e) => { if (e.detail === 0) onClick(); }}
      aria-label="Open Hopper"
    >
      <span className="fh-tab-nub" aria-hidden="true" />
      {expanded && <HopperMark size={36} />}
    </button>
  );
}

/** Waits for the user: no timer, no dismiss. Answered in the desktop, which a click brings forward. */
function ApprovalPill({ approval }: { approval: NonNullable<PanelModeInfo["approval"]> }) {
  return (
    <div className="fh-pill is-approval" role="alert">
      <button type="button" className="fh-pill-main" onClick={() => panelEvent("approval")}>
        <HopperMark size={36} />
        <span className="fh-pill-text">
          <strong className="fh-pill-title">
            {approval.count > 1 ? approval.count + " approvals waiting" : "Approval needed"}
          </strong>
          <span className="fh-pill-detail">{approval.detail}</span>
        </span>
      </button>
    </div>
  );
}

function Pill({ notice }: Pick<PanelModeInfo, "notice">) {
  const [paused, setPaused] = useState(false);
  const serial = notice?.serial;
  useEffect(() => {
    if (!serial || paused) return;
    const timer = setTimeout(() => panelEvent("idle", serial), 8000);
    return () => clearTimeout(timer);
  }, [serial, paused]);

  return (
    <div className="fh-pill" role="status" onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}>
      <button type="button" className="fh-pill-main" onClick={() => panelEvent("open", notice?.serial)}>
        <HopperMark size={36} />
        <span className="fh-pill-text">
          <strong className="fh-pill-title">
            {notice ? notice.count > 1 ? notice.count + " requests" : notice.title === "Saved" ? "Request saved" : "Agent response" : "Hopper"}
          </strong>
          <span className="fh-pill-detail">{notice ? notice.title + " · " + notice.detail : "Ready"}</span>
        </span>
      </button>
      {notice && !paused && <i key={notice.serial} className="fh-clock" aria-hidden="true" />}
      {notice && <button type="button" className="fh-pill-close" aria-label="Dismiss" onClick={() => panelEvent("idle", notice.serial)}><i className="ph ph-x" aria-hidden="true" /></button>}
    </div>
  );
}

export function EdgeWindow() {
  const [info, setInfo] = useState<PanelModeInfo>({ mode: "hidden", right: true });
  useTheme(info.theme);
  useEffect(() => {
    let current = true;
    const off = onEdgeMode((next) => { current = false; setInfo(next); });
    void panelMode().then((next) => {
      if (current) setInfo(!inTauri() && next.mode === "compact"
        ? { ...next, notice: { title: "200", detail: "Get user", count: 2, serial: 1 } } : next);
    });
    return () => { current = false; off(); };
  }, []);
  if (info.mode !== "tab" && info.mode !== "compact") return null;
  return (
    <div className={"fh fh--" + info.mode + (info.right ? " is-right" : " is-left") + (inTauri() ? "" : " is-preview")}>
      {info.mode === "compact"
        ? info.approval ? <ApprovalPill approval={info.approval} /> : <Pill notice={info.notice} />
        : <Tab onClick={() => panelEvent("open")} />}
    </div>
  );
}
