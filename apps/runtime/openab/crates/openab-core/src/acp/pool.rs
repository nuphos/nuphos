use crate::acp::connection::{AcpConnection, AcpRequestError, SessionActivity};
use crate::acp::protocol::{ConfigOption, JsonRpcError};
use crate::acp::session_credentials::{
    try_write_session_credentials, SESSION_CREDENTIALS_DIR_ENV, SESSION_CREDENTIALS_META_KEY,
};
use crate::acp::startup::{spawn_initialized, AgentCommand, LOCKED_STATE_RETRY_DELAYS};
use crate::config::AgentConfig;
use anyhow::{anyhow, Result};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{Mutex, OwnedSemaphorePermit, RwLock, Semaphore};
use tokio::time::Instant;
use tracing::{info, warn};

/// Why a session could not start. `Request` keeps the agent's own error, so a
/// caller can relay its code and `data` instead of reading the message text.
#[derive(Debug, thiserror::Error)]
pub enum SessionStartError {
    #[error(transparent)]
    Request(#[from] AcpRequestError),
    #[error("pool exhausted ({0} sessions)")]
    PoolExhausted(usize),
    #[error("failed to spawn {command}: {source}")]
    Spawn {
        command: String,
        source: std::io::Error,
    },
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

/// Combined state protected by a single lock to prevent deadlocks.
/// Lock ordering: never await a per-connection mutex while holding `state`.
struct PoolState {
    /// Active connections: thread_key → AcpConnection handle.
    active: HashMap<String, Arc<Mutex<AcpConnection>>>,
    /// Pool-wide capacity permits held by active sessions. A permit is acquired
    /// before spawning, then transferred here only after initialization succeeds.
    admission_permits: HashMap<String, OwnedSemaphorePermit>,
    /// Lock-free cancel handles: thread_key → (stdin, session_id).
    /// Stored separately so cancel can work without locking the connection.
    cancel_handles: HashMap<String, CancelHandle>,
    steering_handles: HashMap<String, crate::acp::steering::SteeringHandle>,
    /// Lock-free facade tokens: thread_key → the exact `OPENAB_SESSION_TOKEN` minted for the
    /// connection currently under that key. Stored here, not just inside the connection, so hung
    /// eviction can revoke the exact token **synchronously** — the `AcpConnection` DropGuard that
    /// normally revokes it cannot fire while a hung streaming task still holds an Arc of the
    /// connection, and `AcpTunnelSource` authorizes by channel alone, so an un-revoked predecessor
    /// token would keep reaching whatever tunnel a successor registers for that channel (F3).
    facade_tokens: HashMap<String, String>,
    /// Lock-free activity handles for hung-session detection without the connection mutex.
    activity: HashMap<String, Arc<SessionActivity>>,
    /// Child process-group ids, captured at insert time so hung eviction can
    /// kill the agent process without ever locking the connection.
    pgids: HashMap<String, i32>,
    /// Suspended sessions: thread_key → ACP sessionId.
    /// Used at runtime to decide which thread can be resumed via `session/load`
    /// because it no longer has a live in-memory connection.
    suspended: HashMap<String, String>,
    /// Persisted resumable sessions: thread_key → ACP sessionId.
    /// Includes both suspended sessions and active sessions so a process restart
    /// can recover any live thread via `session/load`.
    persisted: HashMap<String, String>,
    /// Serializes create/resume work per thread so rapid same-thread requests
    /// cannot race each other into duplicate `session/load` attempts.
    creating: HashMap<String, Arc<Mutex<()>>>,
    /// When Stop was last asked for a thread, including while its session was
    /// still opening and there was nothing yet to send the cancel to.
    stopped_at: HashMap<String, std::time::Instant>,
    /// When Stop was first asked during a thread's current turn. A caller that repeats Stop
    /// moves `stopped_at` on every call, so the grace after an ignored Stop counts from here.
    stop_began: HashMap<String, std::time::Instant>,
    /// Per-session working directory overrides (from control directives).
    /// thread_key → canonical workspace path.
    session_workdirs: HashMap<String, String>,
    /// Client-declared http-type MCP servers per session (ACP passthrough).
    /// Kept here so an evicted-then-recreated session re-declares the same
    /// servers on its next spawn.
    session_mcp_servers: HashMap<String, Vec<serde_json::Value>>,
    /// Client-supplied session `_meta` per session (ACP passthrough), kept for
    /// the same reason as `session_mcp_servers`.
    session_meta: HashMap<String, serde_json::Value>,
}

/// Assign revisions while holding the pool lock; serialize each file's writes outside it.
#[derive(Default)]
struct OrderedFile {
    next: AtomicU64,
    written: std::sync::Mutex<u64>,
}

impl OrderedFile {
    fn snapshot<T>(&self, value: T) -> (u64, T) {
        (self.next.fetch_add(1, Ordering::Relaxed) + 1, value)
    }
}

type MapSnapshot = (u64, HashMap<String, String>);

pub struct SessionPool {
    state: Arc<RwLock<PoolState>>,
    config: AgentConfig,
    max_sessions: usize,
    /// Bounds active plus initializing sessions. Per-thread `creating` gates
    /// prevent duplicate work for one key; this semaphore covers different keys.
    admission: Arc<Semaphore>,
    /// Force-evict sessions with no prompt activity longer than this threshold
    /// (`prompt_hard_timeout_secs + hung_grace_secs`, wired in main.rs).
    hung_threshold_secs: u64,
    mapping_path: PathBuf,
    meta_path: PathBuf,
    mapping_order: Arc<OrderedFile>,
    meta_order: Arc<OrderedFile>,
    credentials_root: PathBuf,
    credentials_locks: std::sync::Mutex<HashMap<String, std::sync::Weak<Mutex<()>>>>,
    default_config_options: HashMap<String, String>,
    session_registrar: Option<Arc<dyn crate::acp_mcp::SessionTokenRegistrar>>,
    facade_url: Option<String>,
    /// `[pool] prewarm`: the agent kept ready for the next session.
    spare: Option<Arc<Spare>>,
}

/// `meta` plus, under `ai.nuphos/spawnEnv`, what the session's spawn env adds to the pool's:
/// a spare started before the session takes it from its first session/new or load.
fn with_spawn_env(
    meta: Option<serde_json::Value>,
    spawn_env: &HashMap<String, String>,
    pool_env: &HashMap<String, String>,
) -> serde_json::Value {
    let added: serde_json::Map<String, serde_json::Value> = spawn_env
        .iter()
        .filter(|(name, value)| pool_env.get(*name) != Some(*value))
        .map(|(name, value)| (name.clone(), serde_json::Value::String(value.clone())))
        .collect();
    let mut meta = match meta {
        Some(serde_json::Value::Object(meta)) => meta,
        _ => serde_json::Map::new(),
    };
    meta.insert(
        "ai.nuphos/spawnEnv".to_string(),
        serde_json::Value::Object(added),
    );
    serde_json::Value::Object(meta)
}

/// The meta of a session that replaces a lost one. `ai.nuphos/runtimeDefaults` names what the
/// lost one ran, which may be a model it fell back to, so a client that picked another one also
/// sends `ai.nuphos/replacementDefaults`.
fn for_replacement(mut meta: Option<serde_json::Value>) -> Option<serde_json::Value> {
    if let Some(pick) = meta
        .as_ref()
        .and_then(|meta| meta.get("ai.nuphos/replacementDefaults"))
        .cloned()
    {
        if let Some(meta) = meta.as_mut() {
            meta["ai.nuphos/runtimeDefaults"] = pick;
        }
    }
    meta
}

/// One agent process, started and initialized before any session needs it (#5158).
/// It is no session's yet, so it counts against no limit; dropping it kills its group.
struct Spare {
    slot: Mutex<Option<AcpConnection>>,
    command: String,
    args: Vec<String>,
    working_dir: String,
    env: HashMap<String, String>,
    inherit_env: Vec<String>,
}

impl Spare {
    /// Starts the next spare unless one is ready, or starting (it holds the slot).
    fn refill(self: &Arc<Self>) {
        let spare = Arc::clone(self);
        tokio::spawn(async move {
            let mut slot = spare.slot.lock().await;
            if slot.as_ref().is_some_and(AcpConnection::alive) {
                return;
            }
            let _ = std::fs::create_dir_all(&spare.working_dir);
            match spawn_initialized(
                &AgentCommand {
                    command: &spare.command,
                    args: &spare.args,
                    working_dir: &spare.working_dir,
                    env: &spare.env,
                    inherit_env: &spare.inherit_env,
                },
                &LOCKED_STATE_RETRY_DELAYS,
            )
            .await
            {
                Ok(conn) => *slot = Some(conn),
                Err(error) => {
                    warn!(error = %format!("{error:#}"), "could not start the spare agent")
                }
            }
        });
    }

    /// The ready spare, if any; one still starting is not waited for.
    fn take(&self) -> Option<AcpConnection> {
        self.slot
            .try_lock()
            .ok()?
            .take()
            .filter(AcpConnection::alive)
    }
}

type CancelHandle = (Arc<tokio::sync::Mutex<tokio::process::ChildStdin>>, String);
type ActiveSnapshot = Vec<(String, Arc<Mutex<AcpConnection>>)>;
/// Active connections paired with their lock-free activity handles, as read by
/// the pool-full eviction scan. A handle is `None` only for an entry torn down
/// between the two map reads.
type ActiveWithActivity = Vec<(
    String,
    Arc<Mutex<AcpConnection>>,
    Option<Arc<SessionActivity>>,
)>;
type EvictionCandidate = (String, Arc<Mutex<AcpConnection>>, Instant, Option<String>);

fn remove_if_same_handle<T>(
    map: &mut HashMap<String, Arc<Mutex<T>>>,
    key: &str,
    expected: &Arc<Mutex<T>>,
) -> Option<Arc<Mutex<T>>> {
    let should_remove = map
        .get(key)
        .is_some_and(|current| Arc::ptr_eq(current, expected));
    if should_remove {
        map.remove(key)
    } else {
        None
    }
}

/// Env is read when the agent spawns. Credentials refreshed through
/// files on every prompt are left out, so only a real change, such as a new setting, respawns.
fn env_changed(
    started: Option<&serde_json::Value>,
    session_meta: Option<&serde_json::Value>,
) -> bool {
    super::connection::meta_stable_env(session_meta).is_some_and(|env| Some(&env) != started)
}

/// Whether `declared` names different MCP servers than the agent was started with.
/// Headers carry per-turn credentials, so they never count as a change, and an
/// empty declaration means the caller declared nothing.
fn mcp_declaration_changed(started: &[serde_json::Value], declared: &[serde_json::Value]) -> bool {
    let identity = |servers: &[serde_json::Value]| -> Vec<serde_json::Value> {
        servers
            .iter()
            .map(|server| {
                let mut server = server.clone();
                if let Some(fields) = server.as_object_mut() {
                    fields.remove("headers");
                }
                server
            })
            .collect()
    };
    !declared.is_empty() && identity(started) != identity(declared)
}

fn get_or_insert_gate(map: &mut HashMap<String, Arc<Mutex<()>>>, key: &str) -> Arc<Mutex<()>> {
    map.entry(key.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// Returns true when a session must be skipped by the pool-full eviction scan
/// because it still has a turn in flight.
///
/// A missing activity handle means the session predates the handle map or was
/// already torn down; treat it as evictable, matching the pre-existing behaviour
/// for entries the scan cannot inspect.
fn candidate_in_flight(activity: Option<&SessionActivity>) -> bool {
    activity.is_some_and(|a| a.in_flight())
}

/// Returns true when a session should be treated as stale during idle cleanup.
///
/// `agent_turn_live` covers an agent-initiated turn that is relaying or parked on a
/// permission decision: it holds no mutex and leaves `last_active` frozen at the
/// last client prompt, so age alone would reap it mid-turn.
fn classify_idle(
    last_active: Instant,
    alive: bool,
    cutoff: Instant,
    agent_turn_live: bool,
) -> bool {
    !alive || (last_active < cutoff && !agent_turn_live)
}

/// Returns true when a locked, in-flight session has exceeded the hung threshold.
fn classify_hung(
    in_flight: bool,
    last_active_age: std::time::Duration,
    threshold: std::time::Duration,
    permission_wait_age: Option<std::time::Duration>,
) -> bool {
    in_flight
        && last_active_age > threshold
        && permission_wait_age.is_none_or(|age| age > threshold)
}

/// How long a turn may take to end after Stop before its agent counts as hung: one that ignores
/// `session/cancel` would otherwise work on, with whatever it started, until its turn ends.
const STOP_GRACE_SECS: u64 = 30;

/// Emit the force-evict warning with **both** ids redacted.
///
/// `key` is a pool key `<platform>:<channel_id>` (`acp_<uuid>`) and `session_id` is `sess_<uuid>`;
/// either resumes the session, so both are credentials. Extracted from the loop in `cleanup_idle`
/// so the redaction can be exercised by a test for real — R1 redacted the sites it enumerated and
/// this force-evict site was outside that list, logging both ids raw.
fn warn_force_evicting_hung(
    key: &str,
    session_id: Option<&str>,
    age_secs: u64,
    threshold_secs: u64,
    reason: &str,
) {
    warn!(
        thread_id = %crate::redact::redact_session_ids(key),
        session_id = %session_id.map(crate::redact::redact_session_ids).unwrap_or_default(),
        age_secs,
        threshold_secs,
        reason,
        "force-evicting hung session"
    );
}

/// Seconds of lock-free silence after which a session is no longer treated as
/// relaying an agent-initiated turn.
///
/// An agent-initiated turn (a scheduled wakeup, a post-turn write-back) streams
/// through the idle subscriber installed by `prompt_done`. Nobody holds the
/// connection mutex while it does, `prompt_in_flight` is false (it is cleared by
/// `prompt_done` itself, and `cleanup_idle` re-clears it whenever the mutex is
/// free), and `last_active` only advances on client prompts — so such a session
/// sorts as the *oldest* and is the first thing the eviction scan picks. The
/// relay stamps `SessionActivity::mark_agent_relay` for every update it
/// forwards, which is the only honest signal available without the mutex.
pub(crate) const AGENT_RELAY_GRACE_SECS: u64 = 120;

/// How long a prompt waits for a busy connection before it goes on with the running agent.
const CONTEXT_LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// A changed context that the running agent does not have yet. Names the reason, never values.
fn log_context_kept(thread_id: &str, reason: &str) {
    let thread_id = crate::redact::redact_session_ids(thread_id);
    info!(%thread_id, reason, "MCP servers or env changed, keeping the running session");
}

/// True while the relay stamp is fresh enough that an agent-initiated turn is
/// still streaming through the idle subscriber.
///
/// Shared with `SessionActivity::wait_phase()`, which must apply the same
/// grace period so a session doesn't report `agent_relay` forever after its
/// last forwarded update.
pub(crate) fn relay_is_streaming(relay_age: std::time::Duration, grace: std::time::Duration) -> bool {
    relay_age < grace
}

/// Returns true when a session must be skipped by the pool-full eviction scan and the idle sweep
/// because its agent-initiated relay is still forwarding updates.
fn candidate_relaying(activity: Option<&SessionActivity>, grace: std::time::Duration) -> bool {
    activity.is_some_and(|a| {
        a.agent_relay_age()
            .is_some_and(|age| relay_is_streaming(age, grace))
    })
}

/// Returns true when a session must be skipped because its agent-initiated
/// relay is parked on a permission decision.
///
/// Bounded by the same threshold `cleanup_idle` uses for hung sessions: a
/// decision nobody ever makes must not pin a pool slot forever, and that path
/// cannot reclaim this one (the relay holds no mutex and sets no in-flight
/// flag, so `classify_hung` never sees it).
fn candidate_awaiting_permission(
    activity: Option<&SessionActivity>,
    hung_threshold: std::time::Duration,
) -> bool {
    activity.is_some_and(|a| {
        a.agent_permission_wait_age()
            .is_some_and(|age| age < hung_threshold)
    })
}

/// Returns true when `candidate_last_active` is a better eviction target than `current_oldest`.
fn better_candidate(current_oldest: Option<Instant>, candidate_last_active: Instant) -> bool {
    match current_oldest {
        Some(oldest) => candidate_last_active < oldest,
        None => true,
    }
}

/// Prepare facade browser capabilities for one session: write the agent's facade MCP entry, and
/// mint its session token **only if that write succeeded**.
///
/// The token is useless without the config. The file carries
/// `Authorization: Bearer ${OPENAB_SESSION_TOKEN}`, and it is the artifact the OPERATOR wires in
/// — since D-15 openab writes only `.openab/mcp-facade.json`, which no agent reads on its own, so
/// the import or `--mcp-config` flag is what actually points the agent at the facade. The ordering
/// still holds for a narrower reason: if openab cannot even author that file, the session has no
/// path to the facade it could be wired to, and minting regardless would register a live
/// credential for a session that cannot use it and leave it valid until eviction, while the
/// failure showed up only as a warning. Returning `None` keeps the session running without
/// browser capabilities, which is the honest description of what actually happened.
async fn setup_facade_session(
    workdir: &str,
    facade_url: &str,
    channel_id: &str,
    registrar: &Arc<dyn crate::acp_mcp::SessionTokenRegistrar>,
) -> Option<String> {
    match crate::acp_mcp::write_facade_mcp_config(workdir, facade_url).await {
        Ok(()) => Some(registrar.mint(channel_id)),
        Err(e) => {
            tracing::error!(
                workdir, error = %e,
                "facade mcp config write failed — starting this session WITHOUT browser \
                 capabilities and not minting a session token that could never be presented"
            );
            None
        }
    }
}

/// Remove every non-`active` pool entry for `key`.
///
/// The single implementation for both hung eviction and [`SessionPool::reset_session`]; the latter
/// removes `active` itself and then calls this. It used to be a second copy of the same list, which
/// is how the two could drift — and the line most likely to be lost from a copy is the one below
/// about the creating gate, because it says *not* to remove something.
///
/// Hung eviction must NOT leave the session resumable: the old streaming task still holds an Arc
/// clone of the connection, so the agent process may be alive and mid-turn. If the session id
/// stayed in `suspended`/`persisted`, the next message would `session/load` the same session while
/// the old process still owns an in-flight turn.
/// Forgets a thread's live connection state but keeps its session id, persisted and
/// suspended, so the next `get_or_restore` loads that session instead of starting fresh.
fn suspend_entry(state: &mut PoolState, thread_id: &str, sid: &str) {
    state.cancel_handles.remove(thread_id);
    state.steering_handles.remove(thread_id);
    state.activity.remove(thread_id);
    state.pgids.remove(thread_id);
    state.persisted.insert(thread_id.to_string(), sid.to_string());
    state.suspended.insert(thread_id.to_string(), sid.to_string());
}

fn purge_session_entries(state: &mut PoolState, key: &str) {
    state.admission_permits.remove(key);
    state.cancel_handles.remove(key);
    state.steering_handles.remove(key);
    state.activity.remove(key);
    state.pgids.remove(key);
    state.suspended.remove(key);
    state.persisted.remove(key);
    state.stopped_at.remove(key);
    state.stop_began.remove(key);
    // Do NOT remove the creating gate: it is concurrency control, not session
    // state. Removing it while a holder still owns the old gate Arc would let
    // a concurrent get_or_create mint a fresh gate and run two creations for
    // the same key.
    state.session_workdirs.remove(key);
    state.session_mcp_servers.remove(key);
    state.session_meta.remove(key);
}

/// ACP's "resource not found" (`-32002`): what claude-agent-acp answers a
/// `session/load` with for a conversation it never persisted.
pub(crate) const ACP_RESOURCE_NOT_FOUND: i64 = -32002;

/// The agent does not hold this session, whether a prompt, a setting or a `session/load` asked.
/// ACP says "resource not found"; claude-agent-acp throws a plain "Session not found", which the
/// ACP SDK relays as an internal error, and says when the session it holds has ended; codex-acp
/// names the session in its own wording.
pub(crate) fn session_lost(err: &JsonRpcError) -> bool {
    if err.code == ACP_RESOURCE_NOT_FOUND
        || (err.code == -32603 && err.data_message().as_deref() == Some("Session not found"))
    {
        return true;
    }
    let text = load_error_text(err);
    // The rollout phrase is unambiguous, whatever code codex-acp relays it under.
    text.contains(CODEX_MISSING_THREAD_PHRASE)
        || (err.code == -32603 && text.contains(CLAUDE_ENDED_SESSION_PHRASE))
        // -32602 is also what an agent says about a genuinely malformed request, so there the
        // wording itself has to name the session.
        || (err.code == INVALID_PARAMS
            && SESSION_GONE_PHRASES.iter().any(|phrase| text.contains(phrase)))
}

/// codex-acp's answer while Codex cannot look up the ChatGPT account's workspace. It says nothing
/// about the saved session, and a `session/new` would only wait on the same lookup.
fn account_lookup_failed(err: &AcpRequestError) -> bool {
    matches!(err, AcpRequestError::Agent(err) if err.data_message().is_some_and(|detail| {
        detail.contains("workspace routing discovery failed")
            || detail.contains("workspace routing discovery timed out")
    }))
}

/// JSON-RPC "invalid params" (`-32602`), which codex-acp also uses for `Unknown session: <id>`.
const INVALID_PARAMS: i64 = -32602;

/// codex's app-server, relayed by codex-acp as an internal error, when it has no rollout
/// (transcript) for the thread it was asked to resume.
const CODEX_MISSING_THREAD_PHRASE: &str = "no rollout found";

/// claude-agent-acp, relayed as an internal error, for a session whose SDK stream has ended.
const CLAUDE_ENDED_SESSION_PHRASE: &str = "claude agent session has ended";

/// Wording an agent uses when the session it was asked about does not exist. Matched
/// case-insensitively against the error's message and its `data` detail, because the phrasing is
/// the agent's own; only the stable part of each known phrase is listed.
const SESSION_GONE_PHRASES: &[&str] = &[
    // codex-acp, as invalid params.
    "unknown session",
    "session not found",
    "no such session",
    "session does not exist",
    // claude-agent-acp's CLI, before the adapter maps it to -32002.
    "no conversation found",
];

/// An agent error's own wording, lowercased: the JSON-RPC message plus the detail it carries in
/// `error.data` (codex-acp reports its app-server error there).
fn load_error_text(err: &JsonRpcError) -> String {
    let mut text = err.message.to_lowercase();
    if let Some(detail) = err.data_message() {
        text.push(' ');
        text.push_str(&detail.to_lowercase());
    }
    text
}

/// How long an agent gets to act on a `session/cancel` before its group is signalled.
const KILL_GRACE: std::time::Duration = std::time::Duration::from_secs(10);

/// Escalating kill for a hung agent's process group: wait `grace` for the
/// session/cancel attempt, SIGTERM, wait 2s, SIGKILL. Mirrors
/// `AcpConnection::kill_process_group`, which cannot run here because the
/// hung task never drops its connection Arc. `still_needed` is checked after `grace`: a
/// connection dropped meanwhile has already killed and reaped its group, whose pgid may be reused.
async fn kill_pgid_after_grace(
    pgid: Option<i32>,
    grace: std::time::Duration,
    still_needed: impl Fn() -> bool,
) {
    let Some(pgid) = pgid.filter(|p| *p > 0) else {
        return;
    };
    tokio::time::sleep(grace).await;
    if !still_needed() {
        return;
    }
    #[cfg(unix)]
    {
        unsafe {
            libc::kill(-pgid, libc::SIGTERM);
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        unsafe {
            libc::kill(-pgid, libc::SIGKILL);
        }
    }
    #[cfg(not(unix))]
    crate::acp::connection::kill_process_group(pgid);
}

/// Remove a hung session from all pool maps. Returns true if the exact
/// connection captured at classification time was still registered; when a
/// fresh replacement exists for the key, nothing is touched.
fn apply_hung_eviction(
    state: &mut PoolState,
    key: &str,
    expected: &Arc<Mutex<AcpConnection>>,
) -> bool {
    if remove_if_same_handle(&mut state.active, key, expected).is_none() {
        return false;
    }
    purge_session_entries(state, key);
    true
}

/// Record `token` as the facade token for `key`, revoking whatever token it supersedes.
///
/// A superseded token belongs to a predecessor connection under the same key. Its `AcpConnection`
/// DropGuard normally revokes it, but if that predecessor is hung (a stuck streaming task still
/// holds an Arc) the guard never fires — so revoking the superseded token here is what stops it
/// staying valid for the channel after a successor takes over (F3). Revocation is by exact token
/// and idempotent, so overlapping with the guard on a clean replacement is harmless.
fn install_facade_token(
    state: &mut PoolState,
    key: &str,
    token: String,
    registrar: Option<&Arc<dyn crate::acp_mcp::SessionTokenRegistrar>>,
) {
    if let Some(superseded) = state.facade_tokens.insert(key.to_string(), token) {
        if let Some(registrar) = registrar {
            registrar.revoke(&superseded);
        }
    }
}

/// Revoke and forget the facade token recorded for `key`, if any.
///
/// Called from every path that removes a connection from `active` (hung eviction, idle eviction,
/// reset, suspend). On the clean paths the connection also drops and its guard revokes the same
/// token — idempotent — but the hung path is the one that needs this: the guard cannot fire while
/// the hung task holds an Arc, so without a synchronous revoke here the token outlives the eviction
/// and `AcpTunnelSource` (channel-only authorization) would let the hung predecessor reach a
/// successor's tunnel (F3). `purge_session_entries` deliberately does NOT touch `facade_tokens`, so
/// this can run *after* `apply_hung_eviction` and still find the token to revoke.
fn revoke_facade_token_for_key(
    state: &mut PoolState,
    key: &str,
    registrar: Option<&Arc<dyn crate::acp_mcp::SessionTokenRegistrar>>,
) {
    if let Some(token) = state.facade_tokens.remove(key) {
        if let Some(registrar) = registrar {
            registrar.revoke(&token);
        }
    }
}

/// One stop request per running task. The string id matches no pending request.
fn stop_task_requests(session_id: &str, snapshot: &serde_json::Value) -> Vec<serde_json::Value> {
    let tasks = snapshot["asyncTasks"].as_object().into_iter().flatten();
    tasks
        .filter(|(_, task)| task["state"] == "running")
        .map(|(id, _)| {
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": format!("openab-stop:{id}"),
                "method": "_session/async_task/stop",
                "params": {"sessionId": session_id, "asyncTaskId": id}
            })
        })
        .collect()
}

/// Write a `session/cancel` notification straight to the agent's stdin.
///
/// Uses the lock-free cancel handle rather than the connection mutex, so it works
/// even while a turn is streaming (which holds that mutex).
async fn send_session_cancel(
    stdin: &Arc<tokio::sync::Mutex<tokio::process::ChildStdin>>,
    session_id: &str,
) -> Result<()> {
    let data = serde_json::to_string(&serde_json::json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {"sessionId": session_id}
    }))?;
    use tokio::io::AsyncWriteExt;
    let mut w = stdin.lock().await;
    w.write_all(data.as_bytes()).await?;
    w.write_all(b"\n").await?;
    w.flush().await?;
    Ok(())
}

impl SessionPool {
    /// Read without taking the per-session mutex held throughout a prompt.
    /// This neither loads a session nor claims its output/permission routes.
    pub async fn execution_session_keys(&self) -> Vec<String> {
        let state = self.state.read().await;
        let mut keys: Vec<_> = state
            .activity
            .keys()
            .chain(state.creating.keys())
            .cloned()
            .collect();
        keys.sort();
        keys.dedup();
        keys
    }

