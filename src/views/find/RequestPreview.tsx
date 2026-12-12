import { useEffect, useState } from "react";
import { invoke, type HistoryRow, type RunResult } from "../../ipc";
import { openRun, useStore } from "../../store";
import { Button, Chip, Icon, statusTone } from "../../ui";
import { ResponseArt } from "../../components/ResponseArt";
import { PrismScene } from "../../components/PrismScene";
import { CodeView } from "../response/CodeView";
import { formatMs, timeAgo } from "../response/format";
import { prettyJson } from "../request/logic";
import type { RowItem } from "./ResultRow";

function LastResponse({ row }: { row: HistoryRow }) {
  const [run, setRun] = useState<RunResult | null>();
  const { id, requestId, sizeBytes } = row;
  useEffect(() => {
    if (sizeBytes > 256_000) return;
    let active = true;
    const timer = setTimeout(() => {
      void invoke("history_get", { id, requestId }).then(
        (result) => { if (active) setRun(result); },
        () => { if (active) setRun(null); },
      );
    }, 120);
    return () => { active = false; clearTimeout(timer); };
  }, [id, requestId, sizeBytes]);

  const body = run?.body.slice(0, 16000);
  return (
    <section className="preview-response">
      <button type="button" className="preview-meta" onClick={() => void openRun(row)} data-tip="Open this run">
        <ResponseArt status={row.status} /> Response <Chip tone={statusTone(row.status)}>{row.status || "Failed"} {run?.statusText}</Chip>
        <span>{row.env} · {formatMs(row.totalMs)} · {timeAgo(row.sentAt)}</span><Icon name="arrow-up-right" />
      </button>
      {body && run ? (
        <CodeView wrap kind={run.kind} value={run.kind === "json" ? prettyJson(body) ?? body : body} />
      ) : <p>{sizeBytes > 256_000 ? "Open this run to see the full response." : run === undefined ? "Loading…" : run === null ? "Response unavailable" : "No text body"}</p>}
      {run && (run.truncated || run.body.length > 16000) && <small>Showing the start of the response</small>}
    </section>
  );
}

export function RequestPreview({ item }: { item?: RowItem }) {
  const browsing = useStore((s) => s.route === "find");
  const row = useStore((s) => item?.requestId ? s.historyAll.find((h) => h.requestId === item.requestId) : undefined);
  const showScene = useStore((s) => s.settings?.showMascot ?? true);
  if (!browsing) return null;
  return (
    <aside className="request-preview" aria-label="Request preview">
      {showScene && <PrismScene />}
      {item ? (
        <div className="preview-content" key={item.key}>
          <div className="preview-title">
            <h2>{item.sub || item.text}</h2>
            <Button variant="primary" onClick={item.open}>Open <Icon name="arrow-up-right" /></Button>
          </div>
          <div className="preview-path"><Chip method={item.method} /><code>{item.url ?? item.text}</code></div>
          {row ? <LastResponse key={row.id} row={row} /> :
            <div className="preview-note"><b>{item.fromSpec ? "From OpenAPI" : "No response yet"}</b>
              {item.note && <p>{item.note}</p>}
            </div>}
        </div>
      ) : <div className="preview-note">Select a request to preview it here.</div>}
    </aside>
  );
}
