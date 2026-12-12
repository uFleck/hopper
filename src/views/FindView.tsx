import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { clearSearch, nodeKeys, openOperation, openRequest, search, setNodes, setSearchMethod, setSearchTag, togglePin, usePins, useOpenNodes, useStore } from "../store";
import { SEARCH_MAX, searchMore } from "../store/specActions";
import { Button, Chip, Icon, IconButton, Select, Spinner } from "../ui";
import Facets from "./find/Facets";
import { flattenRequests, type FlatRequest } from "./find/model";
import { AccessChip, ResultRow, type RowItem } from "./find/ResultRow";
import SavedTree from "./find/SavedTree";
import { NextSteps } from "./FirstRun";
import { Sprite } from "../components/Sprite";
import { Menu } from "./find/Menu";
import { RequestPreview } from "./find/RequestPreview";
import History from "./History";
import Recent from "./Recent";
import UpdateBanner from "./UpdateBanner";
import "../styles/find.css";

type HomeTab = "recent" | "saved" | "history";

const PLACEHOLDER: Record<HomeTab, string> = {
  recent: "Search recent",
  saved: "Search requests, routes and notes",
  history: "Search history",
};

function SyntaxHint() {
  return (
    <div className="find-hint">
      <p className="find-hint-title">Search syntax</p>
      <ul>
        <li><code>post users</code> method and words</li>
        <li><code>tag:Admin</code> controller or tag</li>
        <li><code>#GetUserById</code> operation id</li>
        <li><code>path:/api/users/{"{id}"}</code> exact path</li>
      </ul>
    </div>
  );
}

