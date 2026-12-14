//! The Nuphos computer runtime inside the iOS app process.
//!
//! Swift calls four C functions. `nr_init` once with the app's data directory, `nr_command`
//! with a JSON command, `nr_next_event` to drain JSON events, and `nr_free` for returned strings.
//! Nothing here starts a process: Codex, its code-mode host, the ACP agent and the tunnel are
//! threads and tasks of this process, talking over loopback sockets.

mod acp;
mod codex;
mod login;
#[cfg(target_os = "ios")]
mod commands;
// Used only by `shell`; built everywhere so the host tests cover it.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod exit_status;
mod git_credential;
#[cfg(target_os = "ios")]
mod shell;
mod nuphos;
mod tunnel;
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod unzip;

use std::collections::VecDeque;
use std::ffi::CStr;
use std::ffi::CString;
use std::os::raw::c_char;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;

use anyhow::Result;
use anyhow::anyhow;
use serde_json::Value;
use serde_json::json;

/// Reported to Nuphos as this runtime's version; release builds set `NUPHOS_IOS_RUNTIME_BUILD`.
pub(crate) const BUILD: &str = match option_env!("NUPHOS_IOS_RUNTIME_BUILD") {
    Some(build) => build,
    None => concat!("nuphos-ios-runtime-", env!("CARGO_PKG_VERSION")),
};

static EVENTS: OnceLock<(Mutex<VecDeque<String>>, Condvar)> = OnceLock::new();
static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static ROOT: OnceLock<PathBuf> = OnceLock::new();
static STATE: OnceLock<tokio::sync::Mutex<State>> = OnceLock::new();
/// Lifecycle commands, run one after another in the order Swift sent them.
static ORDERED: OnceLock<tokio::sync::mpsc::UnboundedSender<Value>> = OnceLock::new();
/// Set while a `start` runs on the ordered queue.
static STARTING: AtomicBool = AtomicBool::new(false);
/// A `suspend` came while `start` was running: the tunnel that `start` brings up begins parked.
static SUSPEND_DURING_START: AtomicBool = AtomicBool::new(false);
/// How long a ChatGPT device-code sign-in waits for its completion (the code expires sooner).
const LOGIN_WAIT: Duration = Duration::from_secs(20 * 60);
/// Codex's visible models from `model/list`, read after sign-in; empty while unknown.
static MODELS: Mutex<Vec<Value>> = Mutex::new(Vec::new());

#[derive(Default)]
struct State {
    codex: Option<Arc<codex::AppClient>>,
    agent: Option<Arc<acp::Agent>>,
    tunnel: Option<Arc<tunnel::Tunnel>>,
    device_id: Option<String>,
    runtime_id: Option<String>,
}

fn events() -> &'static (Mutex<VecDeque<String>>, Condvar) {
    EVENTS.get_or_init(|| (Mutex::new(VecDeque::new()), Condvar::new()))
}

/// Queues an event for Swift. Events marked `"secret": true` carry a credential and must
/// only be stored in the Keychain, never logged.
pub(crate) fn emit(value: Value) {
    let (queue, ready) = events();
    queue.lock().unwrap().push_back(value.to_string());
    ready.notify_one();
}

fn root() -> PathBuf {
    ROOT.get().cloned().unwrap_or_else(|| PathBuf::from("."))
}

fn workspace() -> PathBuf {
    root().join("workspace")
}

/// The runtime's tokio runtime, once `nr_init` ran.
pub(crate) fn runtime() -> Option<&'static tokio::runtime::Runtime> {
    RUNTIME.get()
}

fn state() -> &'static tokio::sync::Mutex<State> {
    STATE.get_or_init(|| tokio::sync::Mutex::new(State::default()))
}

