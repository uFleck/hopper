/* Actions: plain functions that call `invoke` and update the store. Rust owns the truth; the store is a cache. */
import {
  invoke,
  listen,
  isHopperError,
  toHopperError,
  type ApprovalDecision,
  type HopperError,
  type Method,
  type RequestDoc,
  type RunResult,
  type Settings,
} from "../ipc";
import { checkForUpdates } from "../updater";
import { debounced, latestWins } from "./latest";
import {
  draftFromDto,
  draftMeetsDisk,
  draftSaved,
  isDirty,
  applyEdit,
  applyMove,
  newRun,
  pruneRuns,
  revertDraft,
  runFailed,
  runFinished,
  runProgress,
  type DraftState,
  type Route,
  type AgentTab,
  type SheetName,
} from "./reducers";
import { scopeTargets, targetKey, withVariable } from "./scopes";
import { initialSearch, initialState, store, type CollectionTab, type Toast, type ToastKind } from "./state";
import type { Auth, CollectionAuthDto, NameValue, Stage, VarTargetDto, VariablesDto } from "../ipc/types";
import { confirm } from "../ui/overlays";

const { getState, setState } = store;

export const SEARCH_DEBOUNCE_MS = 120;
export const ACTIVITY_CAP = 200;

/** Runs a command and shows an in-app error toast if it fails; returns `undefined` on failure. */
async function guarded<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (e) {
    toast(toHopperError(e).message, "error");
    return undefined;
  }
}

// ----------------------------------------------------------------------------------------- toasts

let toastSeq = 0;

export function toast(message: string, kind: ToastKind = "info", extra: Partial<Pick<Toast, "undo" | "ttl">> = {}): string {
  const id = `toast-${++toastSeq}`;
  const ttl = extra.ttl ?? (kind === "error" ? 8000 : extra.undo ? 10000 : 3500);
  setState((s) => ({ toasts: [...s.toasts, { id, kind, message, ttl, undo: extra.undo }] }));
  return id;
}