    pub async fn steer_session(
        &self,
        thread_id: &str,
        prompt: serde_json::Value,
    ) -> Result<serde_json::Value, (i32, String)> {
        let handle = self
            .state
            .read()
            .await
            .steering_handles
            .get(thread_id)
            .cloned()
            .ok_or_else(|| {
                (
                    -32004,
                    "This session does not support native steering".into(),
                )
            })?;
        handle.steer(prompt).await
    }

    /// Swaps a session's credentials mid-turn: the files the live agent reads,
    /// and the stored meta a respawn rewrites them from. Applies only while the
    /// session still holds `expected`, so a late refresh never replaces the
    /// credentials a later prompt installed.
    pub async fn refresh_session_credentials(
        &self,
        thread_id: &str,
        expected: &serde_json::Value,
        credentials: serde_json::Value,
    ) -> Result<()> {
        // The per-session lock orders all writes to this credentials directory without
        // making unrelated state probes wait for the filesystem.
        let lock = self.credentials_lock(thread_id);
        let guard = lock.lock_owned().await;
        let (previous, next) = {
            let mut state = self.state.write().await;
            let meta = state
                .session_meta
                .get_mut(thread_id)
                .filter(|meta| meta.is_object())
                .ok_or_else(|| anyhow!("No session to refresh"))?;
            if &meta[SESSION_CREDENTIALS_META_KEY] != expected {
                return Err(anyhow!("Session credentials changed since this refresh"));
            }
            let previous = meta.clone();
            let mut next = previous.clone();
            next[SESSION_CREDENTIALS_META_KEY] = credentials;
            *meta = next.clone();
            (previous, next)
        };
        // The detached task finishes the write and any rollback even if its caller is
        // cancelled. The owned per-session guard remains held until both complete.
        let state = Arc::clone(&self.state);
        let root = self.credentials_root.clone();
        let thread_id = thread_id.to_string();
        tokio::spawn(async move {
            let (result, _guard) =
                Self::write_credentials(root, thread_id.clone(), Some(next.clone()), guard).await;
            match result {
                Ok(_) => Ok(()),
                Err(error) => {
                    let mut state = state.write().await;
                    if let Some(meta) = state.session_meta.get_mut(&thread_id) {
                        if *meta == next {
                            *meta = previous;
                        }
                    }
                    Err(error.into())
                }
            }
        })
        .await
        .map_err(anyhow::Error::from)?
    }

    /// Takes the changed standing instructions the session's latest prompt carries, so a
    /// later prompt that brings no session meta, or a restore, cannot deliver them again.
    pub async fn take_instructions_update(&self, thread_id: &str) -> Option<String> {
        let mut state = self.state.write().await;
        let meta = state.session_meta.get_mut(thread_id)?.as_object_mut()?;
        let update = meta.remove(super::connection::INSTRUCTIONS_UPDATE_META_KEY)?;
        update.as_str().map(str::to_owned)
    }

    pub async fn execution_snapshot(&self, thread_id: &str) -> serde_json::Value {
        let state = self.state.read().await;
        let loading = state
            .creating
            .get(thread_id)
            .is_some_and(|gate| gate.try_lock().is_err());
        match state.activity.get(thread_id) {
            Some(activity) => {
                let mut snapshot = activity.execution.snapshot();
                snapshot["steeringSupported"] =
                    serde_json::json!(state.steering_handles.contains_key(thread_id));
                snapshot["activityPhase"] = activity.wait_phase();
                if loading && !activity.in_flight() {
                    snapshot["operation"] = serde_json::json!("loading");
                }
                snapshot
            }
            None if loading => serde_json::json!({"state": "unknown", "operation": "loading"}),
            None => serde_json::json!({"state": "dormant"}),
        }
    }

    pub fn new(
        config: AgentConfig,
        max_sessions: usize,
        hung_threshold_secs: u64,
        default_config_options: HashMap<String, String>,
    ) -> Self {
        let openab_dir = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("/tmp"))
            .join(".openab");
        let _ = std::fs::create_dir_all(&openab_dir);
        let mapping_path = openab_dir.join("thread_map.json");
        let meta_path = openab_dir.join("session_meta.json");
        let credentials_root = openab_dir.join("credentials");
        let suspended = Self::load_mapping(&mapping_path);
        let session_workdirs = Self::load_mapping(&meta_path);
        Self {
            state: Arc::new(RwLock::new(PoolState {
                active: HashMap::new(),
                admission_permits: HashMap::new(),
                cancel_handles: HashMap::new(),
                steering_handles: HashMap::new(),
                facade_tokens: HashMap::new(),
                activity: HashMap::new(),
                pgids: HashMap::new(),
                persisted: suspended.clone(),
                suspended,
                creating: HashMap::new(),
                stopped_at: HashMap::new(),
                stop_began: HashMap::new(),
                session_workdirs,
                session_mcp_servers: HashMap::new(),
                session_meta: HashMap::new(),
            })),
            config,
            max_sessions,
            admission: Arc::new(Semaphore::new(max_sessions)),
            hung_threshold_secs,
            mapping_path,
            meta_path,
            mapping_order: Arc::new(OrderedFile::default()),
            meta_order: Arc::new(OrderedFile::default()),
            credentials_root,
            credentials_locks: std::sync::Mutex::new(HashMap::new()),
            default_config_options,
            session_registrar: None,
            facade_url: None,
            spare: None,
        }
    }