fn device_id() -> Result<String> {
    let path = root().join("device-id");
    if let Ok(id) = std::fs::read_to_string(&path) {
        if !id.trim().is_empty() {
            return Ok(id.trim().to_string());
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    std::fs::write(&path, &id)?;
    Ok(id)
}

unsafe fn read_c(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned()
}

fn to_c(s: String) -> *mut c_char {
    CString::new(s).map(CString::into_raw).unwrap_or(std::ptr::null_mut())
}

/// # Safety
/// `root` must be a valid NUL-terminated path.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_init(root: *const c_char) -> i32 {
    // Once per process: a second call would change CODEX_HOME under running threads.
    if RUNTIME.get().is_some() {
        return 0;
    }
    let root = PathBuf::from(unsafe { read_c(root) });
    let _ = std::fs::create_dir_all(root.join("codex"));
    let _ = std::fs::create_dir_all(root.join("workspace"));
    // Set before any thread starts: Codex reads these once.
    unsafe {
        std::env::set_var("CODEX_HOME", root.join("codex"));
        std::env::set_var("NO_COLOR", "1");
    }
    #[cfg(target_os = "ios")]
    {
        // No CA bundle: curl verifies with the iOS trust store (Apple SecTrust), lg2 with Secure
        // Transport. Setting SSL_CERT_FILE would make curl trust only that file instead.
        // Must happen before Codex builds its first local environment.
        shell::install(&root);
    }
    git_credential::link();
    let _ = ROOT.set(root);
    let built = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("nuphos-runtime")
        .enable_all()
        .build();
    match built {
        Ok(rt) => {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
            rt.spawn(async move {
                while let Some(cmd) = rx.recv().await {
                    run(cmd).await;
                }
            });
            let _ = ORDERED.set(tx);
            let _ = RUNTIME.set(rt);
            emit(json!({"ready": {"pid": std::process::id(), "workspace": workspace()}}));
            0
        }
        Err(_) => -1,
    }
}

/// Runs a JSON command in the background; its outcome arrives as events.
///
/// # Safety
/// `command` must be a valid NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_command(command: *const c_char) -> i32 {
    let text = unsafe { read_c(command) };
    let Some(rt) = RUNTIME.get() else { return -1 };
    let Ok(cmd) = serde_json::from_str::<Value>(&text) else { return -2 };
    // Turning on and off, going to the background and back depend on order: a `stop` sent after
    // a `start` must not run before it. They share one queue. Other commands (a sign-in waits
    // for minutes) run on their own.
    let name = cmd["cmd"].as_str().unwrap_or_default();
    let starting = STARTING.load(Ordering::SeqCst);
    if name == "suspend" && starting {
        SUSPEND_DURING_START.store(true, Ordering::SeqCst);
    }
    if queued(name, starting) {
        if let Some(queue) = ORDERED.get() {
            return if queue.send(cmd).is_ok() { 0 } else { -1 };
        }
    }
    rt.spawn(run(cmd));
    0
}

fn ordered(name: &str) -> bool {
    matches!(name, "start" | "stop" | "cleanup" | "foreground" | "background" | "suspend")
}

/// Whether a command waits its turn on the ordered queue. A `suspend` that arrives while `start`
/// is still running (a slow network, Codex starting) runs at once instead: iOS freezes the app
/// soon after, so it cannot wait for `start`. That `start` then brings its tunnel up parked, and
/// the next `foreground` reconnects it.
fn queued(name: &str, starting: bool) -> bool {
    ordered(name) && !(name == "suspend" && starting)
}

/// Clears `STARTING` however `start` ends.
struct Starting;

impl Starting {
    fn begin() -> Self {
        SUSPEND_DURING_START.store(false, Ordering::SeqCst);
        STARTING.store(true, Ordering::SeqCst);
        Starting
    }
}

impl Drop for Starting {
    fn drop(&mut self) {
        STARTING.store(false, Ordering::SeqCst);
    }
}

async fn run(cmd: Value) {
    let name = cmd["cmd"].as_str().unwrap_or_default().to_string();
    if let Err(err) = dispatch(&name, &cmd).await {
        let auth = err.downcast_ref::<nuphos::SignInRejected>().is_some();
        emit(json!({"error": {"cmd": name, "message": format!("{err:#}"), "auth": auth}}));
    }
}