export default function FindView({ inputRef }: { inputRef: RefObject<HTMLInputElement | null> }) {
  const { query, collection, tag, method, loading, result, error } = useStore((s) => s.search);
  const tree = useStore((s) => s.tree);
  const [selection, setSelection] = useState<string | null>(null);
  const recentId = useStore((s) => s.historyAll.find((h) => h.saved)?.requestId);
  const [moreBusy, setMoreBusy] = useState(false);
  const [tab, setTab] = useState<HomeTab>("saved");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const pins = usePins();
  const [folders, setFolders] = useState(false);
  const [text, setText] = useState("");
  const openNodes = useOpenNodes();

  const saved = useMemo(() => flattenRequests(tree).sort((a, b) => a.name.localeCompare(b.name)), [tree]);
  const savedById = useMemo(() => new Map<string, FlatRequest>(saved.map((r) => [r.id, r])), [saved]);
  useEffect(() => {
    if (collection && tree && !tree.collections.some((c) => c.slug === collection)) search({ collection: undefined });
  }, [tree, collection]);
  const searching = tab === "saved" && !!(query.trim() || tag || method);
  const specCount = tree?.collections.reduce((n, c) => n + c.specs.length, 0) ?? 0;

  const items = useMemo<RowItem[]>(() => {
    if (tab !== "saved") return [];
    if (!searching) {
      if (folders) return [];
      return saved.filter((r) => (!collection || r.collection === collection) && (!pinnedOnly || pins.includes(r.id)))
        .sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)))
        .map((r) => ({
          key: r.id, requestId: r.id, method: r.method, sub: r.name,
          url: r.url, text: r.url?.split("?")[0].replace(/^(\{\{[^}]+\}\}|https?:\/\/[^/]+)/, "") || "/",
          note: r.note || [r.collection, ...r.folder].join(" / "), saved: true,
          access: r.agentAccess, suspended: r.grantSuspended, orphaned: r.orphaned,
          open: () => void openRequest(r.id),
        }));
    }
    return (result?.hits ?? []).map((h): RowItem => {
      if (h.kind === "saved") {
        const flat = savedById.get(h.requestId);
        return {
          key: `s:${h.requestId}`,
          requestId: h.requestId, url: flat?.url, note: flat?.note,
          method: h.method,
          text: h.path,
          matches: h.matches,
          mono: true,
          sub: h.name,
          saved: true,
          access: h.agentAccess,
          suspended: flat?.grantSuspended,
          orphaned: flat?.orphaned,
          open: () => void openRequest(h.requestId),
        };
      }
      const flat = h.savedRequestId ? savedById.get(h.savedRequestId) : undefined;
      return {
        key: `o:${h.spec}:${h.key}`,
        method: h.method,
        text: h.path,
        matches: h.matches,
        requestId: h.savedRequestId, url: flat?.url, note: flat?.note,
        mono: true,
        sub: h.summary,
        tag: h.tags[0],
        deprecated: h.deprecated,
        saved: !!h.savedRequestId,
        access: flat?.agentAccess,
        suspended: flat?.grantSuspended,
        fromSpec: !h.savedRequestId,
        open: () => (h.savedRequestId ? void openRequest(h.savedRequestId) : void openOperation(h.collection, h.spec, h.key)),
      };
    });
  }, [searching, saved, savedById, result, tab, collection, pinnedOnly, pins, folders]);

  const preferred = selection ?? (!searching && !collection && !pinnedOnly && !pins.length ? recentId : null);
  const selected = Math.max(0, items.findIndex((item) => item.key === preferred));
  const setSelected = (index: number) => setSelection(items[index]?.key ?? null);
  useEffect(() => setSelection(null), [result, searching, tab, folders]);
  useEffect(() => {
    document.getElementById(`find-opt-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected, items]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) setSelected((selected + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      items[selected]?.open();
    } else if (e.key === "Escape" && (searching || text)) {
      e.preventDefault();
      clearSearch();
      setText("");
    }
  };

  const pickTab = (next: HomeTab) => {
    clearSearch();
    setText("");
    setTab(next);
    inputRef.current?.focus();
  };

  const total = result?.total ?? 0;
  const shown = result?.hits.length ?? 0;
  const canMore = searching && shown < Math.min(total, SEARCH_MAX);
  const noSpec = !!tree && specCount === 0;
  const keys = useMemo(() => nodeKeys(tree), [tree]);
  const anyOpen = keys.some((k) => openNodes.has(k));

  return (
    <div className="library">
      <div className="find">
        <UpdateBanner />
        <div className="catalog-bar">
          <div className="catalog-filter">
            {tab !== "saved" ? (
              <button onClick={() => pickTab("saved")}><Icon name="arrow-left" /> All requests</button>
            ) : (
              <>
                <Select className="collection-filter" aria-label="Filter by collection" value={collection ?? ""} onChange={(e) => {
                  search({ collection: e.target.value || undefined });
                  setSelection(null);
                }}>
                  <option value="">All collections</option>
                  {tree?.collections.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
                </Select>
                {searching ? <button onClick={clearSearch}><Icon name="x" /> Clear search</button> :
                  <button aria-pressed={pinnedOnly && !folders} onClick={() => {
                    setPinnedOnly(folders || !pinnedOnly);
                    setFolders(false);
                    setSelection(null);
                  }}><Sprite name="gold" />Pinned</button>}
              </>
            )}
          </div>
          {tab === "saved" && !searching && <IconButton icon="tree-structure" label="Folder view" active={folders} onClick={() => { setFolders(!folders); setPinnedOnly(false); }} />}
          <Menu label="Activity" items={[
            { key: "recent", label: "Recent", icon: "clock", onSelect: () => pickTab("recent") },
            { key: "history", label: "History", icon: "clock-counter-clockwise", onSelect: () => pickTab("history") },
          ]} trigger={(props) => <button {...props} type="button" className="ui-iconbtn" aria-label="Activity" data-tip="Recent and history"><Icon name="clock-counter-clockwise" /></button>} />
        </div>
        <div className="find-bar">
          <div className="find-input">
            <Icon name="magnifying-glass" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded={items.length > 0}
              aria-controls="find-list"
              aria-activedescendant={items.length ? `find-opt-${selected}` : undefined}
              aria-label={PLACEHOLDER[tab]}
              autoComplete="off"
              spellCheck={false}
              placeholder={PLACEHOLDER[tab]}
              value={tab === "saved" ? query : text}
              onChange={(e) => (tab === "saved" ? search({ query: e.target.value }) : setText(e.target.value))}
              onKeyDown={onKeyDown}
              autoFocus
            />
            {loading && <Spinner label="Searching" />}
            {!(tab === "saved" ? query : text) && <kbd className="find-kbd" aria-hidden="true">Ctrl K</kbd>}
          </div>
        </div>

        {searching && result && <Facets result={result} tag={tag} method={method} onTag={setSearchTag} onMethod={setSearchMethod} />}
        {(tag || method) && !result && <p className="find-status">Filtering</p>}

        {folders && !searching && tab === "saved" && keys.length > 0 && (
          <button type="button" className="find-collapse" onClick={() => setNodes(keys, !anyOpen)}>
            <Icon name={anyOpen ? "arrows-in-line-vertical" : "arrows-out-line-vertical"} />
            {anyOpen ? "Collapse all" : "Expand all"}
          </button>
        )}

        <div className="find-scroll">
          {tab === "saved" && !searching && saved.length === 0 && !noSpec && (
            <div className="find-empty">
              <p>No saved requests yet. Search the {tree?.collections.reduce((n, c) => n + c.specs.reduce((m, s) => m + s.operationCount, 0), 0)} operations from your spec and open one.</p>
              <SyntaxHint />
            </div>
          )}

          {tab === "recent" && <Recent query={text} />}
          {tab === "history" && <History query={text} />}
          {folders && !searching && saved.length > 0 && tab === "saved" && <SavedTree collections={tree?.collections.filter((c) => !collection || c.slug === collection) ?? []} />}

          {searching && error && <p className="find-status is-err" role="alert">{error.message}</p>}

          {searching && !error && result && (
            <p className="find-status" aria-live="polite">
              {total} match{total === 1 ? "" : "es"}
              {shown < total && ` (showing ${shown})`}
            </p>
          )}

          {searching && !error && result && result.hits.length === 0 && !loading && (
            <div className="find-empty">
              <p>Nothing matches{query.trim() ? <> <b>{query.trim()}</b></> : " those filters"}.</p>
              {(tag || method) && (
                <Button size="sm" onClick={() => (setSearchTag(null), setSearchMethod(null))}>Clear filters</Button>
              )}
              <SyntaxHint />
            </div>
          )}

          {tab === "saved" && !searching && !folders && !items.length && saved.length > 0 && (
            <p className="find-empty">{pinnedOnly ? "No pinned requests here." : "No requests in this collection."}</p>
          )}
          {items.length > 0 && (
            <ul id="find-list" className="find-list" role="listbox" aria-label="Results">
              {items.map((it, i) => searching ? (
                <ResultRow key={it.key} item={it} index={i} selected={i === selected} onHover={setSelected} />
              ) : (
                <li key={it.key} id={"find-opt-" + i} role="option" aria-selected={i === selected} className="catalog-row">
                  <button className="catalog-request" onClick={() => matchMedia("(max-width: 759px)").matches ? it.open() : setSelected(i)} onDoubleClick={it.open}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); it.open(); } }}>
                    <Chip method={it.method} />
                    <span className="catalog-caption">
                      <b>{it.sub}</b>
                      <span><code>{it.text}</code>{it.note && <span>{it.note}</span>}</span>
                    </span>
                    {it.orphaned && <Chip tone="warn">orphan</Chip>}
                    {it.access && (it.suspended || it.access !== "ask") && <AccessChip access={it.access} suspended={it.suspended} />}
                  </button>
                  <IconButton icon="push-pin" active={pins.includes(it.key)} label={pins.includes(it.key) ? "Unpin" : "Pin"} onClick={() => {
                    setSelected(i);
                    togglePin(it.key);
                  }} />
                </li>
              ))}
            </ul>
          )}

          {/* Below the saved requests, so a workspace with requests but no spec still shows them. */}
          {tab === "saved" && !searching && noSpec && saved.length === 0 && <NextSteps specImported={false} />}

          {canMore && (
            <div className="find-more">
              <Button
                loading={moreBusy}
                onClick={() => {
                  setMoreBusy(true);
                  void searchMore().finally(() => setMoreBusy(false));
                }}
              >
                Show more ({shown} of {Math.min(total, SEARCH_MAX)})
              </Button>
              {total > SEARCH_MAX && <span className="find-more-hint">Refine the search to reach the rest.</span>}
            </div>
          )}
        </div>
      </div>
      {tab === "saved" && (!folders || searching) && <RequestPreview item={items[selected]} />}
    </div>
  );
}