    /// `[pool] prewarm`: keep one initialized agent ready and give it to the next new or
    /// restored session, instead of starting one while the user waits.
    pub fn with_prewarm(mut self, prewarm: bool) -> Self {
        if !prewarm {
            return self;
        }
        let mut env = self.config.env.clone();
        env.insert("NUPHOS_PREWARM".to_string(), "1".to_string());
        let spare = Arc::new(Spare {
            slot: Mutex::new(None),
            command: self.config.command.clone(),
            args: self.config.args.clone(),
            working_dir: self.config.working_dir.clone(),
            env,
            inherit_env: self.config.inherit_env.clone(),
        });
        spare.refill();
        self.spare = Some(spare);
        self
    }

    /// Wire the facade session-token registrar + facade URL, set by the root
    /// when `[mcp]` is running. With both present the pool does its half: mints
    /// one token per session, injects it as `OPENAB_SESSION_TOKEN` in the agent
    /// process env, and writes the static facade MCP entry once per workdir.
    ///
    /// That is necessary but NOT sufficient for browser capabilities to route
    /// through the facade. The operator must still put the written entry in front
    /// of the agent, and a `type:acp` server must actually attach over `/acp` —
    /// admission is that transport auth, not a config allowlist (D-29 removed
    /// `[[mcp.acp_servers]]`, reversing D-20).
    pub fn with_facade_sessions(
        mut self,
        registrar: Option<Arc<dyn crate::acp_mcp::SessionTokenRegistrar>>,
        facade_url: Option<String>,
    ) -> Self {
        self.session_registrar = registrar;
        self.facade_url = facade_url;
        self
    }

    fn load_mapping(path: &Path) -> HashMap<String, String> {
        match std::fs::read_to_string(path) {
            Ok(data) => serde_json::from_str(&data).unwrap_or_else(|e| {
                warn!(path = %path.display(), error = %e, "corrupt mapping file, starting fresh");
                HashMap::new()
            }),
            Err(_) => HashMap::new(),
        }
    }

    fn credentials_lock(&self, thread_id: &str) -> Arc<Mutex<()>> {
        let mut locks = self
            .credentials_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(thread_id).and_then(std::sync::Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(Mutex::new(()));
        locks.insert(thread_id.to_string(), Arc::downgrade(&lock));
        lock
    }

    async fn write_credentials(
        root: PathBuf,
        thread_id: String,
        meta: Option<serde_json::Value>,
        guard: tokio::sync::OwnedMutexGuard<()>,
    ) -> (
        std::io::Result<Option<PathBuf>>,
        Option<tokio::sync::OwnedMutexGuard<()>>,
    ) {
        match tokio::task::spawn_blocking(move || {
            let result = try_write_session_credentials(&root, &thread_id, meta.as_ref());
            (result, guard)
        })
        .await
        {
            Ok((result, guard)) => (result, Some(guard)),
            Err(error) => (Err(std::io::Error::other(error)), None),
        }
    }

    fn snapshot_mapping(&self, persisted: &HashMap<String, String>) -> MapSnapshot {
        self.mapping_order.snapshot(persisted.clone())
    }

    fn snapshot_meta(&self, workdirs: &HashMap<String, String>) -> MapSnapshot {
        self.meta_order.snapshot(workdirs.clone())
    }

    async fn write_snapshot(path: PathBuf, order: Arc<OrderedFile>, (seq, snapshot): MapSnapshot) {
        let task = tokio::task::spawn_blocking(move || {
            let mut written = order.written.lock().unwrap_or_else(|e| e.into_inner());
            if seq <= *written {
                return;
            }
            let result = serde_json::to_string_pretty(&snapshot)
                .map_err(std::io::Error::other)
                .and_then(|data| {
                    let tmp = path.with_extension("json.tmp");
                    std::fs::write(&tmp, data).and_then(|_| std::fs::rename(&tmp, &path))
                });
            match result {
                Ok(()) => *written = seq,
                Err(error) => {
                    warn!(path = %path.display(), %error, "failed to persist session state")
                }
            }
        });
        if let Err(error) = task.await {
            warn!(%error, "session state writer failed");
        }
    }

    async fn save_mapping(&self, snapshot: MapSnapshot) {
        Self::write_snapshot(
            self.mapping_path.clone(),
            Arc::clone(&self.mapping_order),
            snapshot,
        )
        .await;
    }

    async fn save_meta(&self, snapshot: MapSnapshot) {
        Self::write_snapshot(
            self.meta_path.clone(),
            Arc::clone(&self.meta_order),
            snapshot,
        )
        .await;
    }

    /// Reserve one pool slot before any ACP process is spawned.
    ///
    /// A dead connection being rebuilt keeps its existing slot. Otherwise a
    /// full pool may suspend the oldest idle connection to make room. The
    /// returned permit remains local while initialization is in flight, so a
    /// failed or cancelled creation releases capacity automatically.
    async fn reserve_admission(
        &self,
        thread_id: &str,
        eviction_candidate: Option<EvictionCandidate>,
        skipped_locked_candidates: usize,
    ) -> Result<OwnedSemaphorePermit, SessionStartError> {
        let mut state = self.state.write().await;

        // Rebuilding a dead connection consumes the same logical slot. Move
        // its permit out of the active map and hold it across initialization.
        if let Some(permit) = state.admission_permits.remove(thread_id) {
            return Ok(permit);
        }

        if let Ok(permit) = Arc::clone(&self.admission).try_acquire_owned() {
            return Ok(permit);
        }

        let mut mapping = None;
        if let Some((key, expected_conn, _, sid)) = eviction_candidate {
            // The candidate was idle when scanned, but it may have started a
            // turn since then. Never evict a connection that is busy now.
            let Ok(_idle_guard) = expected_conn.try_lock() else {
                warn!(
                    max_sessions = self.max_sessions,
                    "pool full but the idle eviction candidate became busy"
                );
                return Err(SessionStartError::PoolExhausted(self.max_sessions));
            };

            let activity = state.activity.get(&key).map(Arc::as_ref);
            if candidate_in_flight(activity)
                || candidate_relaying(
                    activity,
                    std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS),
                )
                || candidate_awaiting_permission(
                    activity,
                    std::time::Duration::from_secs(self.hung_threshold_secs),
                )
            {
                return Err(SessionStartError::PoolExhausted(self.max_sessions));
            }
            if remove_if_same_handle(&mut state.active, &key, &expected_conn).is_some() {
                state.admission_permits.remove(&key);
                state.cancel_handles.remove(&key);
                state.steering_handles.remove(&key);
                state.activity.remove(&key);
                state.pgids.remove(&key);
                revoke_facade_token_for_key(&mut state, &key, self.session_registrar.as_ref());
                info!(evicted = %crate::redact::redact_session_ids(&key), "pool full, suspending oldest idle session before replacement spawn");
                if let Some(sid) = sid {
                    state.persisted.insert(key.clone(), sid.clone());
                    state.suspended.insert(key, sid);
                } else {
                    state.persisted.remove(&key);
                }
                mapping = Some(self.snapshot_mapping(&state.persisted));
            } else {
                warn!(evicted = %crate::redact::redact_session_ids(&key), "pool full but eviction candidate changed before removal");
            }
        } else if skipped_locked_candidates > 0 {
            warn!(
                max_sessions = self.max_sessions,
                skipped_locked_candidates,
                "pool full but all other sessions were busy during eviction scan"
            );
        }

        let permit = Arc::clone(&self.admission)
            .try_acquire_owned()
            .map_err(|_| SessionStartError::PoolExhausted(self.max_sessions));
        drop(state);
        if let Some(mapping) = mapping {
            self.save_mapping(mapping).await;
        }
        permit
    }

    /// Check if session state exists for this thread (active, suspended, or persisted).
    #[allow(dead_code)]
    pub async fn has_active_session(&self, thread_id: &str) -> bool {
        let state = self.state.read().await;
        // Any of these means the thread already has session state.
        if state.suspended.contains_key(thread_id) || state.persisted.contains_key(thread_id) {
            return true;
        }
        if let Some(conn) = state.active.get(thread_id) {
            match conn.try_lock() {
                Ok(c) => return c.alive(),
                Err(_) => return true, // lock held = connection busy streaming = alive
            }
        }
        false
    }

    pub async fn get_or_create(
        &self,
        thread_id: &str,
        working_dir_override: Option<&str>,
        mcp_servers: &[serde_json::Value],
        session_meta: Option<&serde_json::Value>,
    ) -> Result<bool, SessionStartError> {
        self.get_or_restore(
            thread_id,
            working_dir_override,
            mcp_servers,
            session_meta,
            false,
        )
        .await
    }

