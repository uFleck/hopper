use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::format::Stage;
use crate::policy::{AgentAccess, EnvRules, Grant};

use super::{History, UserDataError, check_key, io_at, lock, name_key, read_json, write_json};

pub const MAX_RECENT_REQUESTS: usize = 20;

const GRANTS_FILE: &str = "grants.json";
const ENV_RULES_FILE: &str = "env_rules.json";
const STATE_FILE: &str = "state.json";

/// Local state of one workspace, under `workspaces/<workspaceId>/`.
#[derive(Debug, Clone)]
pub struct WorkspaceData {
    dir: PathBuf,
    lock: Arc<Mutex<()>>,
}

/// On-disk form of one environment's rules; `env` is the readable name.
///
/// Both fields are required: an entry missing `rules` must not read as default
/// rules (that would silently drop a `deny`).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredEnvRules {
    env: String,
    rules: EnvRules,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WsState {
    pub active_env: Option<String>,
    /// Request ids, most recent first, at most 20.
    pub recent_requests: Vec<String>,
    pub pinned: Vec<String>,
}

// Keep the most recent grant at the top level so pre-stage files still load.
// A legacy grant has no stage label. Its binding still has to match exactly.
#[derive(Serialize, Deserialize)]
struct StoredGrant {
    #[serde(flatten)]
    latest: Grant,
    #[serde(default)]
    stage: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    previous: BTreeMap<String, Grant>,
}

impl StoredGrant {
    fn for_stage(mut self, stage: &str) -> Grant {
        if self.latest.access == AgentAccess::Blocked || self.stage.as_deref() == Some(stage) {
            return self.latest;
        }
        // A different stage's binding is always suspended. Keep it visible for review.
        self.previous
            .remove(stage)
            .or_else(|| self.previous.remove("legacy"))
            .unwrap_or(self.latest)
    }
}

impl WorkspaceData {
    pub(super) fn new(dir: PathBuf, lock: Arc<Mutex<()>>) -> Self {
        Self { dir, lock }
    }

    pub fn grants_for(
        &self,
        stage: Option<Stage>,
    ) -> Result<BTreeMap<String, Grant>, UserDataError> {
        let _g = lock(&self.lock);
        let grants: BTreeMap<String, StoredGrant> = read_json(&self.dir.join(GRANTS_FILE))?;
        let key = stage.map_or("", Stage::as_str);
        Ok(grants
            .into_iter()
            .map(|(id, record)| (id, record.for_stage(key)))
            .collect())
    }

    pub fn set_grant_for(
        &self,
        request_id: &str,
        stage: Option<Stage>,
        g: Grant,
    ) -> Result<(), UserDataError> {
        check_key("request id", request_id)?;
        let _g = lock(&self.lock);
        let mut grants: BTreeMap<String, StoredGrant> = read_json(&self.dir.join(GRANTS_FILE))?;
        let key = stage.map_or("", Stage::as_str).to_owned();
        let mut previous = BTreeMap::new();
        if g.access == AgentAccess::Auto
            && let Some(old) = grants.remove(request_id)
            && old.latest.access == AgentAccess::Auto
        {
            previous = old.previous;
            previous.insert(old.stage.unwrap_or_else(|| "legacy".into()), old.latest);
            previous.remove(&key);
        }
        grants.insert(
            request_id.to_owned(),
            StoredGrant {
                latest: g,
                stage: Some(key),
                previous,
            },
        );
        write_json(&self.dir, GRANTS_FILE, &grants)
    }

    pub fn clear_grant(&self, request_id: &str) -> Result<(), UserDataError> {
        check_key("request id", request_id)?;
        let _g = lock(&self.lock);
        let mut grants: BTreeMap<String, StoredGrant> = read_json(&self.dir.join(GRANTS_FILE))?;
        if grants.remove(request_id).is_some() {
            write_json(&self.dir, GRANTS_FILE, &grants)?;
        }
        Ok(())
    }

    /// Rules for `env`, any name. A missing file or an env without stored rules
    /// gives the default rules. An unreadable or corrupt file is an error (the
    /// file is left in place) so the policy layer can fail closed and treat it
    /// as deny.
    pub fn env_rules(&self, env: &str) -> Result<EnvRules, UserDataError> {
        Ok(self.env_rules_stored(env)?.unwrap_or_default())
    }

    /// `None` when the user never saved rules for this environment, so callers
    /// can apply environment-kind defaults. Fails on a corrupt file.
    pub fn env_rules_stored(&self, env: &str) -> Result<Option<EnvRules>, UserDataError> {
        let _g = lock(&self.lock);
        let path = self.dir.join(ENV_RULES_FILE);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_at(&path)(e)),
        };
        let mut all: BTreeMap<String, StoredEnvRules> = serde_json::from_slice(&bytes)
            .map_err(|e| io_at(&path)(io::Error::new(io::ErrorKind::InvalidData, e.to_string())))?;
        Ok(all.remove(&name_key(env)).map(|stored| stored.rules))
    }

    /// The workspace's user-local directory (spec cache lives under it).
    pub fn dir(&self) -> &std::path::Path {
        &self.dir
    }

    pub fn set_env_rules(&self, env: &str, r: &EnvRules) -> Result<(), UserDataError> {
        let _g = lock(&self.lock);
        let mut all: BTreeMap<String, StoredEnvRules> = read_json(&self.dir.join(ENV_RULES_FILE))?;
        all.insert(
            name_key(env),
            StoredEnvRules {
                env: env.to_owned(),
                rules: r.clone(),
            },
        );
        write_json(&self.dir, ENV_RULES_FILE, &all)
    }

    /// Workspace UI state. Missing, unreadable or corrupt gives the default.
    pub fn state(&self) -> WsState {
        let _g = lock(&self.lock);
        read_json(&self.dir.join(STATE_FILE)).unwrap_or_default()
    }

    /// Request ids are validated; the active environment is just a name. `recent_requests` is cut to
    /// 20 entries, keeping the most recent.
    pub fn save_state(&self, s: &WsState) -> Result<(), UserDataError> {
        for id in s.recent_requests.iter().chain(&s.pinned) {
            check_key("request id", id)?;
        }
        let mut stored = s.clone();
        stored.recent_requests.truncate(MAX_RECENT_REQUESTS);
        let _g = lock(&self.lock);
        write_json(&self.dir, STATE_FILE, &stored)
    }

    /// Where deleted items go. The directory is not created here.
    pub fn trash_dir(&self) -> PathBuf {
        self.dir.join("trash")
    }

    /// Full response bodies, not cut like history.
    pub fn bodies(&self) -> super::BodyFiles {
        super::BodyFiles::new(self.dir.join("bodies"))
    }

    pub fn history(&self) -> History {
        History::new(self.dir.join("history"), self.lock.clone())
    }
}