/// Waits up to `timeout_ms` for the next event; returns NULL when none arrived.
#[unsafe(no_mangle)]
pub extern "C" fn nr_next_event(timeout_ms: u32) -> *mut c_char {
    let (queue, ready) = events();
    let guard = queue.lock().unwrap();
    let (mut guard, _) = ready
        .wait_timeout_while(guard, Duration::from_millis(timeout_ms as u64), |q| q.is_empty())
        .unwrap();
    match guard.pop_front() {
        Some(event) => to_c(event),
        None => std::ptr::null_mut(),
    }
}

/// # Safety
/// `ptr` must come from this library and be freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(unsafe { CString::from_raw(ptr) });
    }
}

fn s<'a>(cmd: &'a Value, key: &str) -> Result<&'a str> {
    cmd[key].as_str().ok_or_else(|| anyhow!("missing {key}"))
}

/// The live app-server client. A cached client whose socket died (iOS reclaims loopback sockets
/// while the app is suspended) is replaced: first a new connection to the same app-server, then a
/// fresh app-server when that fails. Threads in the agent are resumed on their next prompt.
pub(crate) async fn ensure_codex() -> Result<Arc<codex::AppClient>> {
    let (client, replaced) = {
        let mut st = state().lock().await;
        match &st.codex {
            Some(c) if !c.is_closed() => return Ok(c.clone()),
            Some(old) => {
                let old = old.clone();
                emit(json!({"codex": {"connectionLost": true}}));
                let (client, mode) = match old.reconnect().await {
                    Ok(client) => (client, "reconnected"),
                    Err(err) => {
                        emit(json!({"notice": format!("app-server reconnect failed, restarting: {err:#}")}));
                        (codex::start(&workspace()).await?, "restarted")
                    }
                };
                st.codex = Some(client.clone());
                if let Some(agent) = &st.agent {
                    agent.codex_replaced();
                }
                emit(json!({"codex": {"restarted": true, "mode": mode}}));
                (client, true)
            }
            None => {
                let client = codex::start(&workspace()).await?;
                st.codex = Some(client.clone());
                emit(json!({"codex": {"started": true}}));
                (client, false)
            }
        }
    };
    if replaced {
        // The old client's failed account/read reported "signed out"; read it again now.
        refresh_login(&client).await;
    }
    Ok(client)
}

/// Runs `f` on the live client and, when it fails because the socket died, once more on a
/// reconnected one.
pub(crate) async fn with_codex<T, F, Fut>(f: F) -> Result<T>
where
    F: Fn(Arc<codex::AppClient>) -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let client = ensure_codex().await?;
    match f(client.clone()).await {
        Err(err) if codex::is_gone(&err) => {
            client.mark_closed();
            emit(json!({"codex": {"retry": err.to_string()}}));
            f(ensure_codex().await?).await
        }
        other => other,
    }
}

async fn account_logged_in(codex: &codex::AppClient) -> Result<bool> {
    let v = tokio::time::timeout(Duration::from_secs(8), codex.request("account/read", json!({"refreshToken": false})))
        .await
        .map_err(|_| anyhow!("app-server timeout (account/read)"))??;
    Ok(v["account"].is_object())
}

pub(crate) async fn chatgpt_logged_in(codex: &codex::AppClient) -> bool {
    account_logged_in(codex).await.unwrap_or(false)
}

/// Re-reads the ChatGPT sign-in and passes it to Swift and the tunnel status. A failed read
/// leaves the last known state alone instead of reporting "signed out".
async fn refresh_login(codex: &codex::AppClient) {
    match account_logged_in(codex).await {
        Ok(logged_in) => publish_login(codex, logged_in).await,
        Err(err) => emit(json!({"notice": format!("account/read failed: {err:#}")})),
    }
}