    /// Removes an idle live connection whose MCP declaration or env is out of date, keeping its
    /// native session resumable and its admission slot for the replacement spawn.
    /// Returns that session id, or leaves the agent running: `Err(None)` when nothing changed,
    /// `Err(Some(reason))` when something did but it cannot resume its session or may be busy.
    async fn suspend_for_context_change(
        &self,
        thread_id: &str,
        handle: &Arc<Mutex<AcpConnection>>,
        declared: &[serde_json::Value],
        session_meta: Option<&serde_json::Value>,
    ) -> Result<String, Option<&'static str>> {
        let mut state = self.state.write().await;
        let conn = handle.try_lock().map_err(|_| Some("lock_busy"))?;
        let env_stale = env_changed(conn.stable_env.as_ref(), session_meta);
        if !(env_stale || mcp_declaration_changed(&conn.mcp_servers, declared)) {
            return Err(None);
        }
        // Without session/load the replacement would start a new conversation.
        if !conn.supports_load_session {
            return Err(Some("no_load_session"));
        }
        let sid = conn.acp_session_id.clone().ok_or(None)?;
        drop(conn);
        let activity = state.activity.get(thread_id).map(Arc::as_ref);
        // The relay grace only guesses at a live agent turn. A changed env does not wait it
        // out while the agent's state says none is running.
        let env_stale_at_rest = env_stale && activity.is_some_and(|a| a.execution.is_at_rest());
        if candidate_in_flight(activity) {
            return Err(Some("in_flight"));
        }
        let grace = std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS);
        if !env_stale_at_rest && candidate_relaying(activity, grace) {
            return Err(Some("relaying"));
        }
        let hung = std::time::Duration::from_secs(self.hung_threshold_secs);
        if candidate_awaiting_permission(activity, hung) {
            return Err(Some("permission_pending"));
        }
        remove_if_same_handle(&mut state.active, thread_id, handle).ok_or(None)?;
        info!(thread_id = %crate::redact::redact_session_ids(thread_id), "MCP servers or env changed, respawning idle session");
        suspend_entry(&mut state, thread_id, &sid);
        let mapping = self.snapshot_mapping(&state.persisted);
        drop(state);
        self.save_mapping(mapping).await;
        Ok(sid)
    }

    /// Drops a thread's connection but keeps its session id, so the next `get_or_create`
    /// restores the session with `session/load`, or starts a new one where that is gone too.
    /// For an agent that no longer holds the session its process still runs.
    pub async fn suspend_session(&self, thread_id: &str) {
        let mut state = self.state.write().await;
        let Some(_handle) = state.active.remove(thread_id) else {
            return;
        };
        // From the pool's own record: a waiting prompt may hold the connection.
        if let Some(sid) = state.persisted.get(thread_id).cloned() {
            info!(thread_id = %crate::redact::redact_session_ids(thread_id), "agent lost its session, restoring it");
            suspend_entry(&mut state, thread_id, &sid);
            let mapping = self.snapshot_mapping(&state.persisted);
            drop(state);
            self.save_mapping(mapping).await;
        }
    }

    /// Restore only a known native session, without a prompt or output attachment.
    pub async fn restore_for_config(
        &self,
        thread_id: &str,
        mcp_servers: &[serde_json::Value],
        meta: Option<&serde_json::Value>,
    ) -> Result<()> {
        self.get_or_restore(thread_id, None, mcp_servers, meta, true)
            .await?;
        Ok(())
    }

    async fn get_or_restore(
        &self,
        thread_id: &str,
        working_dir_override: Option<&str>,
        mcp_servers: &[serde_json::Value],
        session_meta: Option<&serde_json::Value>,
        restore_only: bool,
    ) -> Result<bool, SessionStartError> {
        let working_dir_override = working_dir_override.or_else(|| meta_working_dir(session_meta));
        let began = std::time::Instant::now();
        // A prompt waits out a short hold so that the check below can read the connection,
        // as its send queues behind the same lock. Nothing is read or held across the wait:
        // the session may be replaced or removed meanwhile.
        if session_meta.is_some() && !restore_only {
            let busy = self.state.read().await.active.get(thread_id).cloned();
            if let Some(handle) = busy {
                let _ = tokio::time::timeout(CONTEXT_LOCK_WAIT, handle.lock()).await;
            }
        }
        let credentials_lock = self.credentials_lock(thread_id);
        let credentials_guard = Arc::clone(&credentials_lock).lock_owned().await;
        let (create_gate, context_changed) = {
            let mut state = self.state.write().await;
            // Against the last prompt: a busy connection cannot say what it started with.
            let last_servers = state.session_mcp_servers.get(thread_id);
            let last_meta = state.session_meta.get(thread_id);
            let last_env = super::connection::meta_stable_env(last_meta);
            let context_changed = !restore_only
                && (last_servers.is_some_and(|last| mcp_declaration_changed(last, mcp_servers))
                    || env_changed(last_env.as_ref(), session_meta));
            if restore_only
                && !state.persisted.contains_key(thread_id)
                && !state.active.contains_key(thread_id)
            {
                return Err(anyhow!("No saved native session to restore").into());
            }
            // A non-empty declaration updates the stored set used by the next
            // spawn. An idle live agent is respawned below when it differs.
            if !restore_only
                && !mcp_servers.is_empty()
                && state.session_mcp_servers.get(thread_id).map(Vec::as_slice) != Some(mcp_servers)
            {
                state
                    .session_mcp_servers
                    .insert(thread_id.to_string(), mcp_servers.to_vec());
            }
            if let Some(meta) = session_meta.filter(|_| !restore_only) {
                if state.session_meta.get(thread_id) != Some(meta) {
                    state
                        .session_meta
                        .insert(thread_id.to_string(), meta.clone());
                }
            }
            let gate = get_or_insert_gate(&mut state.creating, thread_id);
            (gate, context_changed)
        };
        // A live agent keeps its spawn-time env; credentials reach it through
        // these files, refreshed on every prompt.
        let (result, credentials_guard) = Self::write_credentials(
            self.credentials_root.clone(),
            thread_id.to_string(),
            session_meta.cloned(),
            credentials_guard,
        )
        .await;
        if let Err(error) = result {
            warn!(%error, "could not write session credentials");
        }
        drop(credentials_guard);
        let _create_guard = create_gate.lock().await;

        let (existing, saved_session_id) = {
            let state = self.state.read().await;
            (
                state.active.get(thread_id).cloned(),
                state.suspended.get(thread_id).cloned(),
            )
        };

        let had_existing = existing.is_some();
        let mut saved_session_id = saved_session_id;
        if let Some(handle) = existing {
            // Never await the existing connection's mutex here: we hold the
            // per-thread creating gate, so blocking on a hung connection would
            // permanently jam ALL future messages for this thread_id (F1).
            // Lock held = busy streaming = alive (same convention as
            // has_active_session); cleanup_idle owns hung recovery.
            let Ok(conn) = handle.try_lock() else {
                if context_changed {
                    log_context_kept(thread_id, "lock_busy");
                }
                return Ok(false);
            };
            if conn.alive() {
                // The agent read its MCP tool lists and env when it
                // started. When either has changed since, suspend it between
                // turns, as the idle sweep does, so the spawn below resumes the
                // same conversation with them. Never mid-turn.
                drop(conn);
                if restore_only {
                    return Ok(false);
                }
                let suspended = self
                    .suspend_for_context_change(thread_id, &handle, mcp_servers, session_meta)
                    .await;
                match suspended {
                    Ok(sid) => saved_session_id = Some(sid),
                    Err(kept) => {
                        if let Some(reason) = kept {
                            log_context_kept(thread_id, reason);
                        }
                        return Ok(false);
                    }
                }
            } else if saved_session_id.is_none() {
                saved_session_id = conn.acp_session_id.clone();
            }
        }

        if restore_only {
            let _credentials_guard = credentials_lock.lock().await;
            if saved_session_id.is_none() {
                return Err(anyhow!("No saved native session to restore").into());
            }
            let mut state = self.state.write().await;
            state
                .session_mcp_servers
                .insert(thread_id.to_string(), mcp_servers.to_vec());
            if let Some(meta) = session_meta {
                state
                    .session_meta
                    .insert(thread_id.to_string(), meta.clone());
            }
        }

        // Snapshot active handles so we can inspect them outside the state lock.
        // The activity handle comes along because a session can be mid-turn while
        // its connection mutex is free: a turn parked on an out-of-band reply (for
        // example `session/request_permission`) holds no lock and emits no ACP
        // traffic, so `try_lock` and `last_active` both make it look like the
        // oldest idle session.
        let snapshot: ActiveWithActivity = {
            let state = self.state.read().await;
            state
                .active
                .iter()
                .map(|(k, v)| (k.clone(), Arc::clone(v), state.activity.get(k).cloned()))
                .collect()
        };

        let relay_grace = std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS);
        let hung_threshold = std::time::Duration::from_secs(self.hung_threshold_secs);
        let mut eviction_candidate: Option<EvictionCandidate> = None;
        let mut skipped_locked_candidates = 0usize;
        let mut skipped_in_flight_candidates = 0usize;
        let mut skipped_relaying_candidates = 0usize;
        let mut skipped_permission_candidates = 0usize;
        for (key, conn, activity) in snapshot {
            if key == thread_id {
                continue;
            }
            // Never suspend a session whose agent-initiated turn is mid-relay.
            // That turn carries no client request id, so nothing downstream can
            // tell it apart from a turn that simply never ends: killing the agent
            // strands the consumer on a stream that stops without a terminal
            // update. `in_flight` does not cover this — it is false for the whole
            // relay — so the relay stamp is checked on its own.
            if candidate_relaying(activity.as_deref(), relay_grace) {
                skipped_relaying_candidates += 1;
                continue;
            }
            // The relay stamp ages out while a human is deciding; the wait
            // itself is what says the turn is still alive.
            if candidate_awaiting_permission(activity.as_deref(), hung_threshold) {
                skipped_permission_candidates += 1;
                continue;
            }
            // Never suspend a session that still has a turn in flight. Doing so
            // kills the agent process mid-turn: every pending tool call fails with
            // "Tool use aborted", the client's replies are dropped as belonging to
            // a superseded turn, and the turn ends without a stop reason, so the
            // conversation appears stuck forever. Genuinely hung turns are still
            // reclaimed by `cleanup_idle` via `classify_hung`.
            if candidate_in_flight(activity.as_deref()) {
                skipped_in_flight_candidates += 1;
                continue;
            }
            let conn_handle = Arc::clone(&conn);
            let Ok(conn) = conn.try_lock() else {
                skipped_locked_candidates += 1;
                continue;
            };
            let candidate = (
                key,
                conn_handle,
                conn.last_active,
                conn.acp_session_id.clone(),
            );
            if better_candidate(
                eviction_candidate.as_ref().map(|(_, _, t, _)| *t),
                candidate.2,
            ) {
                eviction_candidate = Some(candidate);
            }
        }

        let admission_permit = self
            .reserve_admission(
                thread_id,
                eviction_candidate,
                skipped_locked_candidates
                    + skipped_in_flight_candidates
                    + skipped_relaying_candidates
                    + skipped_permission_candidates,
            )
            .await?;

        // Resolve effective working directory: stored per-session > explicit override > global config.
        // Stored value has highest priority to enforce immutability (ADR §4.5).
        let (stored_workdir, session_mcp_servers) = {
            let state = self.state.read().await;
            (
                state.session_workdirs.get(thread_id).cloned(),
                state
                    .session_mcp_servers
                    .get(thread_id)
                    .cloned()
                    .unwrap_or_default(),
            )
        };

        let effective_workdir = if let Some(stored) = stored_workdir {
            stored
        } else if let Some(wd) = working_dir_override {
            wd.to_string()
        } else {
            self.config.working_dir.clone()
        };

        // Browser capabilities for an `acp:` session come from the OAB MCP Facade and nowhere
        // else: mint a per-session token (it rides the agent spawn below as OPENAB_SESSION_TOKEN)
        // and write the static facade entry before the agent boots. The returned guard revokes
        // that token when this connection is dropped, on any evict path.
        //
        // There is no transport fallback. Without `[mcp]` the root wires no registrar, and the
        // session simply starts without browser capabilities — which is the honest outcome and is
        // reported once at startup rather than being silently substituted per session.
        let mut session_token: Option<String> = None;
        let facade_token_guard: Option<tokio_util::sync::DropGuard> = match (
            thread_id.strip_prefix("acp:"),
            self.session_registrar.as_ref(),
            self.facade_url.as_ref(),
        ) {
            (Some(channel_id), Some(registrar), Some(facade_url)) => {
                match setup_facade_session(&effective_workdir, facade_url, channel_id, registrar)
                    .await
                {
                    Some(token) => {
                        session_token = Some(token.clone());
                        info!(thread_id = %crate::redact::redact_session_ids(thread_id), "session token minted for facade browser capabilities");
                        // The guard carries the TOKEN it minted, not the channel. A replaced
                        // session's teardown runs after its successor has already re-minted for
                        // the same channel, so revoking by channel would strip the live token and
                        // silently cut the new agent off from the facade; revoking this exact
                        // token is a no-op by then (R1).
                        let ct = tokio_util::sync::CancellationToken::new();
                        let child = ct.child_token();
                        let registrar = registrar.clone();
                        tokio::spawn(async move {
                            child.cancelled().await;
                            registrar.revoke(&token);
                        });
                        Some(ct.drop_guard())
                    }
                    // No config, so no token and no revoke guard to arm. The session still
                    // starts — it simply has no browser capabilities.
                    None => None,
                }
            }
            _ => None,
        };

        // Build the replacement connection outside the state lock so one stuck
        // initialization does not block all unrelated sessions.
        let mut base_env = self.config.env.clone();
        let credentials_guard = Arc::clone(&credentials_lock).lock_owned().await;
        let current_meta = {
            let state = self.state.read().await;
            state.session_meta.get(thread_id).cloned()
        };
        let session_meta = current_meta;
        let (result, credentials_guard) = Self::write_credentials(
            self.credentials_root.clone(),
            thread_id.to_string(),
            session_meta.clone(),
            credentials_guard,
        )
        .await;
        let credentials_dir = match result {
            Ok(dir) => dir,
            Err(error) => {
                warn!(%error, "could not write session credentials");
                None
            }
        };
        drop(credentials_guard);
        if let Some(dir) = credentials_dir {
            base_env.insert(
                SESSION_CREDENTIALS_DIR_ENV.to_string(),
                dir.to_string_lossy().into_owned(),
            );
        }
        let spawn_env: std::collections::HashMap<String, String> = {
            let mut env = base_env;
            if let Some(tok) = &session_token {
                // The static facade MCP entry references ${OPENAB_SESSION_TOKEN};
                // the value lives only in this agent process's environment.
                env.insert("OPENAB_SESSION_TOKEN".to_string(), tok.clone());
            }
            env
        };
        // Callers may pass a per-session working directory that doesn't exist
        // yet (e.g. per-conversation isolation). Create it so the spawn's
        // current_dir() doesn't fail.
        let _ = std::fs::create_dir_all(&effective_workdir);
        let spare = self.spare.as_ref().and_then(|spare| {
            let conn = spare.take();
            spare.refill();
            conn
        });
        // A spare started under the pool's env takes the session's along with it.
        let session_meta = if spare.is_some() {
            Some(with_spawn_env(session_meta, &spawn_env, &self.config.env))
        } else {
            session_meta
        };
        let mut new_conn = match spare {
            Some(conn) => conn,
            None => {
                let agent = AgentCommand {
                    command: &self.config.command,
                    args: &self.config.args,
                    working_dir: &effective_workdir,
                    env: &spawn_env,
                    inherit_env: &self.config.inherit_env,
                };
                self.unless_stopped(
                    thread_id,
                    began,
                    spawn_initialized(&agent, &LOCKED_STATE_RETRY_DELAYS),
                )
                .await??
            }
        };

        let mut resumed = false;
        if let Some(ref sid) = saved_session_id {
            if new_conn.supports_load_session {
                let load = new_conn.session_load(
                    sid,
                    &effective_workdir,
                    &session_mcp_servers,
                    session_meta.as_ref(),
                );
                match self.unless_stopped(thread_id, began, load).await? {
                    Ok(()) => {
                        info!(thread_id = %crate::redact::redact_session_ids(thread_id), session_id = %crate::redact::redact_session_ids(sid), "session resumed via session/load");
                        resumed = true;
                    }
                    Err(e) if restore_only => {
                        return Err(anyhow::Error::new(e)
                            .context("Could not restore the saved native session")
                            .into());
                    }
                    Err(e) if account_lookup_failed(&e) => return Err(e.into()),
                    // Whatever else the reason, the turn continues in a new session: failing it instead
                    // only leaves the user stuck, since every next turn meets the same saved
                    // session. `session_reset` below tells them the saved context was dropped.
                    Err(e) => {
                        warn!(thread_id = %crate::redact::redact_session_ids(thread_id), session_id = %crate::redact::redact_session_ids(sid), error = %e,
                            "session/load failed, creating new session");
                    }
                }
            }
        }

        if !resumed {
            if restore_only {
                return Err(anyhow!("Agent does not support restoring the saved session").into());
            }
            // A restored session or a stale live entry that cannot be resumed: either way the
            // caller is continuing after an unexpected session loss.
            let replaces = had_existing || saved_session_id.is_some();
            let session_meta = if replaces {
                for_replacement(session_meta)
            } else {
                session_meta
            };
            let new = new_conn.session_new(
                &effective_workdir,
                &session_mcp_servers,
                session_meta.as_ref(),
            );
            self.unless_stopped(thread_id, began, new).await??;

            if replaces {
                new_conn.session_reset = true;
                new_conn.refuse_reset_prompt = session_meta
                    .as_ref()
                    .is_some_and(|meta| meta["ai.nuphos/refuseReplacedPrompt"] == true);
            }
        }

        // default_config_options are process-level, so they must be reapplied
        // on every spawn, including a resumed session/load.
        for (config_id, value) in &self.default_config_options {
            if let Err(e) = new_conn.set_config_option(config_id, value).await {
                warn!(config_id, value, error = %e, "failed to set default config option");
            }
        }

        let cancel_handle = new_conn.cancel_handle();
        let steering_handle = new_conn.steering_handle();
        let activity_handle = new_conn.activity_handle();
        let child_pgid = new_conn.child_pgid();
        let cancel_session_id = new_conn.acp_session_id.clone().unwrap_or_default();
        new_conn.set_facade_token_guard(facade_token_guard);
        let new_conn = Arc::new(Mutex::new(new_conn));

        let mut state = self.state.write().await;

        // Another task may have created a healthy connection while we were
        // initializing this one.
        if let Some(existing) = state.active.get(thread_id).cloned() {
            let Ok(existing) = existing.try_lock() else {
                return Ok(false);
            };
            if existing.alive() {
                return Ok(false);
            }
            warn!(thread_id = %crate::redact::redact_session_ids(thread_id), "stale connection, rebuilding");
            drop(existing);
            state.active.remove(thread_id);
            state.cancel_handles.remove(thread_id);
            state.steering_handles.remove(thread_id);
            state.activity.remove(thread_id);
            state.pgids.remove(thread_id);
        }

        if cancel_session_id.is_empty() {
            state.persisted.remove(thread_id);
        } else {
            state
                .persisted
                .insert(thread_id.to_string(), cancel_session_id.clone());
        }
        state.suspended.remove(thread_id);
        state
            .admission_permits
            .insert(thread_id.to_string(), admission_permit);
        state.active.insert(thread_id.to_string(), new_conn);
        if let Some(handle) = steering_handle {
            state.steering_handles.insert(thread_id.to_string(), handle);
        }
        state
            .activity
            .insert(thread_id.to_string(), activity_handle);
        if let Some(pgid) = child_pgid {
            state.pgids.insert(thread_id.to_string(), pgid);
        }
        if !cancel_session_id.is_empty() {
            state
                .cancel_handles
                .insert(thread_id.to_string(), (cancel_handle, cancel_session_id));
        }
        // Record this connection's exact token lock-free, revoking any predecessor token it
        // supersedes under the same key (its guard cannot fire if that predecessor is hung). F3.
        if let Some(token) = session_token {
            install_facade_token(
                &mut state,
                thread_id,
                token,
                self.session_registrar.as_ref(),
            );
        }
        let mapping = self.snapshot_mapping(&state.persisted);

        // Persist workspace override only after session spawn succeeded (口渡 F2).
        let meta = if working_dir_override.is_some() {
            state
                .session_workdirs
                .entry(thread_id.to_string())
                .or_insert_with(|| effective_workdir.clone());
            Some(self.snapshot_meta(&state.session_workdirs))
        } else {
            None
        };

        drop(state);
        self.save_mapping(mapping).await;
        if let Some(meta) = meta {
            self.save_meta(meta).await;
        }

        // Return true only for genuinely new sessions — not resumed or reconnected ones.
        // A session with prior state (saved_session_id or had_existing) is a resume,
        // even if we had to spawn a new ACP process. ADR §2.2: directives are first-message-only.
        let is_fresh = !had_existing && saved_session_id.is_none();
        Ok(is_fresh)
    }

    /// Get mutable access to a connection. Caller must have called get_or_create first.
    ///
    /// Only the per-connection `Mutex` is held during `f`; the pool-level
    /// `RwLock` is acquired briefly (read-only) to look up the `Arc` and then
    /// released, so other connections can be used concurrently.
    pub async fn with_connection<F, R>(&self, thread_id: &str, f: F) -> Result<R>
    where
        F: for<'a> FnOnce(
            &'a mut AcpConnection,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<R>> + Send + 'a>,
        >,
    {
        let conn = {
            let state = self.state.read().await;
            state.active.get(thread_id).cloned().ok_or_else(|| {
                anyhow!(
                    "no connection for thread {}",
                    crate::redact::redact_session_ids(thread_id)
                )
            })?
        };

        let mut conn = conn.lock().await;
        f(&mut conn).await
    }

    /// What a new session of this agent offers, read from a process that never
    /// joins the pool and is killed when this returns. With `model`, the
    /// choices are read after selecting it, since effort and speed depend on it.
    pub async fn fresh_config_options(
        &self,
        model: Option<&str>,
    ) -> std::result::Result<serde_json::Value, (i32, String)> {
        let workdir = &self.config.working_dir;
        let _ = std::fs::create_dir_all(workdir);
        let mut conn = spawn_initialized(
            &AgentCommand {
                command: &self.config.command,
                args: &self.config.args,
                working_dir: workdir,
                env: &self.config.env,
                inherit_env: &self.config.inherit_env,
            },
            &[],
        )
        .await
        .map_err(|_| (-32603, "Agent did not start".to_string()))?;
        conn.session_new(workdir, &[], None)
            .await
            .map_err(|_| (-32603, "Agent did not start a session".to_string()))?;
        for (config_id, value) in &self.default_config_options {
            let _ = conn.set_config_option_strict(config_id, value).await;
        }
        if let Some(model) = model {
            let option = conn
                .config_options
                .iter()
                .find(|o| o.category.as_deref() == Some("model") || o.id == "model")
                .filter(|o| o.options.iter().any(|choice| choice.value == model))
                .ok_or((-32602, "Unknown model".to_string()))?;
            if option.current_value != model {
                let id = option.id.clone();
                conn.set_config_option_strict(&id, model)
                    .await
                    .map_err(|_| (-32603, "Agent did not select the model".to_string()))?;
            }
        }
        Ok(serde_json::json!({ "configOptions": conn.config_options }))
    }

    /// Get cached configOptions for a session (e.g. available models).
    pub async fn get_config_options(&self, thread_id: &str) -> Vec<ConfigOption> {
        let state = self.state.read().await;
        let conn = match state.active.get(thread_id) {
            Some(c) => c.clone(),
            None => return Vec::new(),
        };
        drop(state);
        let conn = conn.lock().await;
        conn.config_options.clone()
    }

    /// Set a config option (e.g. model) via ACP and return updated options.
    pub async fn set_config_option(
        &self,
        thread_id: &str,
        config_id: &str,
        value: &str,
    ) -> Result<Vec<ConfigOption>> {
        let conn = {
            let state = self.state.read().await;
            state.active.get(thread_id).cloned().ok_or_else(|| {
                anyhow!(
                    "no connection for thread {}",
                    crate::redact::redact_session_ids(thread_id)
                )
            })?
        };
        let mut conn = conn.lock().await;
        conn.set_config_option(config_id, value).await
    }

    /// Control an existing inner session without attaching an output sink,
    /// starting a prompt, or changing the session's execution principal. A setting the
    /// agent rejects as a lost session restores the session once and is sent again.
    pub async fn session_config_options(
        &self,
        thread_id: &str,
        selection: Option<(&str, &str)>,
    ) -> std::result::Result<serde_json::Value, (i32, String)> {
        for retry_lost_session in [true, false] {
            let handle = self
                .state
                .read()
                .await
                .active
                .get(thread_id)
                .cloned()
                .ok_or_else(|| {
                    (
                        -32004,
                        "Session is not running; send a message to resume it".into(),
                    )
                })?;
            let mut conn = handle.try_lock().map_err(|_| {
                (
                    -32005,
                    "Session is responding; wait for the current turn to finish".into(),
                )
            })?;
            if !conn.alive() {
                return Err((
                    -32004,
                    "Session is not running; send a message to resume it".into(),
                ));
            }
            if let Some((id, value)) = selection {
                let valid = conn.config_options.iter().any(|option| {
                    option.id == id && option.options.iter().any(|choice| choice.value == value)
                });
                if !valid {
                    return Err((-32602, "Unknown configuration option or value".into()));
                }
                if let Err(e) = conn.set_config_option_strict(id, value).await {
                    let session_gone = e
                        .downcast_ref::<JsonRpcError>()
                        .is_some_and(session_lost);
                    if !(session_gone && retry_lost_session) {
                        return Err((
                            -32603,
                            "Agent could not confirm the configuration change".into(),
                        ));
                    }
                    // The agent lost the session: restore it as a prompt does, then send
                    // the setting once more. The old process exits before the new starts.
                    drop(conn);
                    drop(handle);
                    self.suspend_session(thread_id).await;
                    self.restore_for_config(thread_id, &[], None)
                        .await
                        .map_err(|_| (-32004, "Saved session could not be restored".into()))?;
                    continue;
                }
            }
            return Ok(serde_json::json!({ "configOptions": conn.config_options }));
        }
        unreachable!("the second pass never retries")
    }

    /// Query account-level usage/billing from the backend agent for a session
    /// (kiro-cli extension). Fails when there is no active session for the
    /// thread or the backend does not support usage queries.
    pub async fn get_usage(&self, thread_id: &str) -> Result<crate::acp::protocol::UsageReport> {
        let conn = {
            let state = self.state.read().await;
            state.active.get(thread_id).cloned().ok_or_else(|| {
                anyhow!(
                    "no connection for thread {}",
                    crate::redact::redact_session_ids(thread_id)
                )
            })?
        };
        let mut conn = conn.lock().await;
        conn.get_usage().await
    }

    /// Runs one step of starting an agent, dropping it if Stop is asked after `began`.
    /// The agent has no session to cancel yet, so dropping it ends its process.
    async fn unless_stopped<T>(
        &self,
        thread_id: &str,
        began: std::time::Instant,
        step: impl std::future::Future<Output = T>,
    ) -> Result<T> {
        let stopped = async {
            while !self.stopped_since(thread_id, began).await {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        };
        tokio::select! {
            output = step => Ok(output),
            () = stopped => Err(anyhow!("Stopped before the agent started")),
        }
    }

    /// Cancel the current in-flight operation for a session.
    /// Uses pre-stored cancel handles to avoid locking the connection (which is held during streaming).
    pub async fn cancel_session(self: &Arc<Self>, thread_id: &str) -> Result<()> {
        let (stdin, session_id) = {
            let mut state = self.state.write().await;
            let now = std::time::Instant::now();
            state.stopped_at.insert(thread_id.to_string(), now);
            let turn_age = state.activity.get(thread_id).map(|activity| activity.turn_age());
            if let Some(age) = turn_age {
                let turn_began = now.checked_sub(age).unwrap_or(now);
                if state.stop_began.get(thread_id).is_none_or(|at| *at < turn_began) {
                    state.stop_began.insert(thread_id.to_string(), now);
                    let (pool, key) = (Arc::clone(self), thread_id.to_string());
                    tokio::spawn(async move { pool.end_if_stop_ignored(&key, now).await });
                }
            }
            if let Some(activity) = state.activity.get(thread_id) {
                if activity.in_flight() || activity.execution.snapshot()["state"] == "active" {
                    activity.execution.operation("cancelling");
                }
            }
            state
                .cancel_handles
                .get(thread_id)
                .cloned()
                .ok_or_else(|| {
                    anyhow!(
                        "no session for thread {}",
                        crate::redact::redact_session_ids(thread_id)
                    )
                })?
        };
        tracing::info!(session_id = %crate::redact::redact_session_ids(&session_id), "sending session/cancel");
        send_session_cancel(&stdin, &session_id).await
    }

    /// Ends the agent of a turn still going `STOP_GRACE_SECS` after its first Stop: one that
    /// ignores `session/cancel` would otherwise work on, with whatever it started.
    async fn end_if_stop_ignored(&self, key: &str, stop: std::time::Instant) {
        tokio::time::sleep(std::time::Duration::from_secs(STOP_GRACE_SECS)).await;
        let mut state = self.state.write().await;
        // A turn that began after the Stop is not the stopped one.
        let Some(age) = state
            .activity
            .get(key)
            .filter(|activity| activity.in_flight() && activity.turn_age() > stop.elapsed())
            .map(|activity| activity.turn_age())
        else {
            return;
        };
        let Some(conn) = state.active.get(key).cloned() else {
            return;
        };
        // A connection nobody holds has no turn left to end.
        if state.stop_began.get(key) != Some(&stop) || conn.try_lock().is_ok() {
            return;
        }
        let session_id = state.cancel_handles.get(key).map(|(_, sid)| sid.clone());
        warn_force_evicting_hung(
            key,
            session_id.as_deref(),
            age.as_secs(),
            STOP_GRACE_SECS,
            "stop ignored",
        );
        let pgid = state.pgids.get(key).copied();
        apply_hung_eviction(&mut state, key, &conn);
        revoke_facade_token_for_key(&mut state, key, self.session_registrar.as_ref());
        let mapping = self.snapshot_mapping(&state.persisted);
        let meta = self.snapshot_meta(&state.session_workdirs);
        drop(state);
        self.save_mapping(mapping).await;
        self.save_meta(meta).await;
        let still_open = Arc::downgrade(&conn);
        drop(conn);
        // The cancel went out with the Stop, so there is nothing left to wait for.
        kill_pgid_after_grace(pgid, std::time::Duration::ZERO, move || {
            still_open.strong_count() > 0
        })
        .await;
    }

    /// Ask the agent to stop every background task the session still runs.
    pub async fn stop_background_tasks(&self, thread_id: &str) -> Result<()> {
        let (stdin, session_id, snapshot) = {
            let state = self.state.read().await;
            let (Some((stdin, session_id)), Some(activity)) = (
                state.cancel_handles.get(thread_id).cloned(),
                state.activity.get(thread_id),
            ) else {
                return Ok(());
            };
            (stdin, session_id, activity.execution.snapshot())
        };
        use tokio::io::AsyncWriteExt;
        for data in stop_task_requests(&session_id, &snapshot) {
            let mut w = stdin.lock().await;
            w.write_all(format!("{data}\n").as_bytes()).await?;
            w.flush().await?;
        }
        Ok(())
    }

    /// Whether Stop was asked for this thread at or after `since`. A turn that has
    /// waited since then for its session to open must not be sent to the agent.
    pub async fn stopped_since(&self, thread_id: &str, since: std::time::Instant) -> bool {
        let state = self.state.read().await;
        state
            .stopped_at
            .get(thread_id)
            .is_some_and(|at| *at >= since)
    }

    /// Reset a session: cancel any in-flight operation, remove the active connection,
    /// and clear all suspended state. The ACP process is killed when the last Arc reference
    /// drops; a turn still streaming holds one, so its process group is killed after a grace.
    /// The next message will
    /// trigger a fresh `get_or_create` with a new ACP session.
    pub async fn reset_session(&self, thread_id: &str) -> Result<()> {
        // Send session/cancel via the lock-free stdin handle first.
        // This stops in-flight streaming even while with_connection() holds the
        // connection mutex, so the old process finishes promptly.
        if let Some((stdin, session_id)) = {
            let state = self.state.read().await;
            state.cancel_handles.get(thread_id).cloned()
        } {
            tracing::info!(session_id = %crate::redact::redact_session_ids(&session_id), "reset: sending session/cancel");
            // Best-effort: a reset proceeds even if the agent's stdin is already gone.
            let _ = send_session_cancel(&stdin, &session_id).await;
        }

        let mut state = self.state.write().await;
        let removed = state.active.remove(thread_id);
        let had_active = removed.is_some();
        // A turn still streaming holds the connection, so nothing drops it to end the agent: an
        // agent that ignores the cancel would work on, with whatever it started. A turn that ends
        // within the grace drops the connection, which ends the agent itself, so the kill only
        // goes ahead if the connection is still held when the grace is over.
        if let Some(conn) = removed.map(|conn| Arc::downgrade(&conn)) {
            let pgid = state.pgids.get(thread_id).copied();
            tokio::spawn(kill_pgid_after_grace(pgid, KILL_GRACE, move || {
                conn.strong_count() > 0
            }));
        }
        // Everything else a reset clears is exactly what hung eviction clears, including the rule
        // that the creating gate survives. Call the one implementation rather than keeping a second
        // copy of the list: the copies are what let the two drift, and the gate rule is precisely
        // the kind of line that gets dropped from a duplicate without anyone noticing.
        purge_session_entries(&mut state, thread_id);
        // Resetting a hung session drops the map's Arc but not the one the stuck task holds, so the
        // guard cannot revoke — do it synchronously here too (F3).
        revoke_facade_token_for_key(&mut state, thread_id, self.session_registrar.as_ref());
        let mapping = self.snapshot_mapping(&state.persisted);
        let meta = self.snapshot_meta(&state.session_workdirs);
        drop(state);
        self.save_mapping(mapping).await;
        self.save_meta(meta).await;
        if had_active {
            info!(thread_id = %crate::redact::redact_session_ids(thread_id), "session reset");
            Ok(())
        } else {
            Err(anyhow!(
                "no session for thread {}",
                crate::redact::redact_session_ids(thread_id)
            ))
        }
    }

    /// Suspend the oldest idle, resumable worker idle at least `min_idle_secs` seconds.
    pub async fn reclaim_idle_session(&self, min_idle_secs: u64) -> bool {
        let min_idle = std::time::Duration::from_secs(min_idle_secs);
        let mut state = self.state.write().await;
        let mut oldest = None;
        for (key, handle) in &state.active {
            // A caller may already hold a handle or be restoring this thread.
            if Arc::strong_count(handle) != 1
                || state
                    .creating
                    .get(key)
                    .is_some_and(|gate| gate.try_lock().is_err())
            {
                continue;
            }
            let Ok(conn) = handle.try_lock() else {
                continue;
            };
            let Some(activity) = state.activity.get(key) else {
                continue;
            };
            if !conn.supports_load_session
                || conn.last_active.elapsed() < min_idle
                || activity.in_flight()
                || activity.prompt_permission_wait_age().is_some()
                || activity.agent_permission_wait_age().is_some()
                || candidate_relaying(
                    Some(activity),
                    std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS),
                )
                || !activity.execution.idle_for_reclaim()
            {
                continue;
            }
            if let Some(sid) = &conn.acp_session_id {
                if better_candidate(oldest.as_ref().map(|(_, _, t)| *t), conn.last_active) {
                    oldest = Some((key.clone(), sid.clone(), conn.last_active));
                }
            }
        }
        let Some((key, sid, _)) = oldest else {
            return false;
        };
        state.active.remove(&key);
        state.admission_permits.remove(&key);
        revoke_facade_token_for_key(&mut state, &key, self.session_registrar.as_ref());
        suspend_entry(&mut state, &key, &sid);
        let mapping = self.snapshot_mapping(&state.persisted);
        drop(state);
        self.save_mapping(mapping).await;
        info!(thread_id = %crate::redact::redact_session_ids(&key), "suspended idle session under host memory pressure");
        true
    }

    pub async fn cleanup_idle(&self, ttl_secs: u64) {
        let cutoff = Instant::now() - std::time::Duration::from_secs(ttl_secs);
        let hung_threshold = std::time::Duration::from_secs(self.hung_threshold_secs);
        let relay_grace = std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS);

        let (snapshot, activity_map, cancel_map, pgid_map) = {
            let state = self.state.read().await;
            let snapshot: ActiveSnapshot = state
                .active
                .iter()
                .map(|(k, v)| (k.clone(), Arc::clone(v)))
                .collect();
            (
                snapshot,
                state.activity.clone(),
                state.cancel_handles.clone(),
                state.pgids.clone(),
            )
        };

        let mut stale = Vec::new();
        let mut hung: Vec<(String, Arc<Mutex<AcpConnection>>)> = Vec::new();
        for (key, conn) in snapshot {
            // Skip active sessions for this cleanup round instead of waiting on
            // their per-connection mutex. A busy session is not idle unless hung.
            let conn_handle = Arc::clone(&conn);
            let Ok(conn) = conn.try_lock() else {
                if let Some(activity) = activity_map.get(&key) {
                    if classify_hung(
                        activity.in_flight(),
                        activity.age(),
                        hung_threshold,
                        activity.prompt_permission_wait_age(),
                    ) {
                        let session_id = cancel_map.get(&key).map(|(_, sid)| sid.clone());
                        warn_force_evicting_hung(
                            &key,
                            session_id.as_deref(),
                            activity.age().as_secs(),
                            self.hung_threshold_secs,
                            "hung",
                        );
                        // Best-effort session/cancel via the lock-free stdin
                        // handle, detached so a wedged stdin can never block
                        // cleanup (and never while holding `state`). The hung
                        // task never unwinds, so AcpConnection::Drop never
                        // fires; after the cancel attempt, kill the child
                        // process group directly or the agent leaks forever (F4).
                        let stdin_handle = cancel_map.get(&key).map(|(stdin, _)| Arc::clone(stdin));
                        let pgid = pgid_map.get(&key).copied();
                        let still_open = Arc::downgrade(&conn_handle);
                        tokio::spawn(async move {
                            if let (Some(stdin), Some(session_id)) = (stdin_handle, session_id) {
                                let _ = tokio::time::timeout(
                                    std::time::Duration::from_secs(5),
                                    async move {
                                        if let Ok(data) =
                                            serde_json::to_string(&serde_json::json!({
                                                "jsonrpc": "2.0",
                                                "method": "session/cancel",
                                                "params": {"sessionId": session_id}
                                            }))
                                        {
                                            use tokio::io::AsyncWriteExt;
                                            let mut w = stdin.lock().await;
                                            let _ = w.write_all(data.as_bytes()).await;
                                            let _ = w.write_all(b"\n").await;
                                            let _ = w.flush().await;
                                        }
                                    },
                                )
                                .await;
                            }
                            kill_pgid_after_grace(pgid, KILL_GRACE, move || {
                                still_open.strong_count() > 0
                            })
                            .await;
                        });
                        hung.push((key, conn_handle));
                    }
                }
                continue;
            };
            // try_lock success means no turn is streaming under
            // with_connection, so a true in_flight flag is stale (the turn
            // aborted without prompt_done). Self-heal it so the session can
            // never be falsely classified as hung later.
            let activity = activity_map.get(&key).map(Arc::as_ref);
            if let Some(activity) = activity {
                if activity.in_flight() {
                    activity.set_in_flight(false);
                    activity.touch();
                }
            }
            // The same guards the pool-full eviction scan applies.
            let agent_turn_live = candidate_relaying(activity, relay_grace)
                || candidate_awaiting_permission(activity, hung_threshold);
            if classify_idle(conn.last_active, conn.alive(), cutoff, agent_turn_live) {
                stale.push((key, conn_handle, conn.acp_session_id.clone()));
            }
        }

        if stale.is_empty() && hung.is_empty() {
            return;
        }

        let mut state = self.state.write().await;
        for (key, expected_conn, sid) in stale {
            if remove_if_same_handle(&mut state.active, &key, &expected_conn).is_some() {
                info!(thread_id = %crate::redact::redact_session_ids(&key), "cleaning up idle session");
                state.admission_permits.remove(&key);
                state.cancel_handles.remove(&key);
                state.steering_handles.remove(&key);
                state.activity.remove(&key);
                state.pgids.remove(&key);
                revoke_facade_token_for_key(&mut state, &key, self.session_registrar.as_ref());
                if let Some(sid) = sid {
                    state.persisted.insert(key.clone(), sid.clone());
                    state.suspended.insert(key, sid);
                } else {
                    state.persisted.remove(&key);
                    state.session_workdirs.remove(&key);
                }
            }
        }
        for (key, expected_conn) in hung {
            if apply_hung_eviction(&mut state, &key, &expected_conn) {
                // The DropGuard cannot fire — the hung streaming task still holds an Arc, so the
                // connection never drops. Revoke the exact token synchronously, or it keeps
                // resolving to the channel and a successor's tunnel becomes reachable by the hung
                // predecessor (F3). Safe after `apply_hung_eviction`: its `purge_session_entries`
                // leaves `facade_tokens` alone.
                revoke_facade_token_for_key(&mut state, &key, self.session_registrar.as_ref());
            } else {
                warn!(thread_id = %crate::redact::redact_session_ids(&key), "hung session was replaced before eviction; maps untouched");
            }
        }
        let mapping = self.snapshot_mapping(&state.persisted);
        let meta = self.snapshot_meta(&state.session_workdirs);
        drop(state);
        self.save_mapping(mapping).await;
        self.save_meta(meta).await;
    }

    pub async fn shutdown(&self) {
        if let Some(spare) = &self.spare {
            spare.slot.lock().await.take();
        }
        // Snapshot active handles, then drop state lock before awaiting
        // per-connection mutexes (lock ordering: never hold state while
        // awaiting a connection lock).
        let snapshot: Vec<(String, Arc<Mutex<AcpConnection>>)> = {
            let state = self.state.read().await;
            state
                .active
                .iter()
                .map(|(k, v)| (k.clone(), Arc::clone(v)))
                .collect()
        };

        let mut session_ids: Vec<(String, String)> = Vec::new();
        for (key, conn) in snapshot {
            let conn = conn.lock().await;
            if let Some(sid) = conn.acp_session_id.clone() {
                session_ids.push((key, sid));
            }
        }

        let mut state = self.state.write().await;
        for (key, sid) in session_ids {
            state.persisted.insert(key.clone(), sid.clone());
            state.suspended.insert(key, sid);
        }
        let mapping = self.snapshot_mapping(&state.persisted);
        let count = state.active.len();
        state.active.clear();
        state.admission_permits.clear();
        state.cancel_handles.clear();
        state.steering_handles.clear();
        state.activity.clear();
        state.pgids.clear();
        drop(state);
        self.save_mapping(mapping).await;
        info!(count, "pool shutdown complete");
    }
}

