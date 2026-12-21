//! In-app approvals for agent sends that policy answers with `Ask`.
//!
//! The agent call waits for up to the approval timeout (20 s by default, under
//! the ~30 s an MCP proxy such as Executor gives a tool call). If the user has
//! not answered by then, the call returns `approval_pending` and the prompt
//! stays open for the approval TTL (5 min). Approving never sends anything on
//! its own: the answer goes to the call that is waiting, or, when that call is
//! gone, it is kept for the next identical send, which consumes it once. An
//! identical send while the prompt is open takes over the same prompt, so a
//! retrying agent never stacks a second prompt for the same request.
//!
//! The user's answer is applied by [`Open::respond_approval`]: grants and
//! session entries are written there, with the fingerprint recorded when the
//! question was asked, so an edit in between cannot ride on the answer.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use tokio::sync::oneshot;
use ulid::Ulid;

use super::{AppService, Open, blocking, canon, dto::*, events::Event, lock, now_rfc3339};
use crate::{
    format::{Request, Stage},
    policy::{AgentAccess, Grant, GrantScope},
};

const ARM_AFTER_MS: u64 = 500;

pub(crate) struct Pending {
    pub dto: ApprovalRequest,
    /// The agent call waiting on this prompt now. Closed once that call times out or hangs up.
    pub waiter: oneshot::Sender<ApprovalDecision>,
    pub request_id: Option<String>,
    /// The saved request as it was when the question was asked.
    pub doc: Option<Request>,
    pub selected_stage: Option<Stage>,
    pub binding: String,
    pub session_key: String,
}

pub(crate) struct AskInfo {
    pub client: String,
    pub request_name: String,
    pub request_id: Option<String>,
    pub stage: Stage,
    pub application: String,
    pub masked: MaskedRequest,
    pub reason: String,
    pub host_allowed: bool,
    pub doc: Option<Request>,
    pub selected_stage: Option<Stage>,
    pub binding: String,
    pub session_key: String,
}

/// An answer given after the asking call was gone. The next identical send consumes it.
pub(crate) struct Answer {
    pub decision: ApprovalDecision,
    pub expires: Instant,
}

/// Prompts that may wait at once. More would let an agent bury the one that matters.
const MAX_PENDING: usize = 5;

fn outcome(decision: ApprovalDecision) -> Result<(), HopperError> {
    match decision {
        ApprovalDecision::AllowOnce
        | ApprovalDecision::AllowSession
        | ApprovalDecision::AlwaysAllow
        | ApprovalDecision::AlwaysAllowParams
        | ApprovalDecision::AlwaysAllowAny => Ok(()),
        ApprovalDecision::Block => Err(HopperError::denied(
            "the user blocked this request for agents",
        )
        .detail("reason", "request_blocked".into())),
        ApprovalDecision::Deny => Err(HopperError::new(
            "not_approved",
            "the user denied this request",
        )),
    }
}

fn pending_error(id: &str, message: &str, ttl: Duration) -> HopperError {
    HopperError::new("approval_pending", message)
        .hint(format!(
            "the approval prompt stays open in Hopper for up to {} s. Tell the user it is waiting, \
             then call this tool again with exactly the same arguments: once approved it goes \
             through, once. Do not edit the request meanwhile, or a new prompt is needed",
            ttl.as_secs().max(1)
        ))
        .detail("approvalId", id.into())
}

/// An agent's request to delete a workspace, parked until the user answers in the panel.
pub(crate) struct DeleteAsk {
    pub dto: WorkspaceDeleteRequest,
    pub tx: oneshot::Sender<bool>,
}

struct DeleteGuard {
    svc: AppService,
    id: String,
}

impl Drop for DeleteGuard {
    fn drop(&mut self) {
        lock(&self.svc.deps.delete_asks).remove(&self.id);
        self.svc.deps.events.emit(Event::WorkspaceDeleteResolved {
            id: self.id.clone(),
        });
    }
}

