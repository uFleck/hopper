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
            // The panel opens by itself, so no OS toast. Approvals never take focus.
            Event::ApprovalRequest(_) | Event::WorkspaceDeleteRequest(_) => {
                panel::dispatch(&self.app, PanelEvent::ApprovalNeeded)
            }
            Event::ApprovalResolved { .. } | Event::WorkspaceDeleteResolved { .. } => {
                panel::dispatch(&self.app, PanelEvent::ApprovalResolved)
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