/// Tells Swift and the tunnel the sign-in state; a signed-in Codex also reads its models so
/// Nuphos can list and switch them. The tunnel resends its status without redialing.
pub(crate) async fn publish_login(codex: &codex::AppClient, logged_in: bool) {
    emit(json!({"chatgpt": {"loggedIn": logged_in}}));
    if logged_in {
        refresh_models(codex).await;
    } else {
        MODELS.lock().unwrap().clear();
    }
    if let Some(t) = &state().lock().await.tunnel {
        t.logged_in.store(logged_in, Ordering::SeqCst);
        t.resend.notify_one();
    }
}

/// Reads every visible model through `model/list`. A failed read keeps the last list.
async fn refresh_models(codex: &codex::AppClient) {
    let mut all = Vec::new();
    let mut cursor = Value::Null;
    for _ in 0..5 {
        let read = tokio::time::timeout(
            Duration::from_secs(8),
            codex.request("model/list", json!({"cursor": cursor, "limit": 100})),
        )
        .await
        .map_err(|_| anyhow!("app-server timeout (model/list)"))
        .and_then(|r| r);
        let page = match read {
            Ok(page) => page,
            Err(err) => {
                emit(json!({"notice": format!("model/list failed: {err:#}")}));
                return;
            }
        };
        for m in page["data"].as_array().into_iter().flatten() {
            if m["hidden"].as_bool() == Some(true) {
                continue;
            }
            let Some(id) = m["model"].as_str().or(m["id"].as_str()).filter(|id| !id.is_empty()) else { continue };
            let name = m["displayName"].as_str().filter(|n| !n.is_empty()).unwrap_or(id);
            let efforts: Vec<Value> = m["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|e| {
                    // The backend drops the whole catalog when a choice exceeds its limits.
                    let value = e["reasoningEffort"].as_str().filter(|v| !v.is_empty() && v.len() <= 100)?;
                    let mut d = json!({"value": value, "name": clip(&capitalize(value), 200)});
                    if let Some(text) = e["description"].as_str().filter(|t| !t.is_empty()) {
                        d["description"] = json!(clip(text, 200));
                    }
                    Some(d)
                })
                .take(100)
                .collect();
            all.push(json!({
                "id": clip(id, 500), "name": clip(name, 200),
                "description": m["description"].as_str().map(|d| clip(d, 1000)),
                "isDefault": m["isDefault"].as_bool().unwrap_or(false),
                "efforts": efforts, "defaultEffort": m["defaultReasoningEffort"],
            }));
        }
        cursor = page["nextCursor"].clone();
        if cursor.is_null() || all.len() >= 200 {
            break;
        }
    }
    all.truncate(200);
    emit(json!({"codex": {"models": all.iter().map(|m| m["id"].clone()).collect::<Vec<_>>()}}));
    *MODELS.lock().unwrap() = all;
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Reads the models when none are known yet, e.g. before Nuphos lists a session's options.
pub(crate) async fn ensure_models() {
    if models().is_empty() {
        if let Ok(c) = ensure_codex().await {
            refresh_models(&c).await;
            if let Some(t) = &state().lock().await.tunnel {
                t.resend.notify_one();
            }
        }
    }
}

/// Reads the models again when a session opens, as codex-acp does, so a list that changed
/// since the last read does not linger.
pub(crate) async fn reload_models() {
    if let Ok(c) = ensure_codex().await {
        refresh_models(&c).await;
        if let Some(t) = &state().lock().await.tunnel {
            t.resend.notify_one();
        }
    }
}

/// The models read from Codex, each `{id, name, description, isDefault, efforts, defaultEffort}`.
pub(crate) fn models() -> Vec<Value> {
    MODELS.lock().unwrap().clone()
}

/// The model Codex uses when a session names none.
pub(crate) fn default_model() -> Option<String> {
    let models = models();
    models
        .iter()
        .find(|m| m["isDefault"] == true)
        .or(models.first())
        .and_then(|m| m["id"].as_str().map(str::to_string))
}