impl AppService {
    /// Waits for the user to approve deleting the workspace at `path`. Same wait as a send
    /// approval. Only an explicit yes in the panel returns `Ok`.
    pub(crate) async fn ask_workspace_delete(
        &self,
        client: &str,
        name: &str,
        path: &str,
    ) -> Result<(), HopperError> {
        if lock(&self.deps.delete_asks).len() >= MAX_PENDING {
            return Err(HopperError::new(
                "rate_limited",
                "too many approval prompts are already waiting for the user",
            )
            .hint("wait for the user to answer the pending prompts"));
        }
        let id = Ulid::generate().to_string();
        let (tx, rx) = oneshot::channel();
        let dto = WorkspaceDeleteRequest {
            id: id.clone(),
            client: client.to_owned(),
            name: name.to_owned(),
            path: path.to_owned(),
            created_at: now_rfc3339(),
            arm_after_ms: ARM_AFTER_MS,
        };
        lock(&self.deps.delete_asks).insert(
            id.clone(),
            DeleteAsk {
                dto: dto.clone(),
                tx,
            },
        );
        let _guard = DeleteGuard {
            svc: self.clone(),
            id,
        };
        self.deps.events.emit(Event::WorkspaceDeleteRequest(dto));

        let wait = Duration::from_millis(
            self.deps
                .tun
                .approval_timeout_ms
                .load(std::sync::atomic::Ordering::Relaxed),
        );
        match tokio::time::timeout(wait, rx).await {
            Ok(Ok(true)) => Ok(()),
            Ok(Ok(false)) => Err(HopperError::new(
                "not_approved",
                "the user declined to delete this workspace",
            )),
            Ok(Err(_)) => Err(HopperError::new(
                "not_approved",
                "the approval was cancelled",
            )),
            Err(_) => Err(HopperError::new(
                "not_approved",
                format!(
                    "the user did not respond within {} s",
                    wait.as_secs().max(1)
                ),
            )
            .hint("ask the user to watch for the Hopper approval prompt, then try again")),
        }
    }

    pub async fn workspace_delete_pending(
        &self,
    ) -> Result<Vec<WorkspaceDeleteRequest>, HopperError> {
        let mut list: Vec<_> = lock(&self.deps.delete_asks)
            .values()
            .map(|a| a.dto.clone())
            .collect();
        list.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
        Ok(list)
    }

    /// The user's answer. Deleting happens in the agent call that asked, not here.
    pub async fn workspace_delete_respond(
        &self,
        id: &str,
        approve: bool,
    ) -> Result<(), HopperError> {
        let expired = || {
            HopperError::new(
                "unknown_approval",
                "this approval request does not exist or has expired",
            )
        };
        let ask = lock(&self.deps.delete_asks)
            .remove(id)
            .ok_or_else(expired)?;
        ask.tx.send(approve).map_err(|_| expired())
    }
}

impl Open {
    fn approval_ttl(&self) -> Duration {
        Duration::from_millis(
            self.tun
                .approval_ttl_ms
                .load(std::sync::atomic::Ordering::Relaxed),
        )
    }

    /// Removes a prompt and tells the UI. The only way a prompt leaves `pending`.
    fn take_pending(&self, id: &str) -> Option<Pending> {
        let pending = lock(&self.pending).remove(id)?;
        self.emit(Event::ApprovalResolved { id: id.to_owned() });
        Some(pending)
    }

    /// Closes every prompt, for a workspace that is closing.
    pub(crate) fn drop_approvals(&self) {
        let ids: Vec<String> = lock(&self.pending).keys().cloned().collect();
        for id in ids {
            self.take_pending(&id);
        }
        lock(&self.answered).clear();
    }

    fn take_answer(&self, key: &str) -> Option<ApprovalDecision> {
        let mut answered = lock(&self.answered);
        let now = Instant::now();
        answered.retain(|_, a| a.expires > now);
        answered.remove(key).map(|a| a.decision)
    }