export function dismissToast(id: string) {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function dismissError() {
  setState({ error: null });
}

// ---------------------------------------------------------------------------------- navigation

export const setRoute = (route: Route) => setState({ route });
export const openSheet = (sheet: SheetName) => setState({ sheet, agentTab: null });
export const openAgentSheet = (agentTab: AgentTab) => setState({ sheet: "agent", agentTab });
export const closeSheet = () => setState({ sheet: null });
/** Opens the Environments sheet on one stage's section of an application (allowed hosts, TLS, everything about it). */
export const openEnvSettings = (stage: Stage, application: string) => setState({ sheet: "environments", agentTab: null, envFocus: { stage, application } });
/** Opens the Collections sheet on one collection and tab. */
export const openCollection = (slug: string, tab: CollectionTab = "requests") => setState({ sheet: "collections", agentTab: null, collectionFocus: { slug, tab } });
export const clearEnvFocus = () => setState({ envFocus: null });
export const clearCollectionFocus = () => setState({ collectionFocus: null });

// -------------------------------------------------------------------------------------- workspace

// MCP can change the active workspace while a request is being edited.
// Keep unsaved work in memory and restore it only in its own workspace.
const pendingDrafts = new Map<string, DraftState>();

export async function loadWorkspace() {
  const [workspace, recentWorkspaces] = await Promise.all([invoke("workspace_current"), invoke("workspace_recent")]);
  const previous = getState();
  if (previous.workspace?.path !== workspace?.path) {
    if (previous.draft?.dirty && previous.workspace) {
      pendingDrafts.set(previous.workspace.path, { ...previous.draft, saving: false, runId: null });
    }
    const draft = workspace ? pendingDrafts.get(workspace.path) ?? null : null;
    if (workspace) pendingDrafts.delete(workspace.path);
    searchTimer.cancel();
    searchTicket.invalidate();
    setState({
      workspace, recentWorkspaces, draft, route: draft ? "request" : "find", sheet: null,
      runs: {}, history: {}, historyAll: [], search: initialSearch, tree: null, recent: [],
      environments: [], scopeVars: {}, collectionAuth: {}, addingVariable: null, collectionFocus: null, envFocus: null,
    });
    if (draft) void reconcileDraftWithDisk();
  } else {
    setState({ workspace, recentWorkspaces });
  }
  if (workspace) await Promise.all([refreshTree(), refreshRecent(), refreshHistory(), refreshEnvironments()]);
  else setState({ tree: null, recent: [], historyAll: [], environments: [] });
}

export async function openWorkspace(path: string) {
  const ws = await guarded(() => invoke("workspace_open", { path }));
  if (!ws) return;
  await loadWorkspace();
}

export async function initWorkspace(path: string, name: string) {
  const ws = await guarded(() => invoke("workspace_init", { path, name }));
  if (ws) await loadWorkspace();
}

/** Opens the native folder picker, then the chosen folder. */
export async function pickAndOpenWorkspace() {
  const path = await guarded(() => invoke("workspace_pick_folder"));
  if (path) await openWorkspace(path);
}

export async function closeWorkspace() {
  await guarded(() => invoke("workspace_close"));
  await loadWorkspace();
}

async function workspaceChanged() {
  const ws = await invoke("workspace_current");
  const current = getState().workspace;
  if (ws?.path !== current?.path || ws?.name !== current?.name) {
    await loadWorkspace();
    return;
  }
  if (!ws) return;
  await Promise.all([refreshTree(), refreshRecent(), refreshHistory(), refreshEnvironments(), refreshScopeVars(), reconcileDraftWithDisk()]);
}

export async function refreshTree() {
  const tree = await guarded(() => invoke("tree_get"));
  if (tree) setState({ tree });
}

export async function refreshRecent() {
  const recent = await guarded(() => invoke("recent_list"));
  if (recent) setState({ recent });
}

export async function createCollection(name: string): Promise<string | undefined> {
  const slug = await guarded(() => invoke("collection_create", { name }));
  await refreshTree();
  return slug;
}

export async function createFolder(collection: string, parent: string[], name: string) {
  const slug = await guarded(() => invoke("folder_create", { collection, parent, name }));
  await refreshTree();
  return slug;
}

// ------------------------------------------------------------------------------------ environments

export async function refreshEnvironments() {
  const environments = await guarded(() => invoke("environment_list"));
  if (environments) setState({ environments });
}

/** Switches the active environment; optimistic, and re-read from the backend afterwards. */
export async function setActiveEnv(stage: Stage | null) {
  setState((s) => ({ environments: s.environments.map((e) => ({ ...e, active: e.stage === stage })) }));
  await guarded(() => invoke("environment_set_active", { stage }));
  await refreshEnvironments();
}

// ------------------------------------------------------------------------------- scoped variables

/** Reads one scope's variables into the store. Quiet on failure: a missing request or collection just has none. */
export async function loadVariables(target: VarTargetDto): Promise<VariablesDto | undefined> {
  try {
    const dto = await invoke("variables_get", { target });
    setState((s) => ({ scopeVars: { ...s.scopeVars, [targetKey(target)]: dto } }));
    return dto;
  } catch {
    return undefined;
  }
}

/** Re-reads every scope the open request resolves against: workspace, collection, folders, the request. */
export async function refreshScopeVars() {
  const d = getState().draft;
  if (!d) return;
  const saved = d.base.revision !== null && d.doc.id ? d.doc.id : null;
  await Promise.all(scopeTargets(d.base.collection, d.base.folder, saved).map((t) => loadVariables(t.target)));
}

/** Replaces one scope's variables; a failure shows as a toast. `expectedRevision` guards against a stale overwrite. */
export async function saveVariables(target: VarTargetDto, variables: NameValue[], expectedRevision: string | null): Promise<boolean> {
  const saved = await guarded(() => invoke("variables_save", { input: { target, variables, expectedRevision: expectedRevision ?? undefined } }));
  if (saved) setState((s) => ({ scopeVars: { ...s.scopeVars, [targetKey(target)]: saved } }));
  return !!saved;
}

// ------------------------------------------------------------------------------- collection auth

/** Reads one collection's auth into the store. Quiet on failure, like `loadVariables`. */
export async function loadCollectionAuth(slug: string): Promise<CollectionAuthDto | undefined> {
  try {
    const dto = await invoke("collection_auth_get", { slug });
    setState((s) => ({ collectionAuth: { ...s.collectionAuth, [slug]: dto } }));
    return dto;
  } catch {
    return undefined;
  }
}

/** Replaces one collection's auth; a failure shows as a toast. `expectedRevision` guards against a stale overwrite. */
export async function saveCollectionAuth(slug: string, auth: Auth, expectedRevision: string | null): Promise<boolean> {
  const saved = await guarded(() => invoke("collection_auth_save", { input: { slug, auth, expectedRevision: expectedRevision ?? undefined } }));
  if (saved) setState((s) => ({ collectionAuth: { ...s.collectionAuth, [slug]: saved } }));
  return !!saved;
}

/** Sets one variable in a scope, on top of what is on disk now. */
export async function setVariable(target: VarTargetDto, name: string, value: string): Promise<boolean> {
  const current = await guarded(() => invoke("variables_get", { target }));
  if (!current) return false;
  return saveVariables(target, withVariable(current.variables, name, value), current.revision);
}

export const promptAddVariable = (name: string) => setState({ addingVariable: name });
export const dismissAddVariable = () => setState({ addingVariable: null });

// ----------------------------------------------------------------------------------------- requests

export async function openRequest(id: string) {
  const dto = await guarded(() => invoke("request_get", { id }));
  if (!dto) return;
  setState({ draft: draftFromDto(dto), route: "request" });
  void loadHistory(id);
}

/** Opens a spec operation as an unsaved draft. */
export async function openOperation(collection: string, spec: string, key: string) {
  const dto = await guarded(() => invoke("operation_open", { collection, spec, key }));
  if (dto) setState({ draft: draftFromDto(dto), route: "request" });
}

/** Leaves the request view. The caller asks first when `draft.dirty` (with the in-app dialog). */
export function closeRequest() {
  setState({ draft: null, route: "find" });
}

const updateDraft = (fn: (d: DraftState) => DraftState) =>
  setState((s) => (s.draft ? { draft: fn(s.draft) } : {}));

export const editDraft = (patch: Partial<RequestDoc>) => updateDraft((d) => applyEdit(d, patch));
/** "Undo all" next to Save: discards every unsaved change. */
export const undoAll = () => updateDraft(revertDraft);
export const setDraftLocation = (collection: string | null, folder: string[]) => updateDraft((d) => applyMove(d, collection, folder));

/** Saves the draft with `expectedRevision`. On `revision_conflict` the draft shows the conflict banner instead of failing. */
export async function saveRequest(opts: { overwrite?: boolean } = {}): Promise<boolean> {
  const d = getState().draft;
  if (!d || d.saving || d.base.readOnly) return false;
  const collection = d.collection ?? getState().tree?.collections[0]?.slug ?? null;
  if (!collection) {
    toast("Create a collection first, then save.", "error");
    return false;
  }
  const sentDoc = d.doc;
  updateDraft((x) => ({ ...x, saving: true, saveError: null }));
  try {
    const saved = await invoke("request_save", {
      doc: sentDoc,
      collection,
      folder: d.folder,
      expectedRevision: opts.overwrite || d.expectedRevision === null ? undefined : d.expectedRevision,
    });
    updateDraft((x) => draftSaved(x, saved, sentDoc));
    void refreshTree();
    return true;
  } catch (e) {
    const err = toHopperError(e);
    if (err.code === "revision_conflict") updateDraft((x) => ({ ...x, saving: false, conflict: true, saveError: null }));
    else updateDraft((x) => ({ ...x, saving: false, saveError: err }));
    return false;
  }
}

/** Conflict or external-change banner, "Reload": drop my edits and take what is on disk. */
export async function reloadDraft() {
  const id = getState().draft?.doc.id;
  if (!id) return;
  const dto = await guarded(() => invoke("request_get", { id }));
  if (dto) updateDraft((d) => ({ ...draftFromDto(dto), runId: d.runId }));
}

/** Banner, "Keep mine": adopt the disk revision as the base so the next save goes through, keeping my edits. */
export async function keepMine() {
  const id = getState().draft?.doc.id;
  if (!id) return;
  const dto = await guarded(() => invoke("request_get", { id }));
  if (!dto) return;
  updateDraft((d) => {
    const next = { ...d, base: dto, expectedRevision: dto.revision, conflict: false, external: false };
    return { ...next, dirty: true };
  });
}

export async function deleteRequest(id: string) {
  const res = await guarded(() => invoke("request_delete", { id }));
  if (!res) return;
  const name = getState().draft?.doc.id === id ? getState().draft?.doc.name : undefined;
  if (getState().draft?.doc.id === id) closeRequest();
  await refreshTree();
  toast(`Deleted ${name ?? "request"}`, "info", {
    undo: {
      label: "Undo",
      run: async () => {
        const dto = await guarded(() => invoke("request_undelete", { undoToken: res.undoToken }));
        if (dto) await refreshTree();
      },
    },
  });
}

export async function duplicateRequest(id: string) {
  const dto = await guarded(() => invoke("request_duplicate", { id }));
  if (dto) {
    await refreshTree();
    await openRequest(dto.doc.id);
  }
}

export async function moveRequest(id: string, collection: string, folder: string[]) {
  const dto = await guarded(() => invoke("request_move", { id, collection, folder }));
  if (dto) await refreshTree();
}

export async function setAgentAccess(requestIds: string[], access: "ask" | "auto" | "blocked", scope: "exact" | "params" | "any" = "exact") {
  await guarded(() => invoke("agent_access_set", { requestIds, access, scope }));
  await refreshTree();
  const open = getState().draft?.doc.id;
  if (open && requestIds.includes(open) && !getState().draft?.dirty) await reloadDraft();
  else if (open && requestIds.includes(open)) {
    const agentScope = access === "auto" ? scope : "exact";
    updateDraft((d) => ({ ...d, base: { ...d.base, agentAccess: access, agentScope, grantSuspended: false } }));
  }
}

// ----------------------------------------------------------------------------------------- sending

let runSeq = 0;
const newRunId = () => `run-${Date.now().toString(36)}-${++runSeq}`;

/** Sends the open draft. Returns the result, or `null` when it failed or was cancelled (the run state holds the error). */
export async function send(overrides?: Record<string, string>): Promise<RunResult | null> {
  const d = getState().draft;
  if (!d) return null;
  const runId = newRunId();
  const saved = d.base.revision !== null && !!d.doc.id;
  const target = saved && !d.dirty ? { requestId: d.doc.id } : { draft: d.doc, collection: d.collection, folder: d.folder };
  setState((s) => ({
    runs: pruneRuns({ ...s.runs, [runId]: newRun(runId, saved ? d.doc.id : null, Date.now()) }),
    draft: s.draft ? { ...s.draft, runId } : s.draft,
  }));
  const attempt = (confirmedHost?: string) => invoke("request_send", { runId, target, overrides, confirmedHost });
  try {
    let result: RunResult;
    try {
      result = await attempt();
    } catch (e) {
      const err = toHopperError(e);
      if (err.code !== "confirm_unlisted_host") throw e;
      const host = String(err.details?.host ?? "");
      const ok = await confirm({
        title: "Send secrets to an unlisted host?",
        message: `This environment's secrets would be sent to ${host}, which is not in its allowed hosts.`,
        confirmLabel: "Send anyway",
        tone: "danger",
      });
      if (!ok) {
        setState((s) => ({ runs: { ...s.runs, [runId]: { ...(s.runs[runId] ?? newRun(runId, null, Date.now())), phase: "cancelled", error: null } } }));
        return null;
      }
      result = await attempt(host);
    }
    setState((s) => ({ runs: { ...s.runs, [runId]: runFinished(s.runs[runId] ?? newRun(runId, null, Date.now()), result) } }));
    void refreshRecent();
    void refreshHistory();
    if (result.requestId) void loadHistory(result.requestId);
    return result;
  } catch (e) {
    const err = toHopperError(e);
    setState((s) => ({ runs: { ...s.runs, [runId]: runFailed(s.runs[runId] ?? newRun(runId, null, Date.now()), err) } }));
    return null;
  }
}

export async function cancel(runId?: string) {
  const id = runId ?? getState().draft?.runId;
  if (!id) return;
  await guarded(() => invoke("request_cancel", { runId: id }));
}

export async function loadHistory(requestId: string) {
  const items = await guarded(() => invoke("history_list", { requestId }));
  if (items) setState((s) => ({ history: { ...s.history, [requestId]: items } }));
}

/** Shows an older run in the response viewer. */
export async function openHistoryRun(requestId: string, id: string): Promise<RunResult | undefined> {
  const run = await guarded(() => invoke("history_get", { requestId, id }));
  if (!run) return undefined;
  setState((s) => ({
    runs: { ...s.runs, [run.runId]: runFinished(newRun(run.runId, requestId, Date.now()), run) },
    draft: s.draft && s.draft.doc.id === requestId ? { ...s.draft, runId: run.runId } : s.draft,
  }));
  return run;
}

// ---------------------------------------------------------------------------------------- history

/** How long a deleted run can be undone; its file is removed when this runs out. */
export const HISTORY_UNDO_MS = 10000;
const pendingDeletes = new Map<string, ReturnType<typeof setTimeout>>();
const runKey = (requestId: string, id: string) => `${requestId}/${id}`;
const newestFirst = (a: { sentAt: string }, b: { sentAt: string }) => b.sentAt.localeCompare(a.sentAt);

/** Loads the workspace-wide run list. Runs waiting out an Undo toast stay hidden. */
export async function refreshHistory() {
  const rows = await guarded(() => invoke("history_all"));
  if (rows) setState({ historyAll: rows.filter((r) => !pendingDeletes.has(runKey(r.requestId, r.id))) });
}

let nameTagToastShown = false;

/** Sets or clears a run's label (`null` or blank removes it). The row changes at once and goes back with a toast on failure. */
export async function labelRun(requestId: string, id: string, label: string | null) {
  const next = label?.trim() || null;
  const prev = getState().historyAll.find((r) => r.requestId === requestId && r.id === id);
  if (!prev) return;
  const put = (row: typeof prev) =>
    setState((s) => ({ historyAll: s.historyAll.map((r) => (r.requestId === requestId && r.id === id ? row : r)) }));
  put({ ...prev, label: next ?? undefined });
  try {
    await invoke("history_label", { requestId, id, label: next });
    if (next && !prev.label && !nameTagToastShown) {
      nameTagToastShown = true;
      toast("Name-tagged. It will not despawn.", "success");
    } else if (!next && prev.label) {
      toast("Name tag removed. This run can despawn again.", "info");
    }
  } catch (e) {
    put(prev);
    toast(toHopperError(e).message, "error");
  }
}

/** Removes a run from history at once. Its file goes when the Undo toast runs out; Undo puts the row back. */
export function deleteRun(requestId: string, id: string) {
  const row = getState().historyAll.find((r) => r.requestId === requestId && r.id === id);
  if (!row) return;
  const key = runKey(requestId, id);
  const timer = setTimeout(async () => {
    pendingDeletes.delete(key);
    await guarded(() => invoke("history_delete", { requestId, id }));
    await refreshHistory();
  }, HISTORY_UNDO_MS);
  pendingDeletes.set(key, timer);
  setState((s) => ({ historyAll: s.historyAll.filter((r) => r.requestId !== requestId || r.id !== id) }));
  toast("Run deleted", "info", {
    ttl: HISTORY_UNDO_MS,
    undo: {
      label: "Undo",
      run: () => {
        if (pendingDeletes.get(key) !== timer) return;
        clearTimeout(timer);
        pendingDeletes.delete(key);
        setState((s) => ({ historyAll: [...s.historyAll, row].sort(newestFirst) }));
      },
    },
  });
}

/**
 * Opens a history run. The request that was sent goes into the editor as unsaved changes (saved request) or as a new
 * draft (unsaved run), with that run's response beside it. Runs without a stored request fall back to the saved
 * request as it is now.
 */
export async function openRun(row: { requestId: string; id: string; saved: boolean; hasRequest: boolean }) {
  const { requestId, id } = row;
  const stored = row.hasRequest ? await guarded(() => invoke("history_request", { requestId, id })) : undefined;
  const run = await guarded(() => invoke("history_get", { requestId, id }));
  if (!stored && !row.saved) {
    toast("This run did not keep its request, so it cannot be reopened.", "info");
    return;
  }
  let draft: DraftState;
  if (row.saved) {
    const dto = await guarded(() => invoke("request_get", { id: requestId }));
    if (!dto) return;
    draft = draftFromDto(dto);
    if (stored) {
      const next = { ...draft, doc: { ...stored.doc, id: dto.doc.id } };
      draft = { ...next, dirty: isDirty(next) };
    } else {
      draft = { ...draft, fromHistory: "no-request" };
    }
  } else {
    draft = { ...draftFromDto({ doc: { ...stored!.doc, id: "" }, revision: null, collection: null, folder: [], agentAccess: "ask", agentScope: "exact", grantSuspended: false, readOnly: false }), fromHistory: "unsaved" };
  }
  if (stored?.truncated) toast("The body was too large to keep, so it is opened without it.", "info");
  setState((s) => ({
    draft: run ? { ...draft, runId: run.runId } : draft,
    route: "request",
    runs: run ? { ...s.runs, [run.runId]: runFinished(newRun(run.runId, row.saved ? requestId : null, Date.now()), run) } : s.runs,
  }));
  if (row.saved) void loadHistory(requestId);
}

/** Clears the whole run history, labelled runs included. The caller asks first. */
export async function clearAllHistory() {
  try {
    await invoke("history_clear", {});
  } catch (e) {
    toast(toHopperError(e).message, "error");
    return;
  }
  setState({ historyAll: [], history: {} });
}

export async function copyCurl(masked = true): Promise<string | undefined> {
  const d = getState().draft;
  if (!d) return undefined;
  const saved = d.base.revision !== null && !!d.doc.id && !d.dirty;
  return guarded(() =>
    invoke("copy_curl", { masked, target: saved ? { requestId: d.doc.id } : { draft: d.doc, collection: d.collection, folder: d.folder } }),
  );
}

// ------------------------------------------------------------------------------------------ search

const searchTicket = latestWins();
const searchTimer = debounced(() => void runSearch(), SEARCH_DEBOUNCE_MS);

/** Updates the search inputs now and queries the backend after a short pause; only the newest answer is kept. */
export function search(patch: Partial<Pick<ReturnType<typeof getState>["search"], "query" | "tag" | "method" | "collection">>) {
  setState((s) => ({ search: { ...s.search, ...patch } }));
  const { query, tag, method } = getState().search;
  if (!query.trim() && !tag && !method) {
    searchTimer.cancel();
    searchTicket.invalidate();
    setState((s) => ({ search: { ...s.search, loading: false, result: null, error: null } }));
    return;
  }
  setState((s) => ({ search: { ...s.search, loading: true } }));
  searchTimer.schedule();
}

export const setSearchTag = (tag: string | null) => search({ tag });
export const setSearchMethod = (method: Method | null) => search({ method });

export function clearSearch() {
  search({ query: "", tag: null, method: null });
}

/** Runs the search immediately (also what the debounce calls). */
export async function runSearch() {
  searchTimer.cancel();
  const { query, tag, method, collection } = getState().search;
  const ticket = searchTicket.begin();
  try {
    const result = await invoke("search_routes", { query, collection, tag: tag ?? undefined, method: method ?? undefined, limit: 50 });
    if (ticket.current()) setState((s) => ({ search: { ...s.search, loading: false, result, error: null } }));
  } catch (e) {
    if (ticket.current()) setState((s) => ({ search: { ...s.search, loading: false, error: toHopperError(e) } }));
  }
}

// ------------------------------------------------------------------------------------- agent, mcp

export async function refreshMcp() {
  const mcp = await invoke("mcp_status").catch(() => null);
  if (mcp) setState({ mcp });
}

export async function respondApproval(id: string, decision: ApprovalDecision) {
  const ok = await guarded(() => invoke("approval_respond", { id, decision }));
  if (ok !== undefined) setState((s) => ({ approvals: s.approvals.filter((a) => a.id !== id) }));
  if (decision.startsWith("always_allow") || decision === "block") void refreshTree();
}

export async function respondWorkspaceDelete(id: string, approve: boolean) {
  const ok = await guarded(() => invoke("workspace_delete_respond", { id, approve }));
  if (ok !== undefined) setState((s) => ({ workspaceDeletes: s.workspaceDeletes.filter((d) => d.id !== id) }));
}

// ------------------------------------------------------------------------------------------ settings

export async function updateSettings(patch: Partial<Settings>) {
  const current = getState().settings;
  if (!current) return;
  const next = { ...current, ...patch };
  setState({ settings: next });
  const saved = await guarded(() => invoke("settings_set", { settings: next }));
  if (saved) setState({ settings: saved });
  else setState({ settings: current });
}

// -------------------------------------------------------------------------- events and first load

/** An edge click may arrive while the desktop has a half-written draft. */
export async function openNotice({ historyId, requestId }: { historyId?: string | null; requestId?: string | null }) {
  const current = getState().draft;
  if (current?.dirty && !(await confirm({
    title: "Discard unsaved changes?", message: "Opening this request will replace the current draft.",
    confirmLabel: "Discard", tone: "danger",
  }))) return;
  if (historyId) {
    await refreshHistory();
    const row = getState().historyAll.find((h) => h.id === historyId);
    if (row) await openRun(row);
    else toast("This response is no longer in history.", "info");
  } else if (requestId) {
    await openRequest(requestId);
  }
}

/** Re-reads the open request after a disk change: a clean draft reloads, a dirty one gets the banner. */
async function reconcileDraftWithDisk() {
  const d = getState().draft;
  if (!d || !d.doc.id || d.base.revision === null || d.saving) return;
  let disk = null;
  try {
    disk = await invoke("request_get", { id: d.doc.id });
  } catch (e) {
    if (!isHopperError(e, "not_found")) return;
  }
  updateDraft((cur) => (cur.doc.id === d.doc.id ? draftMeetsDisk(cur, disk) : cur));
}

let disposeEvents: (() => void) | null = null;

/** Loads the first state and subscribes to every backend event, once. Returns the dispose function. Calling it again resets. */
export function initStore(): () => void {
  disposeEvents?.();
  const offs = [
    listen("workspace://changed", () => void guarded(workspaceChanged)),
    listen("run://progress", ({ runId, phase }) =>
      setState((s) => (s.runs[runId] ? { runs: { ...s.runs, [runId]: runProgress(s.runs[runId], phase) } } : {})),
    ),
    listen("secrets://status", () => void refreshEnvironments()),
    listen("agent://sent", () => {
      void refreshHistory();
      void refreshRecent();
    }),
    listen("panel://open-notice", (notice) => void openNotice(notice)),
    listen("agent://activity", (entry) => {
      setState((s) => ({ activity: s.activity.some((a) => a.id === entry.id) ? s.activity : [entry, ...s.activity].slice(0, ACTIVITY_CAP) }));
      void refreshMcp();
    }),
    listen("agent://endpoints-added", (added) => {
      if (typeof document !== "undefined" && !document.hasFocus()) return;
      const requestId = added.requestId;
      toast(`${added.client} added ${added.label}`, "info", requestId ? { undo: { label: "Open", run: () => void openNotice({ requestId }) } } : {});
    }),
    listen("agent://approval-request", (a) =>
      setState((s) => ({ approvals: s.approvals.some((x) => x.id === a.id) ? s.approvals : [...s.approvals, a] })),
    ),
    listen("agent://approval-resolved", ({ id }) => setState((s) => ({ approvals: s.approvals.filter((a) => a.id !== id) }))),
    listen("agent://workspace-delete-request", (d) =>
      setState((s) => ({ workspaceDeletes: s.workspaceDeletes.some((x) => x.id === d.id) ? s.workspaceDeletes : [...s.workspaceDeletes, d] })),
    ),
    listen("agent://workspace-delete-resolved", ({ id }) => setState((s) => ({ workspaceDeletes: s.workspaceDeletes.filter((d) => d.id !== id) }))),
    listen("panel://show-request", ({ id }) => void openNotice({ requestId: id })),
    listen("panel://open-sheet", ({ sheet }) => openSheet(sheet)),
    listen("mcp://status", (mcp) => setState({ mcp })),
    listen("update://check", () => void checkForUpdates()),
  ];
  let alive = true;
  void (async () => {
    try {
      // Settings do not depend on a workspace; activity and approvals do, and reject with no_workspace without one.
      const settings = await invoke("settings_get");
      if (!alive) return;
      setState({ settings });
      const [activity, approvals] = await Promise.all([
        invoke("agent_activity_list").catch((e) => (isHopperError(e, "no_workspace") ? [] : Promise.reject(e))),
        invoke("approval_pending").catch((e) => (isHopperError(e, "no_workspace") ? [] : Promise.reject(e))),
      ]);
      if (!alive) return;
      setState({ activity: activity.slice(0, ACTIVITY_CAP), approvals });
      // Not guarded by a workspace: a delete request can arrive with none open.
      const workspaceDeletes = await invoke("workspace_delete_pending");
      if (!alive) return;
      setState({ workspaceDeletes });
      await Promise.all([loadWorkspace(), refreshMcp()]);
    } catch (e) {
      setState({ error: toHopperError(e) as HopperError });
    } finally {
      if (alive) setState({ ready: true });
    }
  })();
  disposeEvents = () => {
    alive = false;
    offs.forEach((off) => off());
    disposeEvents = null;
  };
  return disposeEvents;
}

/** Back to the empty state and no pending timers. Tests call this between cases. */
export function resetStore() {
  disposeEvents?.();
  searchTimer.cancel();
  searchTicket.invalidate();
  pendingDrafts.clear();
  store.replaceState(initialState());
}