/// The catalog the tunnel status carries (`agents.codex.models`), or none while unknown.
pub(crate) fn model_catalog() -> Option<Value> {
    let models = models();
    if models.is_empty() {
        return None;
    }
    let mut controls = serde_json::Map::new();
    for m in &models {
        let mut c = json!({"effort": m["efforts"], "fast": []});
        if let Some(effort) = m["defaultEffort"].as_str().filter(|e| e.len() <= 100) {
            c["defaultEffort"] = json!(effort);
        }
        controls.insert(m["id"].as_str().unwrap_or_default().to_string(), c);
    }
    let list: Vec<Value> = models
        .iter()
        .map(|m| {
            let mut v = json!({"id": m["id"], "name": m["name"]});
            if m["description"].is_string() {
                v["description"] = m["description"].clone();
            }
            v
        })
        .collect();
    Some(json!({"models": list, "defaultModel": default_model().unwrap_or_default(), "controls": controls}))
}

/// Foreground check: proves the app-server answers (a silently dead socket times out and is
/// replaced) and reports the result to Swift.
async fn codex_health() -> Value {
    if state().lock().await.codex.is_none() {
        return json!({"codex": "notStarted"});
    }
    let result = with_codex(|c| async move {
        match account_logged_in(&c).await {
            Err(err) if codex::is_gone(&err) => {
                c.mark_closed();
                Err(err)
            }
            other => other,
        }
    })
    .await;
    match result {
        Ok(logged_in) => {
            if let Ok(c) = ensure_codex().await {
                if logged_in && models().is_empty() {
                    publish_login(&c, logged_in).await;
                } else {
                    emit(json!({"chatgpt": {"loggedIn": logged_in}}));
                    if let Some(t) = &state().lock().await.tunnel {
                        if t.logged_in.swap(logged_in, Ordering::SeqCst) != logged_in {
                            t.resend.notify_one();
                        }
                    }
                }
            }
            json!({"codex": "ok", "loggedIn": logged_in, "models": models().len()})
        }
        Err(err) => json!({"codex": "error", "error": format!("{err:#}")}),
    }
}