    pub(crate) async fn ask_approval(self: &Arc<Self>, info: AskInfo) -> Result<(), HopperError> {
        if let Some(decision) = self.take_answer(&info.session_key) {
            return outcome(decision);
        }
        let ttl = self.approval_ttl();
        let (tx, rx) = oneshot::channel();
        let (id, created) = {
            let mut pending = lock(&self.pending);
            if let Some(p) = pending
                .values_mut()
                .find(|p| p.session_key == info.session_key)
            {
                if !p.waiter.is_closed() {
                    return Err(pending_error(
                        &p.dto.id,
                        "an identical send is already waiting for the user's approval",
                        ttl,
                    ));
                }
                // A retry of a send whose call gave up: wait on the same prompt.
                p.waiter = tx;
                (p.dto.id.clone(), None)
            } else {
                if pending.len() >= MAX_PENDING {
                    return Err(HopperError::new(
                        "rate_limited",
                        "too many approval prompts are already waiting for the user",
                    )
                    .hint("wait for the user to answer the pending prompts"));
                }
                let id = Ulid::generate().to_string();
                let dto = ApprovalRequest {
                    id: id.clone(),
                    client: info.client,
                    request_name: info.request_name,
                    request_id: info.request_id.clone(),
                    stage: info.stage,
                    application: info.application,
                    request: info.masked,
                    reason: info.reason,
                    host_allowed: info.host_allowed,
                    created_at: now_rfc3339(),
                    arm_after_ms: ARM_AFTER_MS,
                };
                pending.insert(
                    id.clone(),
                    Pending {
                        dto: dto.clone(),
                        waiter: tx,
                        request_id: info.request_id,
                        doc: info.doc,
                        selected_stage: info.selected_stage,
                        binding: info.binding,
                        session_key: info.session_key,
                    },
                );
                (id, Some(dto))
            }
        };
        if let Some(dto) = created {
            self.emit(Event::ApprovalRequest(dto));
            let (open, id) = (Arc::downgrade(self), id.clone());
            tokio::spawn(async move {
                tokio::time::sleep(ttl).await;
                if let Some(open) = open.upgrade() {
                    open.take_pending(&id);
                }
            });
        }

        let wait = Duration::from_millis(
            self.tun
                .approval_timeout_ms
                .load(std::sync::atomic::Ordering::Relaxed),
        );
        match tokio::time::timeout(wait, rx).await {
            Ok(Ok(decision)) => outcome(decision),
            Ok(Err(_)) => Err(HopperError::new(
                "not_approved",
                "the approval prompt expired or was closed",
            )
            .hint("send again to ask the user again")),
            Err(_) => Err(pending_error(
                &id,
                &format!(
                    "the user has not answered the approval prompt yet (waited {} s)",
                    wait.as_secs().max(1)
                ),
                ttl,
            )),
        }
    }

    pub(crate) async fn respond_approval(
        self: &Arc<Self>,
        id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), HopperError> {
        let pending = self.take_pending(id).ok_or_else(|| {
            HopperError::new(
                "unknown_approval",
                "this approval request does not exist or has expired",
            )
        })?;
        match decision {
            ApprovalDecision::AllowOnce | ApprovalDecision::Deny => {}
            ApprovalDecision::AllowSession => {
                lock(&self.session).insert(pending.session_key.clone());
            }
            ApprovalDecision::AlwaysAllow
            | ApprovalDecision::AlwaysAllowParams
            | ApprovalDecision::AlwaysAllowAny => {
                let scope = match decision {
                    ApprovalDecision::AlwaysAllowParams => GrantScope::Params,
                    ApprovalDecision::AlwaysAllowAny => GrantScope::Any,
                    _ => GrantScope::Exact,
                };
                match (&pending.request_id, &pending.doc) {
                    (Some(rid), Some(doc)) => {
                        self.write_grant(
                            rid,
                            AgentAccess::Auto,
                            scope,
                            doc,
                            &pending.binding,
                            pending.selected_stage,
                        )
                        .await?
                    }
                    _ => {
                        lock(&self.session).insert(pending.session_key.clone());
                    }
                }
            }
            ApprovalDecision::Block => {
                if let (Some(rid), Some(doc)) = (&pending.request_id, &pending.doc) {
                    self.write_grant(
                        rid,
                        AgentAccess::Blocked,
                        GrantScope::Exact,
                        doc,
                        &pending.binding,
                        pending.selected_stage,
                    )
                    .await?;
                }
            }
        }
        // Nothing is sent from here: only a live agent call sends. With no call
        // waiting, the answer waits for the agent's identical retry.
        if pending.waiter.send(decision).is_err() {
            lock(&self.answered).insert(
                pending.session_key,
                Answer {
                    decision,
                    expires: Instant::now() + self.approval_ttl(),
                },
            );
        }
        Ok(())
    }

    async fn write_grant(
        self: &Arc<Self>,
        request_id: &str,
        access: AgentAccess,
        scope: GrantScope,
        doc: &Request,
        binding: &str,
        stage: Option<Stage>,
    ) -> Result<(), HopperError> {
        let (data, rid, grant) = (
            self.data.clone(),
            canon(request_id),
            Grant::new(access, scope, doc, binding.to_owned()),
        );
        blocking(move || data.set_grant_for(&rid, stage, grant)).await??;
        let o = self.clone();
        blocking(move || o.refresh_index()).await?;
        Ok(())
    }
}