/// `_meta` key a client uses to choose the folder a session runs in. Like a
/// `[[ws:...]]` directive it applies only when the session is first spawned, and
/// the stored workdir keeps it fixed afterwards.
const WORKING_DIR_META_KEY: &str = "dev.openab/workingDir";

fn meta_working_dir(meta: Option<&serde_json::Value>) -> Option<&str> {
    meta?
        .get(WORKING_DIR_META_KEY)?
        .as_str()
        .filter(|dir| Path::new(dir).is_absolute())
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_running_background_tasks_are_asked_to_stop() {
        let snapshot = serde_json::json!({"asyncTasks": {
            "a": {"state": "running"}, "b": {"state": "completed"}
        }});
        let requests = super::stop_task_requests("s1", &snapshot);
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0]["method"], "_session/async_task/stop");
        assert_eq!(
            requests[0]["params"],
            serde_json::json!({"sessionId": "s1", "asyncTaskId": "a"})
        );
        assert!(super::stop_task_requests("s1", &serde_json::json!({})).is_empty());
    }

    /// A turn that ends within the grace has dropped its connection, which ended and reaped the
    /// agent's group; the delayed kill must then signal nothing, as that pgid may be reused.
    #[cfg(target_os = "linux")]
    #[tokio::test(start_paused = true)]
    async fn delayed_kill_signals_nothing_once_the_connection_is_gone() {
        use std::os::unix::process::CommandExt;
        let mut child = std::process::Command::new("sleep")
            .arg("60")
            .process_group(0)
            .spawn()
            .unwrap();
        let pgid = child.id() as i32;
        kill_pgid_after_grace(Some(pgid), super::KILL_GRACE, || false).await;
        // Real time: a killed child needs a moment to become waitable, and tokio's clock is paused.
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(child.try_wait().unwrap().is_none(), "the group was signalled");
        kill_pgid_after_grace(Some(pgid), super::KILL_GRACE, || true).await;
        assert_eq!(
            std::os::unix::process::ExitStatusExt::signal(&child.wait().unwrap()),
            Some(libc::SIGTERM),
            "the group was not killed"
        );
    }

    use super::{
        better_candidate, candidate_awaiting_permission, candidate_in_flight, candidate_relaying,
        classify_hung, classify_idle, env_changed, get_or_insert_gate,
        mcp_declaration_changed, meta_working_dir, purge_session_entries, relay_is_streaming, remove_if_same_handle,
        kill_pgid_after_grace, PoolState, AGENT_RELAY_GRACE_SECS,
    };
    use crate::acp::connection::SessionActivity;
    use crate::acp::protocol::JsonRpcError;
    use std::collections::HashMap;
    use std::sync::Arc;
    use tokio::sync::Mutex;
    use tokio::time::Instant;

    /// Registrar double that records every mint, so a test can assert one never happened.
    #[derive(Default)]
    struct CountingRegistrar {
        minted: std::sync::Mutex<Vec<String>>,
        revoked: std::sync::Mutex<Vec<String>>,
    }
    impl CountingRegistrar {
        fn revoked(&self) -> Vec<String> {
            self.revoked.lock().unwrap().clone()
        }
    }
    impl crate::acp_mcp::SessionTokenRegistrar for CountingRegistrar {
        fn mint(&self, channel_id: &str) -> String {
            self.minted.lock().unwrap().push(channel_id.to_string());
            "token-xyz".to_string()
        }
        fn revoke(&self, token: &str) {
            self.revoked.lock().unwrap().push(token.to_string());
        }
    }

    /// Build an empty `PoolState` for a helper-level test.
    fn empty_pool_state() -> super::PoolState {
        super::PoolState {
            active: HashMap::new(),
            admission_permits: HashMap::new(),
            cancel_handles: HashMap::new(),
            steering_handles: HashMap::new(),
            facade_tokens: HashMap::new(),
            activity: HashMap::new(),
            pgids: HashMap::new(),
            suspended: HashMap::new(),
            persisted: HashMap::new(),
            creating: HashMap::new(),
            stopped_at: HashMap::new(),
            stop_began: HashMap::new(),
            session_workdirs: HashMap::new(),
            session_mcp_servers: HashMap::new(),
            session_meta: HashMap::new(),
        }
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn state_probe_survives_a_blocked_mapping_write() {
        use std::io::Read;
        use std::time::Duration;
        let dir = tempfile::tempdir().unwrap();
        let mapping = dir.path().join("thread_map.json");
        let fifo = mapping.with_extension("json.tmp");
        assert!(std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success());
        let pool = Arc::new(super::SessionPool {
            state: Arc::new(tokio::sync::RwLock::new(empty_pool_state())),
            config: crate::config::AgentConfig::default(),
            max_sessions: 4,
            admission: Arc::new(tokio::sync::Semaphore::new(4)),
            hung_threshold_secs: 60,
            mapping_path: mapping,
            meta_path: dir.path().join("session_meta.json"),
            mapping_order: Arc::new(super::OrderedFile::default()),
            meta_order: Arc::new(super::OrderedFile::default()),
            credentials_root: dir.path().join("credentials"),
            credentials_locks: std::sync::Mutex::new(HashMap::new()),
            default_config_options: HashMap::new(),
            session_registrar: None,
            facade_url: None,
            spare: None,
        });
        let writer_pool = Arc::clone(&pool);
        let writer = tokio::spawn(async move { writer_pool.reset_session("first").await });
        tokio::time::timeout(Duration::from_secs(5), async {
            while pool.mapping_order.written.try_lock().is_ok() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let result =
            tokio::time::timeout(Duration::from_secs(3), pool.execution_snapshot("other")).await;
        let reader = std::thread::spawn(move || {
            let mut data = String::new();
            std::fs::File::open(fifo)
                .unwrap()
                .read_to_string(&mut data)
                .unwrap();
        });
        let _ = tokio::time::timeout(Duration::from_secs(5), writer)
            .await
            .unwrap();
        reader.join().unwrap();
        assert!(
            result.is_ok(),
            "a blocked state-file write blocked another session's probe"
        );
    }

    #[tokio::test]
    async fn concurrent_saves_keep_the_newest_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("thread_map.json");
        let pool = super::SessionPool {
            state: Arc::new(tokio::sync::RwLock::new(empty_pool_state())),
            config: crate::config::AgentConfig::default(),
            max_sessions: 4,
            admission: Arc::new(tokio::sync::Semaphore::new(4)),
            hung_threshold_secs: 60,
            mapping_path: path.clone(),
            meta_path: dir.path().join("session_meta.json"),
            mapping_order: Arc::new(super::OrderedFile::default()),
            meta_order: Arc::new(super::OrderedFile::default()),
            credentials_root: dir.path().join("credentials"),
            credentials_locks: std::sync::Mutex::new(HashMap::new()),
            default_config_options: HashMap::new(),
            session_registrar: None,
            facade_url: None,
            spare: None,
        };
        let older = HashMap::from([("session".into(), "old".into())]);
        let newer = HashMap::from([("session".into(), "new".into())]);
        // Simulate a newer snapshot winning the race to disk.
        let older = pool.snapshot_mapping(&older);
        let newer = pool.snapshot_mapping(&newer);
        let pool = Arc::new(pool);
        let slow_pool = Arc::clone(&pool);
        let (release, wait) = tokio::sync::oneshot::channel::<()>();
        let slow = tokio::spawn(async move {
            wait.await.unwrap();
            slow_pool.save_mapping(older).await;
        });
        pool.save_mapping(newer).await;
        release.send(()).unwrap();
        slow.await.unwrap();
        let saved: HashMap<String, String> =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(saved.get("session").map(String::as_str), Some("new"));
    }

    #[tokio::test]
    async fn concurrent_credential_refreshes_keep_expected_value_and_disk_consistent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("credentials");
        let mut state = empty_pool_state();
        state.session_meta.insert(
            "session".into(),
            serde_json::json!({
                "dev.openab/credentials": {"TOKEN": "initial"}
            }),
        );
        let pool = super::SessionPool {
            state: Arc::new(tokio::sync::RwLock::new(state)),
            config: crate::config::AgentConfig::default(),
            max_sessions: 4,
            admission: Arc::new(tokio::sync::Semaphore::new(4)),
            hung_threshold_secs: 60,
            mapping_path: dir.path().join("thread_map.json"),
            meta_path: dir.path().join("session_meta.json"),
            mapping_order: Arc::new(super::OrderedFile::default()),
            meta_order: Arc::new(super::OrderedFile::default()),
            credentials_root: root.clone(),
            credentials_locks: std::sync::Mutex::new(HashMap::new()),
            default_config_options: HashMap::new(),
            session_registrar: None,
            facade_url: None,
            spare: None,
        };
        let expected = serde_json::json!({"TOKEN": "initial"});
        let (first, second) = tokio::join!(
            pool.refresh_session_credentials(
                "session",
                &expected,
                serde_json::json!({"TOKEN": "one"})
            ),
            pool.refresh_session_credentials(
                "session",
                &expected,
                serde_json::json!({"TOKEN": "two"})
            ),
        );
        assert_ne!(first.is_ok(), second.is_ok());
        let state = pool.state.read().await;
        let expected_token = state.session_meta["session"]["dev.openab/credentials"]["TOKEN"]
            .as_str()
            .unwrap();
        let file = crate::acp::session_credentials::session_credentials_dir(&root, "session")
            .join("TOKEN");
        assert_eq!(std::fs::read_to_string(file).unwrap(), expected_token);
    }

    /// A prompt that brings no session meta, or a restore, keeps the stored meta; the
    /// instructions update in it must reach the agent once, not again on those turns.
    #[tokio::test]
    async fn an_instructions_update_is_delivered_once() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = empty_pool_state();
        state.session_meta.insert(
            "session".into(),
            serde_json::json!({ "ai.nuphos/instructionsUpdate": "Ship on Mondays." }),
        );
        let pool = super::SessionPool {
            state: Arc::new(tokio::sync::RwLock::new(state)),
            config: crate::config::AgentConfig::default(),
            max_sessions: 4,
            admission: Arc::new(tokio::sync::Semaphore::new(4)),
            hung_threshold_secs: 60,
            mapping_path: dir.path().join("thread_map.json"),
            meta_path: dir.path().join("session_meta.json"),
            mapping_order: Arc::new(super::OrderedFile::default()),
            meta_order: Arc::new(super::OrderedFile::default()),
            credentials_root: dir.path().join("credentials"),
            credentials_locks: std::sync::Mutex::new(HashMap::new()),
            default_config_options: HashMap::new(),
            session_registrar: None,
            facade_url: None,
            spare: None,
        };
        assert_eq!(
            pool.take_instructions_update("session").await.as_deref(),
            Some("Ship on Mondays.")
        );
        assert_eq!(pool.take_instructions_update("session").await, None);
        assert_eq!(pool.take_instructions_update("unknown").await, None);
    }

    /// F3: replacing a hung predecessor's token revokes the predecessor's EXACT token and leaves
    /// the successor's standing. Without the revoke the predecessor token keeps resolving to the
    /// channel and — since `AcpTunnelSource` authorizes by channel — could reach the successor's
    /// tunnel. Exercises the production `install_facade_token`.
    #[test]
    fn installing_a_successor_token_revokes_only_the_superseded_predecessor() {
        let reg = Arc::new(CountingRegistrar::default());
        let registrar: Arc<dyn crate::acp_mcp::SessionTokenRegistrar> = reg.clone();
        let mut state = empty_pool_state();

        // Predecessor registers, then a successor takes over the SAME key.
        super::install_facade_token(
            &mut state,
            "discord:acp_x",
            "T_pred".into(),
            Some(&registrar),
        );
        assert!(
            reg.revoked().is_empty(),
            "nothing to revoke on the first install"
        );
        super::install_facade_token(
            &mut state,
            "discord:acp_x",
            "T_succ".into(),
            Some(&registrar),
        );

        assert_eq!(
            reg.revoked(),
            vec!["T_pred"],
            "the predecessor token must be revoked"
        );
        assert_eq!(
            state.facade_tokens.get("discord:acp_x").map(String::as_str),
            Some("T_succ"),
            "the successor's token stands"
        );
    }

    /// F3: hung eviction revokes the exact facade token synchronously (the DropGuard cannot fire
    /// while the hung task holds an Arc). Exercises the production `revoke_facade_token_for_key`,
    /// which the hung-eviction loop calls after `apply_hung_eviction`.
    #[test]
    fn hung_eviction_revokes_the_exact_facade_token_and_forgets_it() {
        let reg = Arc::new(CountingRegistrar::default());
        let registrar: Arc<dyn crate::acp_mcp::SessionTokenRegistrar> = reg.clone();
        let mut state = empty_pool_state();
        state
            .facade_tokens
            .insert("discord:acp_x".into(), "T_hung".into());
        // A different session's token must be untouched.
        state
            .facade_tokens
            .insert("discord:acp_y".into(), "T_other".into());

        super::revoke_facade_token_for_key(&mut state, "discord:acp_x", Some(&registrar));

        assert_eq!(
            reg.revoked(),
            vec!["T_hung"],
            "only the evicted session's token is revoked"
        );
        assert!(
            !state.facade_tokens.contains_key("discord:acp_x"),
            "and it is forgotten"
        );
        assert_eq!(
            state.facade_tokens.get("discord:acp_y").map(String::as_str),
            Some("T_other"),
            "an unrelated session's token is untouched"
        );
    }

    /// A failed facade config write must not mint a token. The agent has no `openab` entry, so it
    /// can never present one; minting anyway would leave a live credential registered for a
    /// session that cannot use it until eviction.
    #[tokio::test]
    async fn no_token_is_minted_when_the_facade_config_write_fails() {
        let dir = tempfile::tempdir().unwrap();
        // Make `<workdir>/.openab` a FILE, so `create_dir_all` inside the writer fails.
        //
        // This used to block on `.cursor`, which openab no longer creates: since D-15 it authors
        // only `.openab/mcp-facade.json` and never touches a vendor directory. Left pointing at
        // `.cursor` the write would SUCCEED, the test would fail, and — worse if it had been
        // written the other way round — a test asserting "no mint on failure" would have been
        // passing against a call that never failed.
        std::fs::write(dir.path().join(".openab"), b"not a directory").unwrap();

        let counting = Arc::new(CountingRegistrar::default());
        let registrar: Arc<dyn crate::acp_mcp::SessionTokenRegistrar> = counting.clone();
        let token = super::setup_facade_session(
            dir.path().to_str().unwrap(),
            "http://127.0.0.1:8848/mcp",
            "acp_x",
            &registrar,
        )
        .await;

        assert!(token.is_none(), "a failed config write must yield no token");
        assert!(
            counting.minted.lock().unwrap().is_empty(),
            "the registrar must never be asked to mint when the config could not be written"
        );
    }

    /// #2872: a Stop pressed while the session is still opening has no agent to reach yet.
    #[tokio::test]
    async fn a_stop_before_the_session_exists_is_remembered() {
        let pool = std::sync::Arc::new(super::SessionPool::new(
            crate::config::AgentConfig::default(),
            1,
            60,
            HashMap::new(),
        ));
        let before = std::time::Instant::now();

        assert!(
            pool.cancel_session("acp:opening").await.is_err(),
            "there is no agent session to cancel yet"
        );

        assert!(pool.stopped_since("acp:opening", before).await);
        assert!(!pool.stopped_since("acp:other", before).await);
        let later = std::time::Instant::now() + std::time::Duration::from_millis(1);
        assert!(!pool.stopped_since("acp:opening", later).await);
    }

    /// An agent that is still starting has no session to cancel: Stop ends its process instead.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_stop_ends_an_agent_that_is_still_initializing() {
        let dir = tempfile::tempdir().unwrap();
        let asked = dir.path().join("asked");
        let pool = std::sync::Arc::new(super::SessionPool::new(
            crate::config::AgentConfig {
                command: "/bin/sh".into(),
                // Reads `initialize` and never answers it.
                args: vec!["-c".into(), "read line; echo $$ > asked; read line".into()],
                working_dir: dir.path().display().to_string(),
                ..Default::default()
            },
            1,
            60,
            HashMap::new(),
        ));
        let key = "acp:stopped-while-initializing";

        let (started, ()) = tokio::join!(
            tokio::time::timeout(
                std::time::Duration::from_secs(20),
                pool.get_or_create(key, None, &[], None),
            ),
            async {
                while std::fs::read_to_string(&asked).map_or(true, |pid| pid.trim().is_empty()) {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                assert!(pool.cancel_session(key).await.is_err());
            }
        );

        assert!(started.expect("Stop should end the start").is_err());
        let pid: i32 = std::fs::read_to_string(&asked).unwrap().trim().parse().unwrap();
        for _ in 0..100 {
            if unsafe { libc::kill(pid, 0) } != 0 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("the agent that was starting is still running");
    }

    /// A failed account lookup is not a lost session: the turn fails after one attempt, and the
    /// next one still resumes the saved session.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_account_lookup_keeps_the_saved_session() {
        let dir = tempfile::tempdir().unwrap();
        let script = r#"
reply() {
  read -r line || exit 0
  printf '%s\n' "$line" >> asked
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  printf '{"jsonrpc":"2.0","id":%s,%s}\n' "$id" "$1"
}
reply '"result":{"agentCapabilities":{"loadSession":true}}'
reply '"error":{"code":-32603,"message":"Internal error","data":{"details":"workspace routing discovery timed out"}}'
reply '"result":{"sessionId":"replacement"}'
read -r line
"#;
        let pool = super::SessionPool::new(
            crate::config::AgentConfig {
                command: "/bin/sh".into(),
                args: vec!["-c".into(), script.into()],
                working_dir: dir.path().display().to_string(),
                ..Default::default()
            },
            1,
            60,
            HashMap::new(),
        );
        let key = "acp:account-lookup";
        pool.state
            .write()
            .await
            .suspended
            .insert(key.into(), "saved".into());

        let error = pool
            .get_or_create(key, None, &[], None)
            .await
            .expect_err("the lookup failure should fail the turn");

        assert!(error.to_string().contains("discovery timed out"), "{error}");
        let asked = std::fs::read_to_string(dir.path().join("asked")).unwrap();
        assert!(!asked.contains("session/new"), "{asked}");
        assert_eq!(
            pool.state.read().await.suspended.get(key).map(String::as_str),
            Some("saved")
        );
    }

    /// The happy path still mints exactly once, for the right channel.
    #[tokio::test]
    async fn a_successful_facade_config_write_mints_one_token() {
        let dir = tempfile::tempdir().unwrap();
        let counting = Arc::new(CountingRegistrar::default());
        let registrar: Arc<dyn crate::acp_mcp::SessionTokenRegistrar> = counting.clone();
        let token = super::setup_facade_session(
            dir.path().to_str().unwrap(),
            "http://127.0.0.1:8848/mcp",
            "acp_x",
            &registrar,
        )
        .await;

        assert_eq!(token.as_deref(), Some("token-xyz"));
        assert_eq!(counting.minted.lock().unwrap().as_slice(), ["acp_x"]);
    }

    /// A prompt that carries a new setting gets an agent started with it, unless the agent's state
    /// reads active or a permission request is pending.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_changed_env_is_applied_once_the_agent_reports_idle() {
        let dir = tempfile::tempdir().unwrap();
        let script = r#"
