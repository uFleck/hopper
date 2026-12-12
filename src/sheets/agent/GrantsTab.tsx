import { useEffect, useMemo, useState } from "react";
import { toHopperError, type GrantDto } from "../../ipc";
import { openEnvSettings, openSheet, selectActiveEnv, setAgentAccess, toast, useStore } from "../../store";
import { Busy, Button, Chip, Icon, Select, TextInput, confirm } from "../../ui";
import { flattenRequests } from "../../views/find/model";
import { listGrants } from "../env/api";
import { MODES, MODE_ORDER, accessOf, modeOf, type AgentMode } from "./modes";

const filters = ["All", "Auto", "Paused", "Blocked", "Ask"] as const;

export function GrantsTab() {
  const tree = useStore((s) => s.tree);
  const stage = useStore(selectActiveEnv);
  const [grants, setGrants] = useState<GrantDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<typeof filters[number]>("All");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    void listGrants().then((list) => {
      if (live) setGrants(list);
    }, (e) => {
      if (live) { setFailed(true); toast(toHopperError(e).message, "error"); }
    });
    return () => { live = false; };
  }, [tree, stage, reload]);

  const rows = useMemo(() => {
    const byId = new Map(grants?.map((g) => [g.requestId, g]));
    const term = query.trim().toLowerCase();
    return flattenRequests(tree).filter((r) =>
      [r.name, r.method, r.url, r.collection, r.note].join(" ").toLowerCase().includes(term)
    ).map((r) => {
      const g = byId.get(r.id);
      const mode = g ? modeOf(g.access, g.scope) : "ask";
      const group = g?.suspended ? "Paused" : mode === "ask" ? "Ask" : mode === "blocked" ? "Blocked" : "Auto";
      return { r, g, mode, group };
    }).sort((a, b) => Number(!a.g) - Number(!b.g) || a.r.name.localeCompare(b.r.name));
  }, [tree, grants, query]);

  const shown = rows.filter(({ group }) => filter === "All" || group === filter);
  const revocable = shown.filter(({ g }) => g).map(({ r }) => r.id);
  const selected = revocable.filter((id) => picked.has(id));
  const all = selected.length > 0 && selected.length === revocable.length;
  const change = async (ids: string[], mode: AgentMode) => {
    const meta = MODES[mode];
    if (meta.risk && !(await confirm({
      title: `Allow ${mode === "auto_any" ? "any edit" : "parameter changes"} in ${stage ?? "this workspace"}?`,
      message: <>{meta.hint}.<br /><br />{meta.risk}</>, confirmLabel: "Allow", tone: "danger",
    }))) return;
    if (ids.length > 1 && !(await confirm({ title: `Revoke ${ids.length} grants?`, message: "These requests will return to Ask in all environments.", confirmLabel: "Revoke", tone: "danger" }))) return;
    setSaving(true);
    try {
      const next = accessOf(mode);
      await setAgentAccess(ids, next.access, next.scope);
      setPicked(new Set());
    } finally {
      setSaving(false);
    }
  };

  if (failed) return <Button onClick={() => setReload((n) => n + 1)}>Retry loading grants</Button>;
  if (!grants) return <Busy />;
  return (
    <div className="ag-grants">
      <div className="grant-tools">
        <div className="grant-search">
          <Icon name="magnifying-glass" />
          <TextInput type="search" aria-label="Search grants" placeholder="Search by request, collection or notes" value={query}
            onChange={(e) => { setQuery(e.target.value); setPicked(new Set()); }} />
        </div>
        <Button size="sm" icon="sliders-horizontal" onClick={() => openSheet("environments")}>{stage ?? "No environment"}</Button>
      </div>
      <div className="grant-filters" role="group" aria-label="Filter by access">
        {filters.map((key) => <button key={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setPicked(new Set()); }}>
          {key} <span>{key === "All" ? rows.length : rows.filter((row) => row.group === key).length}</span>
        </button>)}
      </div>
      {stage === "local" && <p className="sh-help">Local loopback requests run automatically, regardless of grants.</p>}
      <div className="grant-action">
        <label className="ag-check">
          <input type="checkbox" checked={all} disabled={!revocable.length || saving} aria-label="Select visible grants"
            ref={(el) => { if (el) el.indeterminate = !all && selected.length > 0; }}
            onChange={() => setPicked(new Set(all ? [] : revocable))} />
          {selected.length ? `${selected.length} selected` : "Select grants"}
        </label>
        {selected.length ? <Button size="sm" disabled={saving} onClick={() => void change(selected, "ask")}>Revoke selected</Button>
          : <span>Auto applies here. Revoking clears all environments.</span>}
      </div>
      {!shown.length && <p className="sh-empty">No requests match this filter.</p>}
      <ul className="ag-list">
        {shown.map(({ r, g, mode }) => (
          <li key={r.id} className="ag-grant">
            <input type="checkbox" aria-label={`Select ${r.name}`} disabled={!g || saving} checked={!!g && picked.has(r.id)} onChange={() => {
              const next = new Set(picked);
              if (!next.delete(r.id)) next.add(r.id);
              setPicked(next);
            }} />
            <Chip method={r.method} />
            <div className="grant-info">
              <strong>{r.name}</strong>
              <code data-tip={r.url}>{r.collection} · {r.url}</code>
              {g?.suspended && <span>Paused · {g.pauseReason ?? "Review required"} · {MODES[mode].short}</span>}
            </div>
            {g?.pauseReason === "Host not allowed" ? (
              <Button size="sm" onClick={() => stage ? openEnvSettings(stage, r.collection) : openSheet("environments")}>Review hosts</Button>
            ) : <Select disabled={saving} className={`grant-mode tone-${g?.suspended ? "warn" : MODES[mode].tone}`}
                aria-label={`Agent access for ${r.name}`} value={g?.suspended ? "paused" : mode}
                onChange={(e) => void change([r.id], e.target.value as AgentMode)}>
                {g?.suspended && <option disabled value="paused">Review…</option>}
                {MODE_ORDER.map((k) => <option key={k} value={k}>{k === "auto" ? "Auto · as saved" : MODES[k].short}</option>)}
              </Select>}
            {g && <Button variant="ghost" size="sm" disabled={saving} aria-label={`Revoke ${r.name}`} data-tip="Return to Ask in all environments" onClick={() => void change([r.id], "ask")}>Revoke</Button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
