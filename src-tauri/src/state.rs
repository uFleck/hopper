//! Shared app state and the sink that forwards service events to the panel, the OS and the panel state machine.

use std::sync::Arc;

use hopper_core::{
    panel::Event as PanelEvent,
    service::{AppService, Deps, Event, EventSink, HopperError},
    userdata::UserData,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::{mcp::McpState, panel};

pub struct AppState {
    pub svc: AppService,
    pub userdata: UserData,
    pub mcp: Arc<McpState>,
}

/// Command result type: serializes as the `HopperError` object from `src/ipc/types.ts`.
pub type CmdResult<T> = Result<T, HopperError>;

pub struct TauriSink {
    app: AppHandle,
}

impl TauriSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriSink {
    fn emit(&self, e: Event) {
        let _ = self.app.emit_to(panel::LABEL, e.name(), e.payload());
        match &e {
            // Approvals never take focus. The edge keeps a notice up until the prompt is
            // answered, and an OS toast reaches a user who is not looking at the screen edge.
            Event::ApprovalRequest(a) => {
                let detail = format!(
                    "{} wants to send {} to {}",
                    a.client,
                    a.request_name,
                    a.stage.as_str()
                );
                waiting(&self.app, a.id.clone(), detail);
            }
            Event::WorkspaceDeleteRequest(d) => {
                let detail = format!("{} wants to delete the workspace {}", d.client, d.name);
                waiting(&self.app, d.id.clone(), detail);
            }
            Event::ApprovalResolved { id } | Event::WorkspaceDeleteResolved { id } => {
                panel::approval_done(&self.app, id.clone())
            }
            Event::ShowRequest { .. } => panel::dispatch(&self.app, PanelEvent::ShowRequest),
            Event::EndpointsAdded(a) if a.kind == hopper_core::service::dto::AddedKind::Request => {
                panel::notice(&self.app, "Saved", &a.label, a.request_id.clone(), None);
            }
            Event::AgentSent {
                history_id,
                name,
                status,
            } => {
                panel::notice(
                    &self.app,
                    &status.to_string(),
                    name,
                    None,
                    Some(history_id.clone()),
                );
            }
            _ => {}
        }
    }
}

fn waiting(app: &AppHandle, id: String, detail: String) {
    if panel::mode(app) != hopper_core::panel::Mode::Open {
        use tauri_plugin_notification::NotificationExt;
        let _ = app
            .notification()
            .builder()
            .title("Hopper: approval needed")
            .body(&detail)
            .show();
    }
    panel::approval_waiting(app, id, detail);
}

/// Builds the service at startup: user data in the app data dir, the OS credential store, the HTTP engine.
pub fn build(app: &AppHandle) -> Result<AppState, Box<dyn std::error::Error>> {
    let userdata = UserData::open(app.path().app_data_dir()?)?;
    let svc = AppService::new(Deps {
        userdata: userdata.clone(),
        secrets: Arc::new(hopper_core::secrets::KeyringProvider),
        engine: Arc::new(hopper_core::engine::Engine::new()),
        events: Arc::new(TauriSink::new(app.clone())),
    });
    Ok(AppState {
        svc,
        userdata,
        mcp: Arc::new(McpState::default()),
    })
}