echo start >> starts
while read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"initialize"'*) result='{"agentCapabilities":{"loadSession":true}}' ;;
    *) result='{"sessionId":"saved"}' ;;
  esac
  printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$result"
done
"#;
        let pool = super::SessionPool::new(
            crate::config::AgentConfig {
                command: "/bin/sh".into(),
                args: vec!["-c".into(), script.into()],
                working_dir: dir.path().display().to_string(),
                ..Default::default()
            },
            1,
            60,
            HashMap::new(),
        );
        let key = "acp:changed-setting";
        let meta = |value: &str| {
            serde_json::json!({"claudeCode": {"options": {"env": {"SETTING": value}}}})
        };
        let starts = || {
            std::fs::read_to_string(dir.path().join("starts"))
                .unwrap()
                .lines()
                .count()
        };
        pool.get_or_create(key, None, &[], Some(&meta("1")))
            .await
            .unwrap();
        let activity = pool.state.read().await.activity[key].clone();
        // The agent's last turn of its own streamed moments ago.
        activity.mark_agent_relay();

        activity.execution.set("active");
        pool.get_or_create(key, None, &[], Some(&meta("2")))
            .await
            .unwrap();
        assert_eq!(starts(), 1, "a live turn keeps its agent");

        activity.execution.set("idle");
        activity.begin_agent_permission_wait();
        pool.get_or_create(key, None, &[], Some(&meta("2")))
            .await
            .unwrap();
        assert_eq!(starts(), 1, "a pending decision keeps its agent");

        activity.end_agent_permission_wait();
        pool.get_or_create(key, None, &[], Some(&meta("2")))
            .await
            .unwrap();
        assert_eq!(starts(), 2);
    }

    /// A pool over a fake agent that logs each process it starts and each request it gets.
    #[cfg(unix)]
    fn logging_pool(dir: &std::path::Path) -> super::SessionPool {
        let script = r#"
echo start >> starts
while read -r line; do
  printf '%s\n' "$line" >> requests
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"initialize"'*) result='{"agentCapabilities":{"loadSession":true}}' ;;
    *) result='{"sessionId":"saved"}' ;;
  esac
  printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$result"