async fn dispatch(name: &str, cmd: &Value) -> Result<()> {
    match name {
        // Registers this phone as a Nuphos computer and brings the tunnel up.
        "start" => {
            let api = s(cmd, "api")?.to_string();
            let token = s(cmd, "token")?.to_string();
            let label = cmd["label"].as_str().unwrap_or("iPhone").to_string();
            let model = cmd["model"].as_str().unwrap_or("iPhone").to_string();
            let _starting = Starting::begin();
            if let Some(t) = &state().lock().await.tunnel {
                if t.running.load(Ordering::SeqCst) {
                    emit(json!({"started": {"already": true, "tunnelConnected": t.connected.load(Ordering::SeqCst)}}));
                    return Ok(());
                }
            }
            let device = device_id()?;
            // Written once this device registers. A `resume` (the app turning it back on by itself,
            // not its owner's tap) of a device registered before first checks it was not removed
            // while the app was closed, rather than registering it again.
            let registered = root().join("registered");
            let known = cmd["resume"].as_bool() == Some(true) && registered.exists();
            let Some(me) = nuphos::sign_in_device(&api, &token, &device, &label, &model, known, nuphos::SIGN_IN_LIMIT).await? else {
                let _ = std::fs::remove_file(&registered);
                emit(json!({"tunnel": {"state": "revoked", "reason": "removed"}}));
                return Ok(());
            };
            let _ = std::fs::write(&registered, &device);
            let user_id = me["user"]["id"].as_str().or(me["id"].as_str()).unwrap_or_default().to_string();
            let runtime_id = format!("local_{user_id}_{device}_codex");
            emit(json!({"registered": {"deviceId": device, "runtimeId": runtime_id, "label": label}}));
            let codex = ensure_codex().await?;
            let logged_in = chatgpt_logged_in(&codex).await;
            publish_login(&codex, logged_in).await;
            let agent = acp::Agent::new(root(), workspace());
            let tun = tunnel::Tunnel::new();
            tun.logged_in.store(logged_in, Ordering::SeqCst);
            {
                let mut st = state().lock().await;
                // Checked under the lock a concurrent `suspend` reads the tunnel with: either it
                // finds this tunnel and parks it, or this sees its flag.
                if SUSPEND_DURING_START.swap(false, Ordering::SeqCst) {
                    tun.sleeping.store(true, Ordering::SeqCst);
                    tun.parked.store(true, Ordering::SeqCst);
                }
                st.agent = Some(agent.clone());
                st.tunnel = Some(tun.clone());
                st.device_id = Some(device.clone());
                st.runtime_id = Some(runtime_id);
            }
            tokio::spawn(tunnel::run(tun, api, token, device, agent));
        }
        "codexStart" => {
            let codex = ensure_codex().await?;
            let logged_in = chatgpt_logged_in(&codex).await;
            publish_login(&codex, logged_in).await;
        }
        // ChatGPT device-code sign-in inside Codex; its credential stays in the iOS Keychain.
        "chatgptLogin" => {
            let codex = ensure_codex().await?;
            let mut events = codex.events.subscribe();
            let r = codex.request("account/login/start", json!({"type": "chatgptDeviceCode"})).await?;
            emit(json!({"chatgptCode": {"userCode": r["userCode"], "uri": r["verificationUrl"]}}));
            let completed = tokio::time::timeout(LOGIN_WAIT, async {
                loop {
                    match events.recv().await {
                        Ok(ev) if ev["method"] == "account/login/completed" => return Some(ev),
                        Ok(ev) if ev["method"] != crate::codex::CLOSED => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Ok(_) | Err(_) => return None,
                    }
                }
            })
            .await;
            match completed {
                Ok(Some(ev)) => {
                    emit(json!({"chatgptLogin": {"success": ev["params"]["success"], "error": ev["params"]["error"]}}))
                }
                Ok(None) => emit(json!({"chatgptLogin": {"success": false, "error": "app-server closed"}})),
                Err(_) => emit(json!({"chatgptLogin": {"success": false, "error": "sign-in timed out"}})),
            }
            let logged_in = chatgpt_logged_in(&codex).await;
            publish_login(&codex, logged_in).await;
        }
        "account" => {
            let v = with_codex(|c| async move { c.request("account/read", json!({"refreshToken": false})).await }).await?;
            emit(json!({"account": {"type": v["account"]["type"], "planType": v["account"]["planType"], "requiresOpenaiAuth": v["requiresOpenaiAuth"]}}));
        }
        // App lifecycle: redial at once on return to the foreground when the tunnel went quiet.
        "foreground" => {
            let health = codex_health().await;
            let tunnel = state().lock().await.tunnel.clone();
            let connected = tunnel.as_ref().map(|t| t.connected.load(Ordering::SeqCst));
            emit(json!({"lifecycle": {"foreground": true, "tunnelConnected": connected}, "health": health}));
            if let Some(t) = tunnel {
                let slept = t.sleeping.swap(false, Ordering::SeqCst);
                let parked = t.parked.swap(false, Ordering::SeqCst);
                // A live connection is left alone: Notify keeps a permit, so an unneeded kick
                // would close it the next time the tunnel waits.
                if parked || slept || !t.connected.load(Ordering::SeqCst) {
                    t.kick.notify_one();
                }
            }
        }
        "health" => {
            let health = codex_health().await;
            emit(json!({"health": health}));
        }
        "background" => emit(json!({"lifecycle": {"background": true}})),
        // The app's background time is nearly up: end running turns before iOS freezes them.
        "suspend" => {
            let agent = state().lock().await.agent.clone();
            let interrupted = match &agent {
                Some(agent) => agent.suspend().await,
                None => 0,
            };
            // Let the interrupted turns end, with their notice, before the tunnel closes.
            if let Some(agent) = &agent {
                let until = tokio::time::Instant::now() + std::time::Duration::from_secs(4);
                while agent.active_turns() > 0 && tokio::time::Instant::now() < until {
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
            }
            emit(json!({"lifecycle": {"suspend": true, "interruptedTurns": interrupted}}));
            // Tell Nuphos this computer is going to sleep, not just dropping off.
            // Old backends ignore the unknown `lifecycle` key of the status.
            let tunnel = state().lock().await.tunnel.clone();
            if let Some(t) = tunnel {
                t.sleeping.store(true, Ordering::SeqCst);
                if t.connected.load(Ordering::SeqCst) {
                    t.resend.notify_one();
                    // Give the frame a moment to leave before iOS freezes the app.
                    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                }
                // Then go offline on purpose, like a laptop that closes.
                t.parked.store(true, Ordering::SeqCst);
                if t.connected.load(Ordering::SeqCst) {
                    t.park.notify_one();
                    let until = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
                    while t.connected.load(Ordering::SeqCst) && tokio::time::Instant::now() < until {
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                }
                emit(json!({"lifecycle": {"parked": !t.connected.load(Ordering::SeqCst)}}));
            }
        }
        // Takes this computer offline but keeps it registered (the app's Stop). Codex keeps its
        // threads and sign-in; a later start reconnects the same device.
        "stop" => {
            let mut st = state().lock().await;
            if let Some(t) = st.tunnel.take() {
                t.running.store(false, Ordering::SeqCst);
                t.kick.notify_one();
            }
            st.agent = None;
            git_credential::clear();
            emit(json!({"stopped": {"deviceId": st.device_id}}));
        }
        "chatgptLogout" => {
            let codex = ensure_codex().await?;
            codex.request("account/logout", json!({})).await?;
            let logged_in = chatgpt_logged_in(&codex).await;
            publish_login(&codex, logged_in).await;
        }
        "status" => {
            let st = state().lock().await;
            emit(json!({"status": {
                "deviceId": st.device_id, "runtimeId": st.runtime_id,
                "tunnelConnected": st.tunnel.as_ref().map(|t| t.connected.load(Ordering::SeqCst)),
                "tunnelConnects": st.tunnel.as_ref().map(|t| t.connects.load(Ordering::SeqCst)),
                "workspaceFiles": std::fs::read_dir(workspace()).map(|d| d.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect::<Vec<_>>()).unwrap_or_default(),
            }}));
        }
        // Removes this computer from Nuphos and revokes the phone's sign-in.
        "cleanup" => {
            let api = s(cmd, "api")?;
            let token = s(cmd, "token")?;
            if let Some(t) = &state().lock().await.tunnel {
                t.running.store(false, Ordering::SeqCst);
                t.kick.notify_one();
            }
            git_credential::clear();
            let device = device_id()?;
            let removed = nuphos::delete_device(api, token, &device).await?;
            let revoked = match cmd["cliTokenId"].as_str() {
                Some(id) => Some(nuphos::revoke(api, token, id).await?),
                None => None,
            };
            emit(json!({"cleanup": {"deviceId": device, "deleteStatus": removed, "revokeStatus": revoked}}));
        }
        other => return Err(anyhow!("unknown command {other}")),
    }
    Ok(())
}

#[cfg(test)]
mod command_tests {
    use super::*;

    #[test]
    fn a_suspend_during_a_start_does_not_wait_for_it() {
        assert!(queued("suspend", false));
        assert!(!queued("suspend", true));
        for name in ["start", "stop", "cleanup", "foreground", "background"] {
            assert!(queued(name, true), "{name}");
            assert!(queued(name, false), "{name}");
        }
        assert!(!queued("chatgptLogin", false));
    }

    #[test]
    fn a_start_forgets_an_old_suspend_and_always_clears_starting() {
        SUSPEND_DURING_START.store(true, Ordering::SeqCst);
        {
            let _starting = Starting::begin();
            assert!(STARTING.load(Ordering::SeqCst));
            assert!(!SUSPEND_DURING_START.load(Ordering::SeqCst));
        }
        assert!(!STARTING.load(Ordering::SeqCst));
    }
}