done
"#;
        let mut pool = super::SessionPool::new(
            crate::config::AgentConfig {
                command: "/bin/sh".into(),
                args: vec!["-c".into(), script.into()],
                working_dir: dir.display().to_string(),
                ..Default::default()
            },
            1,
            60,
            HashMap::new(),
        );
        // Not the mapping files under HOME, which outlive a test run.
        pool.state = std::sync::Arc::new(tokio::sync::RwLock::new(empty_pool_state()));
        pool.mapping_path = dir.join("thread_map.json");
        pool.meta_path = dir.join("session_meta.json");
        pool.credentials_root = dir.join("credentials");
        pool
    }

    #[cfg(unix)]
    fn setting(value: &str) -> serde_json::Value {
        serde_json::json!({"claudeCode": {"options": {"env": {"SETTING": value}}}})
    }

    #[cfg(unix)]
    fn lines_with(path: std::path::PathBuf, text: &str) -> usize {
        let log = std::fs::read_to_string(path).unwrap();
        log.lines().filter(|line| line.contains(text)).count()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_changed_env_waits_out_a_briefly_busy_connection() {
        let dir = tempfile::tempdir().unwrap();
        let pool = logging_pool(dir.path());
        let key = "acp:busy-connection";
        let starts = || lines_with(dir.path().join("starts"), "start");
        pool.get_or_create(key, None, &[], Some(&setting("1")))
            .await
            .unwrap();
        let handle = pool.state.read().await.active[key].clone();

        // A hold longer than the limit: the turn goes on with the running agent.
        let held = handle.clone().lock_owned().await;
        tokio::time::pause();
        pool.get_or_create(key, None, &[], Some(&setting("2")))
            .await
            .unwrap();
        tokio::time::resume();
        assert_eq!(starts(), 1);
        drop(held);

        let held = handle.clone().lock_owned().await;
        drop(handle);
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            drop(held);
        });
        pool.get_or_create(key, None, &[], Some(&setting("3")))
            .await
            .unwrap();
        assert_eq!(starts(), 2);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_changed_env_is_applied_to_an_interrupted_agent_and_keeps_its_session() {
        let dir = tempfile::tempdir().unwrap();
        let pool = logging_pool(dir.path());
        let key = "acp:interrupted-agent";
        pool.get_or_create(key, None, &[], Some(&setting("1")))
            .await
            .unwrap();
        let activity = pool.state.read().await.activity[key].clone();
        activity.mark_agent_relay();
        activity.execution.set("interrupted");

        pool.get_or_create(key, None, &[], Some(&setting("2")))
            .await
            .unwrap();

        assert_eq!(lines_with(dir.path().join("starts"), "start"), 2);
        let requests = |method: &str| lines_with(dir.path().join("requests"), method);
        assert_eq!(requests(r#""session/new""#), 1);
        assert_eq!(requests(r#""session/load""#), 1);
        let handle = pool.state.read().await.active[key].clone();
        let session = handle.lock().await.acp_session_id.clone();
        assert_eq!(session.as_deref(), Some("saved"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_session_removed_while_a_prompt_waits_is_loaded_again() {
        let dir = tempfile::tempdir().unwrap();
        let pool = logging_pool(dir.path());
        let key = "acp:removed-while-waiting";
        pool.get_or_create(key, None, &[], Some(&setting("1")))
            .await
            .unwrap();
        let held = pool.state.read().await.active[key].clone().lock_owned().await;

        let meta = setting("2");
        let (prompt, ()) = tokio::join!(
            pool.get_or_create(key, None, &[], Some(&meta)),
            async {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                drop(held);
                pool.suspend_session(key).await;
            }
        );

        prompt.unwrap();
        assert!(pool.state.read().await.active.contains_key(key));
        assert_eq!(lines_with(dir.path().join("requests"), r#""session/load""#), 1);
    }

    #[test]
    fn mcp_declaration_changes_ignore_headers_and_empty_declarations() {
        let server = |url: &str, token: &str| {
            serde_json::json!({
                "name": "nuphos-tools",
                "type": "http",
                "url": url,
                "headers": [{"name": "Authorization", "value": token}],
            })
        };
        let started = vec![server("https://x/mcp-tools?tools=a", "t1")];
        assert!(!mcp_declaration_changed(
            &started,
            &[server("https://x/mcp-tools?tools=a", "t2")]
        ));
        assert!(!mcp_declaration_changed(&started, &[]));
        assert!(mcp_declaration_changed(
            &started,
            &[server("https://x/mcp-tools?tools=b", "t1")]
        ));
        assert!(mcp_declaration_changed(&[], &started));
    }

    #[test]
    fn env_changes_respawn_only_when_a_setting_differs() {
        use super::super::connection::meta_stable_env;
        let claude = |window: &str, token: &str| {
            serde_json::json!({
                "claudeCode": {"options": {"env": {
                    "CLAUDE_CODE_AUTO_COMPACT_WINDOW": window,
                    "NUPHOS_TOKEN": token,
                }}},
                "dev.openab/credentials": {"NUPHOS_TOKEN": token},
            })
        };
        let started = meta_stable_env(Some(&claude("100000", "t1")));
        // A turn's fresh credentials alone never respawn.
        assert!(!env_changed(
            started.as_ref(),
            Some(&claude("100000", "t2"))
        ));
        assert!(!env_changed(started.as_ref(), None));
        // A changed setting does, as does an env the agent started without.
        assert!(env_changed(started.as_ref(), Some(&claude("200000", "t2"))));
        assert!(env_changed(None, Some(&claude("100000", "t1"))));
        // Codex and the ACP shim carry env in their own shapes.
        let codex = |actor: &str| serde_json::json!({"ai.nuphos/codex": {"env": {"NUPHOS_SESSION_ACTOR": actor}}});
        let shim = |actor: &str| serde_json::json!({"ai.nuphos/session": {"env": {"NUPHOS_SESSION_ACTOR": actor}}});
        let owner = meta_stable_env(Some(&codex("owner")));
        assert!(!env_changed(owner.as_ref(), Some(&codex("owner"))));
        assert!(env_changed(owner.as_ref(), Some(&codex("guest"))));
        assert!(!env_changed(owner.as_ref(), Some(&shim("owner"))));
    }

    #[test]
    fn remove_if_same_handle_removes_matching_entry() {
        let expected = Arc::new(Mutex::new(1_u8));
        let mut map = HashMap::from([("thread".to_string(), Arc::clone(&expected))]);

        let removed = remove_if_same_handle(&mut map, "thread", &expected);

        assert!(removed.is_some());
        assert!(map.is_empty());
    }

    #[test]
    fn remove_if_same_handle_keeps_replaced_entry() {
        let stale = Arc::new(Mutex::new(1_u8));
        let fresh = Arc::new(Mutex::new(2_u8));
        let mut map = HashMap::from([("thread".to_string(), Arc::clone(&fresh))]);

        let removed = remove_if_same_handle(&mut map, "thread", &stale);

        assert!(removed.is_none());
        let current = map.get("thread").expect("entry should remain");
        assert!(Arc::ptr_eq(current, &fresh));
    }

    #[test]
    fn get_or_insert_gate_reuses_gate_for_same_thread() {
        let mut map = HashMap::new();

        let first = get_or_insert_gate(&mut map, "thread");
        let second = get_or_insert_gate(&mut map, "thread");

        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(map.len(), 1);
    }

    #[test]
    fn classify_idle_marks_stale_by_time() {
        let now = Instant::now();
        let cutoff = now - std::time::Duration::from_secs(60);
        let last_active = now - std::time::Duration::from_secs(120);
        assert!(classify_idle(last_active, true, cutoff, false));
    }

    #[test]
    fn classify_idle_marks_stale_by_death() {
        let now = Instant::now();
        let cutoff = now - std::time::Duration::from_secs(60);
        assert!(classify_idle(now, false, cutoff, false));
    }

    #[test]
    fn classify_idle_keeps_fresh_alive_sessions() {
        let now = Instant::now();
        let cutoff = now - std::time::Duration::from_secs(60);
        assert!(!classify_idle(now, true, cutoff, false));
    }

    #[test]
    fn classify_idle_spares_a_stale_session_with_a_live_agent_turn() {
        let now = Instant::now();
        let cutoff = now - std::time::Duration::from_secs(60);
        let last_active = now - std::time::Duration::from_secs(120);
        assert!(!classify_idle(last_active, true, cutoff, true));
    }

    /// A dead agent is reclaimed even if its relay stamp is still fresh.
    #[test]
    fn classify_idle_reaps_a_dead_session_with_a_live_agent_turn() {
        let now = Instant::now();
        let cutoff = now - std::time::Duration::from_secs(60);
        assert!(classify_idle(now, false, cutoff, true));
    }

    #[test]
    fn better_candidate_prefers_empty_current() {
        assert!(better_candidate(None, Instant::now()));
    }

    #[test]
    fn better_candidate_prefers_older_last_active() {
        let older = Instant::now() - std::time::Duration::from_secs(120);
        let newer = Instant::now() - std::time::Duration::from_secs(30);
        assert!(better_candidate(Some(newer), older));
    }

    #[test]
    fn better_candidate_rejects_newer_last_active() {
        let older = Instant::now() - std::time::Duration::from_secs(120);
        let newer = Instant::now() - std::time::Duration::from_secs(30);
        assert!(!better_candidate(Some(older), newer));
    }

    #[test]
    fn classify_hung_detects_in_flight_session_past_threshold() {
        assert!(classify_hung(
            true,
            std::time::Duration::from_secs(200),
            std::time::Duration::from_secs(120),
            None,
        ));
    }

    #[test]
    fn classify_hung_ignores_in_flight_session_within_threshold() {
        assert!(!classify_hung(
            true,
            std::time::Duration::from_secs(30),
            std::time::Duration::from_secs(120),
            None,
        ));
    }

    #[test]
    fn classify_hung_never_marks_idle_sessions() {
        assert!(!classify_hung(
            false,
            std::time::Duration::from_secs(200),
            std::time::Duration::from_secs(120),
            None,
        ));
    }

    #[test]
    fn classify_hung_ignores_recent_prompt_permission_wait() {
        assert!(!classify_hung(
            true,
            std::time::Duration::from_secs(200),
            std::time::Duration::from_secs(120),
            Some(std::time::Duration::from_secs(30)),
        ));
    }

    #[test]
    fn classify_hung_bounds_prompt_permission_wait() {
        assert!(classify_hung(
            true,
            std::time::Duration::from_secs(200),
            std::time::Duration::from_secs(120),
            Some(std::time::Duration::from_secs(200)),
        ));
    }

    #[test]
    fn better_candidate_keeps_existing_on_equal_last_active() {
        let ts = Instant::now() - std::time::Duration::from_secs(60);
        assert!(!better_candidate(Some(ts), ts));
    }

    /// A session parked on `session/request_permission` holds no connection lock
    /// and stops touching `last_active`, so the pool-full scan used to pick it as
    /// the "oldest idle" victim and kill its agent mid-turn. `in_flight` is the
    /// only signal that survives that parking, so it is what the scan must use.
    #[test]
    fn candidate_in_flight_protects_parked_turn() {
        let activity = SessionActivity::new();
        activity.set_in_flight(true);
        assert!(candidate_in_flight(Some(&activity)));
    }

    #[test]
    fn candidate_in_flight_allows_idle_session() {
        let activity = SessionActivity::new();
        assert!(!candidate_in_flight(Some(&activity)));
    }

    /// No handle means the scan cannot inspect the entry; keep the old behaviour
    /// of treating it as evictable rather than pinning the pool shut.
    #[test]
    fn candidate_in_flight_treats_missing_handle_as_evictable() {
        assert!(!candidate_in_flight(None));
    }

    /// An agent-initiated turn (scheduled wakeup, post-turn write-back) streams
    /// through the idle subscriber: no mutex held, `in_flight` false, and
    /// `last_active` frozen at the end of the last client prompt. Only the relay
    /// stamp keeps such a session out of the victim set.
    #[test]
    fn candidate_relaying_protects_a_session_mid_agent_turn() {
        let activity = SessionActivity::new();
        activity.mark_agent_relay();
        assert!(!candidate_in_flight(Some(&activity)));
        assert!(candidate_relaying(
            Some(&activity),
            std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS),
        ));
    }

    #[test]
    fn candidate_relaying_allows_a_session_that_never_relayed() {
        let activity = SessionActivity::new();
        activity.touch();
        assert!(!candidate_relaying(
            Some(&activity),
            std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS),
        ));
    }

    #[test]
    fn candidate_relaying_treats_missing_handle_as_evictable() {
        assert!(!candidate_relaying(
            None,
            std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS),
        ));
    }

    /// The gap the relay freshness window alone leaves open: a turn parked on a
    /// permission request forwards nothing, so its relay stamp ages past the
    /// grace while the user is still deciding.
    #[test]
    fn candidate_awaiting_permission_protects_a_turn_parked_on_a_decision() {
        let activity = SessionActivity::new();
        let hung = std::time::Duration::from_secs(1_920);

        activity.mark_agent_relay();
        activity.begin_agent_permission_wait();
        assert!(candidate_awaiting_permission(Some(&activity), hung));
        // And the protection is not permanent: a wait older than the hung
        // threshold stops holding the slot.
        assert!(!candidate_awaiting_permission(
            Some(&activity),
            std::time::Duration::ZERO,
        ));
    }

    #[test]
    fn candidate_awaiting_permission_is_false_once_the_decision_lands() {
        let activity = SessionActivity::new();
        let hung = std::time::Duration::from_secs(1_920);

        activity.begin_agent_permission_wait();
        activity.end_agent_permission_wait();
        assert!(!candidate_awaiting_permission(Some(&activity), hung));
    }

    #[test]
    fn candidate_awaiting_permission_ignores_sessions_that_never_waited() {
        let activity = SessionActivity::new();
        let hung = std::time::Duration::from_secs(1_920);

        activity.mark_agent_relay();
        assert!(!candidate_awaiting_permission(Some(&activity), hung));
        assert!(!candidate_awaiting_permission(None, hung));
    }

    #[test]
    fn relay_is_streaming_releases_a_session_silent_past_the_grace() {
        let grace = std::time::Duration::from_secs(AGENT_RELAY_GRACE_SECS);
        assert!(relay_is_streaming(std::time::Duration::from_secs(3), grace));
        assert!(!relay_is_streaming(grace, grace));
        assert!(!relay_is_streaming(
            grace + std::time::Duration::from_secs(1),
            grace,
        ));
    }

    /// The force-evict warning must log NEITHER id raw — both the `acp_<uuid>` channel (inside the
    /// `<platform>:<channel_id>` pool key) and the `sess_<uuid>` session id resume the session. A
    /// capture subscriber exercises the real `warn!` macro, so a revert to raw fields fails here
    /// rather than silently shipping a credential to the logs (F6 / round 6).
    #[test]
    fn force_evict_warning_redacts_both_ids() {
        use std::io::Write;
        use std::sync::{Arc as StdArc, Mutex as StdMutex};

        #[derive(Clone)]
        struct Cap(StdArc<StdMutex<Vec<u8>>>);
        impl Write for Cap {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let uuid = "00000000-0000-0000-0000-000000000000";
        let buf = StdArc::new(StdMutex::new(Vec::new()));
        let cap = Cap(buf.clone());
        let sub = tracing_subscriber::fmt()
            .with_writer(move || cap.clone())
            .with_ansi(false)
            .finish();
        tracing::subscriber::with_default(sub, || {
            super::warn_force_evicting_hung(
                &format!("discord:acp_{uuid}"),
                Some(&format!("sess_{uuid}")),
                999,
                600,
                "hung",
            );
        });

        let out = String::from_utf8(buf.lock().unwrap().clone()).unwrap();
        assert!(
            out.contains("force-evicting hung session"),
            "the warning must fire: {out}"
        );
        assert!(!out.contains(uuid), "no raw uuid may reach the log: {out}");
        assert!(
            !out.contains("acp_") && !out.contains("sess_"),
            "no raw id prefix either: {out}"
        );
        assert!(
            out.contains('#'),
            "the redaction tag must be present: {out}"
        );
        assert!(
            out.contains("discord"),
            "the readable platform half must survive: {out}"
        );
    }

    #[test]
    fn purge_session_entries_drops_all_entries_for_evicted_key_only() {
        let admission = Arc::new(tokio::sync::Semaphore::new(1));
        let admission_permit = Arc::clone(&admission)
            .try_acquire_owned()
            .expect("test permit");
        let mut state = PoolState {
            active: HashMap::new(),
            admission_permits: HashMap::from([("hung".to_string(), admission_permit)]),
            cancel_handles: HashMap::new(),
            steering_handles: HashMap::new(),
            facade_tokens: HashMap::new(),
            activity: HashMap::from([
                ("hung".to_string(), Arc::new(SessionActivity::new())),
                ("other".to_string(), Arc::new(SessionActivity::new())),
            ]),
            pgids: HashMap::from([("hung".to_string(), 1234), ("other".to_string(), 5678)]),
            suspended: HashMap::from([
                ("hung".to_string(), "session-hung".to_string()),
                ("other".to_string(), "session-other".to_string()),
            ]),
            persisted: HashMap::from([
                ("hung".to_string(), "session-hung".to_string()),
                ("other".to_string(), "session-other".to_string()),
            ]),
            creating: HashMap::from([("hung".to_string(), Arc::new(Mutex::new(())))]),
            stopped_at: HashMap::new(),
            stop_began: HashMap::new(),
            session_workdirs: HashMap::from([("hung".to_string(), "/tmp/ws".to_string())]),
            session_mcp_servers: HashMap::from([(
                "hung".to_string(),
                vec![serde_json::json!({"type": "http", "name": "x", "url": "http://x"})],
            )]),
            session_meta: HashMap::from([(
                "hung".to_string(),
                serde_json::json!({"systemPrompt": "x"}),
            )]),
        };

        purge_session_entries(&mut state, "hung");

        assert_eq!(
            admission.available_permits(),
            1,
            "evicting logical session state must release its pool slot"
        );
        // Evicted key must not be resumable: no suspended/persisted entry left.
        assert!(!state.activity.contains_key("hung"));
        assert!(!state.cancel_handles.contains_key("hung"));
        assert!(!state.pgids.contains_key("hung"));
        assert!(!state.suspended.contains_key("hung"));
        assert!(!state.persisted.contains_key("hung"));
        assert!(!state.session_workdirs.contains_key("hung"));
        assert!(!state.session_mcp_servers.contains_key("hung"));
        assert!(!state.session_meta.contains_key("hung"));
        // The creating gate is concurrency control, not session state: it must
        // survive so an in-flight get_or_create holder stays serialized.
        assert!(state.creating.contains_key("hung"));
        assert_eq!(state.pgids.get("other"), Some(&5678));
        // Other keys survive untouched.
        assert_eq!(
            state.persisted.get("other"),
            Some(&"session-other".to_string())
        );
        assert_eq!(
            state.suspended.get("other"),
            Some(&"session-other".to_string())
        );
        assert!(state.activity.contains_key("other"));
    }

    #[test]
    fn persisted_mapping_can_include_active_and_suspended_sessions() {
        let persisted = HashMap::from([
            ("active-thread".to_string(), "session-active".to_string()),
            (
                "suspended-thread".to_string(),
                "session-suspended".to_string(),
            ),
        ]);

        let serialized =
            serde_json::to_string_pretty(&persisted).expect("serialize persisted mapping");
        let roundtrip: HashMap<String, String> =
            serde_json::from_str(&serialized).expect("deserialize persisted mapping");

        assert_eq!(
            roundtrip.get("active-thread"),
            Some(&"session-active".to_string())
        );
        assert_eq!(
            roundtrip.get("suspended-thread"),
            Some(&"session-suspended".to_string())
        );
    }

    #[test]
    fn meta_working_dir_takes_only_an_absolute_path() {
        let meta = |dir: serde_json::Value| serde_json::json!({ "dev.openab/workingDir": dir });
        assert_eq!(
            meta_working_dir(Some(&meta("/home/me/infra".into()))),
            Some("/home/me/infra")
        );
        assert_eq!(meta_working_dir(Some(&meta("infra".into()))), None);
        assert_eq!(meta_working_dir(Some(&meta(1.into()))), None);
        assert_eq!(meta_working_dir(Some(&serde_json::json!({}))), None);
        assert_eq!(meta_working_dir(None), None);
    }

    /// The agent does not hold the session: ACP's "resource not found", or a code and wording that
    /// name a missing session. Anything else says nothing about the session.
    #[test]
    fn session_lost_recognizes_each_agents_wording() {
        let agent_error = |code: i64, message: &str, detail: Option<&str>| JsonRpcError {
            code,
            message: message.into(),
            data: detail.map(|detail| serde_json::json!({ "details": detail })),
        };

        for gone in [
            // claude-agent-acp: ACP's "resource not found", whatever its message says.
            agent_error(-32002, "Resource not found: sess_1", None),
            // claude-agent-acp: a plain "Session not found", relayed as an internal error.
            agent_error(-32603, "Internal error", Some("Session not found")),
            // claude-agent-acp: its session's SDK stream has ended.
            agent_error(
                -32603,
                "Internal error: The Claude Agent session has ended. Please start a new session.",
                None,
            ),
            // codex-acp: invalid params that names the session.
            agent_error(-32602, "Invalid params: Unknown session: sess_1", None),
            agent_error(-32602, "INVALID PARAMS: UNKNOWN SESSION: sess_1", None),
            agent_error(-32602, "Session not found", None),
            agent_error(-32602, "No such session", None),
            // codex's app-server, which codex-acp relays as an internal error.
            agent_error(
                -32603,
                "Internal error",
                Some("no rollout found for thread id 3f2a"),
            ),
        ] {
            assert!(super::session_lost(&gone), "{gone} must mean the session is gone");
        }

        for other in [
            agent_error(-32603, "Internal error", Some("session store is locked")),
            agent_error(-32603, "Internal error", None),
            agent_error(-32602, "Invalid params: cwd must be an absolute path", None),
        ] {
            assert!(!super::session_lost(&other), "{other} names no missing session");
        }
    }
}
