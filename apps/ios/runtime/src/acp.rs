//! The ACP agent the Nuphos backend talks to over a tunnel stream. It stands in for the OpenAB
//! gateway plus the codex-acp adapter, translating ACP sessions and prompts into app-server
//! threads and turns of the Codex running in this process.

use std::collections::HashMap;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;

use anyhow::Result;
use anyhow::anyhow;
use serde_json::Value;
use serde_json::json;
use tokio::sync::mpsc;

use crate::codex::AppClient;
use crate::emit;

/// A JSON-RPC error with the code the backend acts on (-32004 dormant, -32005 busy,
/// -32601 unsupported); any other failure is -32603.
#[derive(Debug)]
struct RpcError {
    code: i64,
    message: String,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RpcError {}

fn rpc_error(code: i64, message: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(RpcError { code, message: message.into() })
}

#[derive(Default, Clone)]
struct SessionCfg {
    mcp_servers: Value,
    model: Option<String>,
    effort: Option<String>,
    developer_instructions: Option<String>,
}

#[derive(Default)]
struct Session {
    thread_id: Option<String>,
    /// Thread restored from disk after a restart; resumed on the next prompt.
    resume: bool,
    turn_id: Option<String>,
    active: bool,
    revision: i64,
    provider_error: bool,
    /// The app is about to be suspended in the background: the interrupted turn ends normally.
    suspending: bool,
    /// A turn was interrupted by suspension: this note goes to Codex ahead of the next prompt.
    interrupted: Option<String>,
    cfg: SessionCfg,
}

pub struct Agent {
    workspace: PathBuf,
    store: PathBuf,
    epoch: String,
    sessions: Mutex<HashMap<String, Session>>,
}

type Out = mpsc::UnboundedSender<String>;

const SUSPEND_NOTICE: &str = "\n\nNuphos on this iPhone went to the background and iOS is about to pause it, so this turn stops here. Open Nuphos on the iPhone and send a message to continue.\n";

/// At most this many items, each cut to this many characters, go into an interruption note.
const NOTE_MAX_ITEMS: usize = 20;
const NOTE_MAX_ITEM_CHARS: usize = 160;

/// What a turn started: commands, tool calls and file changes, in order, by item id. Only their
/// names and command lines are kept, never their output.
#[derive(Default)]
struct TurnLog {
    items: Vec<(String, String, bool)>,
}

impl TurnLog {
    fn started(&mut self, item: &Value) {
        let (Some(id), Some(what)) = (item["id"].as_str(), describe_item(item)) else { return };
        if !self.items.iter().any(|(i, _, _)| i == id) {
            self.items.push((id.to_string(), what, false));
        }
    }

    fn completed(&mut self, item: &Value) {
        let Some(id) = item["id"].as_str() else { return };
        match self.items.iter_mut().find(|(i, _, _)| i == id) {
            Some(entry) => entry.2 = true,
            None => {
                if let Some(what) = describe_item(item) {
                    self.items.push((id.to_string(), what, true));
                }
            }
        }
    }

    /// The note for the next turn after this one was interrupted by suspension.
    fn interruption_note(&self) -> String {
        let mut note = String::from(
            "[Nuphos iOS runtime] Your previous turn in this conversation was interrupted because iOS suspended the app, so it may have partly run. ",
        );
        if self.items.is_empty() {
            note.push_str("No command or tool call had started.\n");
        } else {
            note.push_str("These had already started; do not run them again unless the person asks for it or you have checked that they did not take effect:\n");
            for (_, what, done) in self.items.iter().take(NOTE_MAX_ITEMS) {
                let state = if *done { "finished" } else { "started, may not have finished" };
                note.push_str(&format!("- {what} ({state})\n"));
            }
            if self.items.len() > NOTE_MAX_ITEMS {
                note.push_str(&format!("- and {} more\n", self.items.len() - NOTE_MAX_ITEMS));
            }
        }
        note.push_str("In your reply, briefly mention that the previous turn was interrupted when the app went to the background.");
        note
    }
}

/// One line for a command, tool call or file change; None for messages and reasoning.
fn describe_item(item: &Value) -> Option<String> {
    let text = match item["type"].as_str()? {
        "agentMessage" | "userMessage" | "reasoning" | "plan" | "hookPrompt" => return None,
        "commandExecution" => format!("command `{}`", redact(item["command"].as_str().unwrap_or_default())),
        "mcpToolCall" => format!("tool {}.{}", item["server"].as_str().unwrap_or("?"), item["tool"].as_str().unwrap_or("?")),
        "dynamicToolCall" => format!("tool {}", item["tool"].as_str().unwrap_or("?")),
        "fileChange" => {
            let paths: Vec<&str> = item["changes"].as_array().into_iter().flatten().filter_map(|c| c["path"].as_str()).collect();
            format!("file change {}", paths.join(", "))
        }
        other => other.to_string(),
    };
    Some(clip(&text, NOTE_MAX_ITEM_CHARS))
}

fn clip(text: &str, max: usize) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= max {
        return one_line;
    }
    let mut cut: String = one_line.chars().take(max - 1).collect();
    cut.push('…');
    cut
}

/// Masks values that look like secrets in a command line: the word after "Bearer", the value of
/// a token, key, secret or password assignment or flag, and long opaque strings.
fn redact(command: &str) -> String {
    const NAMES: [&str; 5] = ["token", "key", "secret", "password", "passwd"];
    let secret_name = |s: &str| {
        let s = s.trim_start_matches('-').to_ascii_lowercase();
        NAMES.iter().any(|n| s.ends_with(n))
    };
    let opaque = |s: &str| {
        let s = s.trim_matches(|c| c == '"' || c == '\'');
        s.len() >= 32 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '+' | '=' | '.'))
            && s.chars().any(|c| c.is_ascii_digit())
    };
    let mut out = Vec::new();
    let mut hide_next = false;
    for word in command.split_whitespace() {
        if hide_next {
            out.push("***".to_string());
            hide_next = false;
            continue;
        }
        let lower = word.to_ascii_lowercase();
        if let Some((name, _)) = word.split_once('=').filter(|(name, _)| secret_name(name)) {
            out.push(format!("{name}=***"));
        } else if lower.trim_matches(|c| c == '"' || c == '\'').ends_with("bearer") || (word.starts_with('-') && secret_name(word)) {
            out.push(word.to_string());
            hide_next = true;
        } else if opaque(word) {
            out.push("***".to_string());
        } else {
            out.push(word.to_string());
        }
    }
    out.join(" ")
}

/// The event Swift gets for a finished tool call. Only its kind, id and status: an item's command
/// line, arguments and output can hold secrets and must not reach the app's logs. It used to carry
/// the item's JSON cut at 1200 bytes, which panicked when the cut fell inside a multibyte character.
fn item_event(item: &Value) -> Value {
    json!({"codexItem": {"type": item["type"], "id": item["id"], "status": item["status"]}})
}

/// Codex input for a prompt, after the interruption note when the previous turn was interrupted.
fn turn_input(prompt: &Value, note: Option<&str>) -> Vec<Value> {
    let mut input = Vec::new();
    if let Some(note) = note {
        input.push(json!({"type": "text", "text": note, "text_elements": []}));
    }
    for block in prompt.as_array().into_iter().flatten() {
        match block["type"].as_str() {
            Some("text") => input.push(json!({"type": "text", "text": block["text"], "text_elements": []})),
            Some("resource_link") => input.push(json!({"type": "text", "text": format!("[attachment {} {}]", block["name"].as_str().unwrap_or(""), block["uri"].as_str().unwrap_or("")), "text_elements": []})),
            Some("resource") => input.push(json!({"type": "text", "text": block["resource"]["text"].as_str().unwrap_or(""), "text_elements": []})),
            _ => {}
        }
    }
    input
}

/// How long a resume waits for a replaced app-server to release the thread's writer.
const WRITER_WAIT_SECS: u32 = 15;

fn is_writer_busy(err: &anyhow::Error) -> bool {
    format!("{err:#}").contains("already has an active writer")
}

/// Marks tool calls the turn left running as failed, so their rows stop counting.
fn close_tool_calls(out: &Out, sid: &str, open: &mut HashSet<String>) {
    for id in open.drain() {
        update(out, sid, json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "status": "failed"}));
    }
}

fn send(out: &Out, value: Value) {
    let _ = out.send(value.to_string());
}

fn update(out: &Out, sid: &str, update: Value) {
    send(out, json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": update}}));
}

fn text_chunk(out: &Out, sid: &str, text: &str, message_id: Option<&str>) {
    let mut u = json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}});
    if let Some(id) = message_id {
        u["messageId"] = json!(id);
    }
    update(out, sid, u);
}

/// ACP `mcpServers` entries become Codex `mcp_servers` config (streamable HTTP only).
fn mcp_config(servers: &Value) -> Value {
    let mut map = serde_json::Map::new();
    for server in servers.as_array().into_iter().flatten() {
        let (Some(name), Some(url)) = (server["name"].as_str(), server["url"].as_str()) else { continue };
        if server["type"].as_str().unwrap_or("http") != "http" {
            continue;
        }
        let mut headers = serde_json::Map::new();
        for h in server["headers"].as_array().into_iter().flatten() {
            if let (Some(k), Some(v)) = (h["name"].as_str(), h["value"].as_str()) {
                headers.insert(k.to_string(), json!(v));
            }
        }
        let key: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
        map.insert(key, json!({"url": url, "http_headers": headers}));
    }
    Value::Object(map)
}

fn session_cfg(params: &Value, previous: Option<&SessionCfg>) -> SessionCfg {
    let meta = &params["_meta"];
    let session_meta = if meta["dev.openab/sessionMeta"].is_object() { &meta["dev.openab/sessionMeta"] } else { meta };
    let mut cfg = previous.cloned().unwrap_or_default();
    if params["mcpServers"].is_array() {
        cfg.mcp_servers = params["mcpServers"].clone();
    } else if meta["dev.openab/mcpServers"].is_array() {
        cfg.mcp_servers = meta["dev.openab/mcpServers"].clone();
    }
    let defaults = &session_meta["ai.nuphos/runtimeDefaults"];
    if let Some(model) = defaults["model"].as_str().filter(|m| !m.is_empty()) {
        cfg.model = Some(model.to_string());
    }
    if let Some(effort) = defaults["effort"].as_str().filter(|e| !e.is_empty()) {
        cfg.effort = Some(effort.to_string());
    }
    if let Some(text) = session_meta["ai.nuphos/codex"]["developerInstructions"].as_str() {
        cfg.developer_instructions = Some(text.to_string());
    }
    cfg
}

/// The model a session sends: its choice while the account still lists it, else none, so Codex
/// runs its own default the way the desktop adapter skips a value the agent no longer offers.
/// Signing in can shrink the list (a ChatGPT account rejects API-only models).
fn pick_model(chosen: Option<&str>, models: &[Value]) -> Option<String> {
    chosen.filter(|c| models.is_empty() || models.iter().any(|m| m["id"].as_str() == Some(*c))).map(str::to_string)
}

/// The model the picker shows: the one sent, or the list's default that Codex runs when none is.
fn shown_model(chosen: Option<&str>, models: &[Value]) -> String {
    pick_model(chosen, models)
        .or_else(|| {
            models.iter().find(|m| m["isDefault"] == true).or(models.first()).and_then(|m| m["id"].as_str().map(str::to_string))
        })
        .unwrap_or_default()
}

/// The session's model controls in ACP `configOptions` form, from Codex's `model/list`.
fn config_options(cfg: &SessionCfg) -> Value {
    let models = crate::models();
    if models.is_empty() {
        return json!([]);
    }
    let current = shown_model(cfg.model.as_deref(), &models);
    let choices: Vec<Value> = models
        .iter()
        .map(|m| {
            let mut c = json!({"value": m["id"], "name": m["name"]});
            if m["description"].is_string() {
                c["description"] = m["description"].clone();
            }
            c
        })
        .collect();
    let mut options = vec![json!({
        "id": "model", "name": "Model", "category": "model", "type": "select",
        "currentValue": current, "options": choices,
    })];
    let model = models.iter().find(|m| m["id"].as_str() == Some(current.as_str()));
    if let Some(efforts) = model.and_then(|m| m["efforts"].as_array()).filter(|e| !e.is_empty()) {
        let supported = |v: &str| efforts.iter().any(|e| e["value"].as_str() == Some(v));
        let effort = cfg
            .effort
            .clone()
            .filter(|e| supported(e))
            .or_else(|| model.and_then(|m| m["defaultEffort"].as_str()).map(str::to_string).filter(|e| supported(e)))
            .or_else(|| efforts[0]["value"].as_str().map(str::to_string))
            .unwrap_or_default();
        options.push(json!({
            "id": "reasoning_effort", "name": "Reasoning effort", "category": "thought_level", "type": "select",
            "currentValue": effort, "options": efforts,
        }));
    }
    Value::Array(options)
}

impl Agent {
    pub fn new(root: PathBuf, workspace: PathBuf) -> Arc<Self> {
        let store = root.join("sessions.json");
        let saved: HashMap<String, String> = std::fs::read_to_string(&store)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let sessions = saved
            .into_iter()
            .map(|(sid, thread)| (sid, Session { thread_id: Some(thread), resume: true, ..Default::default() }))
            .collect();
        Arc::new(Self { workspace, store, epoch: uuid::Uuid::new_v4().to_string(), sessions: Mutex::new(sessions) })
    }

    /// The app-server was replaced: its threads must be resumed before their next turn.
    pub fn codex_replaced(&self) {
        for s in self.sessions.lock().unwrap().values_mut() {
            if s.thread_id.is_some() {
                s.resume = true;
            }
        }
    }

    fn persist(&self) {
        let map: HashMap<String, String> = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(sid, s)| s.thread_id.clone().map(|t| (sid.clone(), t)))
            .collect();
        let _ = std::fs::write(&self.store, serde_json::to_string(&map).unwrap_or_default());
    }

    fn snapshot(&self, sid: &str) -> Value {
        let sessions = self.sessions.lock().unwrap();
        let s = sessions.get(sid);
        let active = s.is_some_and(|s| s.active);
        let mut v = json!({
            "state": if active { "active" } else { "idle" },
            "epoch": self.epoch,
            "revision": s.map(|s| s.revision).unwrap_or(0),
            "schemaVersion": 2,
            "phase": if active { "running" } else { "idle" },
            "label": if active { "Working" } else { "Ready" },
            "actions": {"send": !active, "cancel": active, "steer": false},
            "tools": [],
        });
        if s.is_some_and(|s| s.provider_error) {
            v["providerState"] = json!("systemError");
        }
        v
    }

    /// iOS is about to suspend the app: interrupt every running turn so each one ends with a
    /// notice now, instead of freezing mid-tool until the backend's inactivity timeout.
    pub async fn suspend(&self) -> usize {
        let turns: Vec<(String, String)> = {
            let mut sessions = self.sessions.lock().unwrap();
            sessions
                .values_mut()
                .filter(|s| s.active)
                .filter_map(|s| {
                    let pair = (s.thread_id.clone()?, s.turn_id.clone()?);
                    s.suspending = true;
                    Some(pair)
                })
                .collect()
        };
        for (thread, turn) in &turns {
            let _ = crate::with_codex(|c| {
                let (thread, turn) = (thread.clone(), turn.clone());
                async move { c.request("turn/interrupt", json!({"threadId": thread, "turnId": turn})).await }
            })
            .await;
        }
        turns.len()
    }

    /// Turns still running, e.g. while `suspend` waits for interrupted ones to end.
    pub fn active_turns(&self) -> usize {
        self.sessions.lock().unwrap().values().filter(|s| s.active).count()
    }

    fn set_active(&self, sid: &str, active: bool) {
        if let Some(s) = self.sessions.lock().unwrap().get_mut(sid) {
            s.active = active;
            s.revision += 1;
            if !active {
                s.turn_id = None;
            }
        }
    }

    /// Serves one tunnel stream until it closes.
    pub async fn serve(self: Arc<Self>, mut inbound: mpsc::UnboundedReceiver<String>, out: Out, purpose: String) {
        while let Some(text) = inbound.recv().await {
            let Ok(msg) = serde_json::from_str::<Value>(&text) else { continue };
            let Some(method) = msg["method"].as_str().map(String::from) else { continue };
            let agent = self.clone();
            let out = out.clone();
            let purpose = purpose.clone();
            tokio::spawn(async move {
                let id = msg.get("id").cloned();
                let result = agent.handle(&method, &msg["params"], id.clone(), &out).await;
                if let Some(id) = id {
                    match result {
                        Ok(result) => send(&out, json!({"jsonrpc": "2.0", "id": id, "result": result})),
                        Err(err) => {
                            emit(json!({"acp": {"purpose": purpose, "method": method, "error": err.to_string()}}));
                            let code = err.downcast_ref::<RpcError>().map(|e| e.code).unwrap_or(-32603);
                            send(&out, json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": err.to_string()}}))
                        }
                    }
                }
            });
        }
    }

    async fn handle(&self, method: &str, params: &Value, id: Option<Value>, out: &Out) -> Result<Value> {
        match method {
            "initialize" => Ok(json!({
                "protocolVersion": 1,
                "agentCapabilities": {
                    "loadSession": false,
                    "promptCapabilities": {"image": false, "audio": false, "embeddedContext": true},
                    "_meta": {"dev.openab/permissionRelay": true, "dev.openab/sessionAuthority": 2, "buildSha": crate::BUILD}
                },
                "agentInfo": {"name": "nuphos-ios-runtime", "version": env!("CARGO_PKG_VERSION")},
                "authMethods": []
            })),
            "session/new" => {
                let sid = format!("sess_{}", uuid::Uuid::new_v4());
                let cfg = session_cfg(params, None);
                crate::reload_models().await;
                let options = config_options(&cfg);
                self.sessions.lock().unwrap().insert(sid.clone(), Session { cfg, ..Default::default() });
                emit(json!({"acp": {"sessionNew": sid}}));
                Ok(json!({"sessionId": sid, "configOptions": options}))
            }
            "session/resume" => {
                let sid = params["sessionId"].as_str().unwrap_or_default().to_string();
                let mut sessions = self.sessions.lock().unwrap();
                match sessions.get_mut(&sid) {
                    Some(s) => {
                        s.cfg = session_cfg(params, Some(&s.cfg));
                        emit(json!({"acp": {"sessionResume": sid, "restored": s.resume}}));
                        Ok(json!({}))
                    }
                    None => Ok(json!({"_meta": {"dev.openab/sessionAlive": false}})),
                }
            }
            "session/prompt" => self.prompt(params, id, out).await,
            "session/cancel" => {
                let sid = params["sessionId"].as_str().unwrap_or_default();
                let (thread, turn) = {
                    let sessions = self.sessions.lock().unwrap();
                    let s = sessions.get(sid);
                    (s.and_then(|s| s.thread_id.clone()), s.and_then(|s| s.turn_id.clone()))
                };
                if let (Some(thread), Some(turn)) = (thread, turn) {
                    let _ = crate::with_codex(|c| {
                        let (thread, turn) = (thread.clone(), turn.clone());
                        async move { c.request("turn/interrupt", json!({"threadId": thread, "turnId": turn})).await }
                    })
                    .await;
                }
                Ok(json!({}))
            }
            "_openab/session/state" => Ok(self.snapshot(params["sessionId"].as_str().unwrap_or_default())),
            "_openab/runtime/state" => {
                let sessions = self.sessions.lock().unwrap();
                let list: Vec<Value> = sessions.values().map(|s| json!({"state": if s.active { "active" } else { "idle" }})).collect();
                Ok(json!({"sessions": list}))
            }
            // Approvals never wait on iOS (approval policy is never), so there is nothing pending.
            "_openab/session/requests" => Ok(match params["operation"].as_str() {
                Some("read") => json!({"wait": null, "decision": null}),
                _ => json!({"waits": []}),
            }),
            // Nuphos's model picker: the session's options, restoring an unknown session when the
            // backend passes its context, and dormant (-32004) when it does not.
            "_openab/session/config_options" => {
                let sid = params["sessionId"].as_str().unwrap_or_default().to_string();
                crate::ensure_models().await;
                let mut sessions = self.sessions.lock().unwrap();
                let cfg = match sessions.get_mut(&sid) {
                    Some(s) => {
                        if params["restore"].is_object() {
                            s.cfg = session_cfg(&params["restore"], Some(&s.cfg));
                        }
                        s.cfg.clone()
                    }
                    None if params["restore"].is_object() => {
                        let cfg = session_cfg(&params["restore"], None);
                        sessions.insert(sid.clone(), Session { cfg: cfg.clone(), ..Default::default() });
                        emit(json!({"acp": {"sessionRestored": sid}}));
                        cfg
                    }
                    None => return Err(rpc_error(-32004, "session is not loaded")),
                };
                Ok(json!({"configOptions": config_options(&cfg)}))
            }
            "_openab/agent/config_options" => {
                crate::ensure_models().await;
                let cfg = SessionCfg { model: params["model"].as_str().map(str::to_string), ..Default::default() };
                Ok(json!({"configOptions": config_options(&cfg)}))
            }
            "session/set_config_option" => {
                let sid = params["sessionId"].as_str().unwrap_or_default().to_string();
                let config = params["configId"].as_str().unwrap_or_default();
                let value = params["value"].as_str().unwrap_or_default().to_string();
                crate::ensure_models().await;
                let models = crate::models();
                let mut sessions = self.sessions.lock().unwrap();
                let s = sessions.get_mut(&sid).ok_or_else(|| rpc_error(-32004, "session is not loaded"))?;
                if s.active {
                    return Err(rpc_error(-32005, "a turn is running"));
                }
                match config {
                    "model" => {
                        if !models.iter().any(|m| m["id"].as_str() == Some(value.as_str())) {
                            return Err(rpc_error(-32602, format!("unknown model {value}")));
                        }
                        s.cfg.model = Some(value.clone());
                    }
                    "reasoning_effort" | "effort" => s.cfg.effort = Some(value.clone()),
                    other => return Err(rpc_error(-32602, format!("unknown config option {other}"))),
                }
                s.revision += 1;
                emit(json!({"acp": {"configSet": {"sessionId": sid, "configId": config, "value": value}}}));
                Ok(json!({"configOptions": config_options(&s.cfg)}))
            }
            // Nuphos's own sign-in sheet drives Codex's ChatGPT device code.
            "_openab/runtime/login" => crate::login::start(params, out).await,
            "_openab/runtime/login/cancel" => crate::login::cancel(params).await,
            // The device code needs nothing typed in on the phone.
            "_openab/runtime/login/input" => Ok(json!({})),
            other => Err(rpc_error(-32601, format!("method not supported: {other}"))),
        }
    }

    async fn ensure_thread(&self, codex: &AppClient, sid: &str) -> Result<String> {
        let (thread, resume, cfg) = {
            let sessions = self.sessions.lock().unwrap();
            let s = sessions.get(sid).ok_or_else(|| anyhow!("unknown session"))?;
            (s.thread_id.clone(), s.resume, s.cfg.clone())
        };
        let mut params = json!({
            "cwd": self.workspace.to_string_lossy(),
            "approvalPolicy": "never",
            "sandbox": "danger-full-access",
            "config": {"mcp_servers": mcp_config(&cfg.mcp_servers)},
            "developerInstructions": cfg.developer_instructions,
        });
        if let Some(model) = pick_model(cfg.model.as_deref(), &crate::models()) {
            params["model"] = json!(model);
        }
        let thread_id = match (thread, resume) {
            (Some(thread), false) => {
                crate::git_credential::bind(&thread, crate::git_credential::source_from(&cfg.mcp_servers));
                return Ok(thread);
            }
            (Some(thread), true) => {
                params["threadId"] = json!(thread);
                // After a reconnect the replaced app-server can still hold the thread's rollout
                // writer for a few seconds; the first resume then fails with "already has an
                // active writer". Wait for it to let go instead of failing the person's turn.
                let mut waited = 0;
                let r = loop {
                    match codex.request("thread/resume", params.clone()).await {
                        Err(err) if waited < WRITER_WAIT_SECS && is_writer_busy(&err) => {
                            if waited == 0 {
                                emit(json!({"codex": {"writerBusy": thread}}));
                            }
                            waited += 1;
                            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                        }
                        other => break other?,
                    }
                };
                emit(json!({"codex": {"threadResumed": thread}}));
                r["thread"]["id"].as_str().map(String::from).unwrap_or(thread)
            }
            (None, _) => {
                let r = codex.request("thread/start", params).await?;
                let id = r["thread"]["id"].as_str().ok_or_else(|| anyhow!("thread/start returned no id"))?.to_string();
                emit(json!({"codex": {"threadStarted": id, "mcpServers": mcp_config(&cfg.mcp_servers).as_object().map(|m| m.keys().cloned().collect::<Vec<_>>())}}));
                id
            }
        };
        crate::git_credential::bind(&thread_id, crate::git_credential::source_from(&cfg.mcp_servers));
        if let Some(s) = self.sessions.lock().unwrap().get_mut(sid) {
            s.thread_id = Some(thread_id.clone());
            s.resume = false;
        }
        self.persist();
        Ok(thread_id)
    }

    async fn prompt(&self, params: &Value, id: Option<Value>, out: &Out) -> Result<Value> {
        let sid = params["sessionId"].as_str().unwrap_or_default().to_string();
        {
            let mut sessions = self.sessions.lock().unwrap();
            let s = sessions.entry(sid.clone()).or_default();
            s.cfg = session_cfg(params, Some(&s.cfg));
            s.provider_error = false;
            s.suspending = false;
        }
        send(out, json!({"jsonrpc": "2.0", "method": "_openab/session/prompt_accepted", "params": {"sessionId": sid, "requestId": id}}));
        self.set_active(&sid, true);
        let result = self.run_turn(&sid, params, out).await;
        if result.is_err() {
            if let Some(s) = self.sessions.lock().unwrap().get_mut(&sid) {
                s.provider_error = true;
            }
        }
        self.set_active(&sid, false);
        match result {
            Ok(stop) => Ok(json!({"stopReason": stop})),
            Err(err) => {
                text_chunk(out, &sid, &format!("iOS runtime error: {err}\n\n"), None);
                Ok(json!({"stopReason": "end_turn"}))
            }
        }
    }

    /// Whether `suspend` interrupted this session's turn. If so, the next turn starts with a note
    /// about what this one had started.
    fn note_suspended(&self, sid: &str, log: &TurnLog) -> bool {
        self.sessions.lock().unwrap().get_mut(sid).is_some_and(|s| {
            let suspended = std::mem::take(&mut s.suspending);
            if suspended {
                s.interrupted = Some(log.interruption_note());
            }
            suspended
        })
    }

    async fn run_turn(&self, sid: &str, params: &Value, out: &Out) -> Result<&'static str> {
        // The note stays pending until a turn has started with it.
        let note = self.sessions.lock().unwrap().get(sid).and_then(|s| s.interrupted.clone());
        let input = turn_input(&params["prompt"], note.as_deref());
        // Nothing has run yet, so a dead socket here is retried once on a reconnected app-server.
        let mut attempt = 0;
        let mut turn = json!({"input": input});
        {
            let sessions = self.sessions.lock().unwrap();
            if let Some(cfg) = sessions.get(sid).map(|s| &s.cfg) {
                if let Some(model) = pick_model(cfg.model.as_deref(), &crate::models()) {
                    turn["model"] = json!(model);
                }
                if let Some(effort) = &cfg.effort {
                    turn["effort"] = json!(effort);
                }
            }
        }
        let (thread, mut events, started) = loop {
            let codex = crate::ensure_codex().await?;
            let step = async {
                let thread = self.ensure_thread(&codex, sid).await?;
                let events = codex.events.subscribe();
                let mut params = turn.clone();
                params["threadId"] = json!(thread);
                let started = codex.request("turn/start", params).await?;
                Ok::<_, anyhow::Error>((thread, events, started))
            };
            match step.await {
                Ok((thread, events, started)) => break (thread, events, started),
                Err(err) if attempt == 0 && crate::codex::is_gone(&err) => {
                    attempt += 1;
                    codex.mark_closed();
                    emit(json!({"codex": {"retry": err.to_string()}}));
                }
                Err(err) => return Err(err),
            }
        };
        let turn_id = started["turn"]["id"].as_str().unwrap_or_default().to_string();
        if let Some(s) = self.sessions.lock().unwrap().get_mut(sid) {
            s.turn_id = Some(turn_id.clone());
            if note.is_some() {
                s.interrupted = None;
            }
        }
        emit(json!({"codex": {"turnStarted": turn_id, "threadId": thread, "interruptionNote": note.is_some()}}));
        let mut log = TurnLog::default();
        let mut streamed: HashSet<String> = HashSet::new();
        // Tool calls shown as running. A turn that ends early (interrupted before iOS suspends
        // the app, or a lost app-server) gets no item/completed for them, and the app's timer on
        // that row would keep counting, so they are closed when the turn ends.
        let mut open: HashSet<String> = HashSet::new();
        let result = loop {
            let event = match events.recv().await {
                Ok(event) if event["method"] != crate::codex::CLOSED => event,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Ok(_) | Err(_) => {
                    // iOS can freeze the app and reclaim the socket before the interrupted turn
                    // reports turn/completed. That turn may have partly run too, so it gets the
                    // same note as one that ended in time.
                    if self.note_suspended(sid, &log) {
                        emit(json!({"codex": {"interruptionNote": log.items.len(), "appServerClosed": true}}));
                        close_tool_calls(out, sid, &mut open);
                        text_chunk(out, sid, SUSPEND_NOTICE, None);
                        break Ok("end_turn");
                    }
                    break Err(anyhow!("app-server closed"));
                }
            };
            let p = &event["params"];
            if p["threadId"].as_str() != Some(thread.as_str()) {
                continue;
            }
            match event["method"].as_str().unwrap_or_default() {
                "item/agentMessage/delta" => {
                    let item = p["itemId"].as_str().unwrap_or_default();
                    streamed.insert(item.to_string());
                    text_chunk(out, sid, p["delta"].as_str().unwrap_or_default(), Some(item));
                }
                "item/reasoning/summaryTextDelta" => {
                    update(out, sid, json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": p["delta"]}}));
                }
                "item/started" => {
                    let item = &p["item"];
                    let kind = item["type"].as_str().unwrap_or_default();
                    if !matches!(kind, "agentMessage" | "userMessage" | "reasoning") {
                        let title = match (item["server"].as_str(), item["tool"].as_str()) {
                            (Some(server), Some(tool)) => format!("{server}.{tool}"),
                            _ => kind.to_string(),
                        };
                        if let Some(id) = item["id"].as_str() {
                            open.insert(id.to_string());
                        }
                        log.started(item);
                        update(out, sid, json!({"sessionUpdate": "tool_call", "toolCallId": item["id"], "title": title, "kind": "other", "status": "in_progress"}));
                    }
                }
                "item/completed" => {
                    let item = &p["item"];
                    let kind = item["type"].as_str().unwrap_or_default();
                    let item_id = item["id"].as_str().unwrap_or_default();
                    if kind == "agentMessage" {
                        if !streamed.contains(item_id) {
                            text_chunk(out, sid, item["text"].as_str().unwrap_or_default(), Some(item_id));
                        }
                    } else if !matches!(kind, "userMessage" | "reasoning") {
                        emit(item_event(item));
                        open.remove(item_id);
                        log.completed(item);
                        let failed = item["status"].as_str() == Some("failed") || item["error"].is_object();
                        update(out, sid, json!({"sessionUpdate": "tool_call_update", "toolCallId": item["id"], "status": if failed { "failed" } else { "completed" }}));
                    }
                }
                "error" => {
                    if p["willRetry"].as_bool() != Some(true) {
                        let message = p["error"]["message"].as_str().unwrap_or("Codex error");
                        emit(json!({"codex": {"error": message}}));
                    }
                }
                "turn/completed" => {
                    let status = p["turn"]["status"].as_str().unwrap_or("completed");
                    emit(json!({"codex": {"turnCompleted": turn_id, "status": status}}));
                    if status == "interrupted" && self.note_suspended(sid, &log) {
                        emit(json!({"codex": {"interruptionNote": log.items.len()}}));
                        close_tool_calls(out, sid, &mut open);
                        text_chunk(out, sid, SUSPEND_NOTICE, None);
                        break Ok("end_turn");
                    }
                    break match status {
                        "interrupted" => Ok("cancelled"),
                        "failed" => Err(anyhow!("{}", p["turn"]["error"]["message"].as_str().unwrap_or("turn failed"))),
                        _ => Ok("end_turn"),
                    };
                }
                _ => {}
            }
        };
        close_tool_calls(out, sid, &mut open);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::{NOTE_MAX_ITEM_CHARS, NOTE_MAX_ITEMS, TurnLog, pick_model, redact, shown_model, turn_input};
    use serde_json::json;

    fn command(id: &str, cmd: &str, output: &str) -> serde_json::Value {
        json!({"type": "commandExecution", "id": id, "command": cmd, "aggregatedOutput": output, "status": "completed"})
    }

    #[test]
    fn the_turn_after_an_interruption_carries_the_note() {
        let mut log = TurnLog::default();
        log.started(&json!({"type": "agentMessage", "id": "m1", "text": "On it"}));
        log.started(&command("c1", "sleep 30", ""));
        log.completed(&command("c1", "sleep 30", "OUTPUT-NOT-FOR-THE-NOTE"));
        log.started(&json!({"type": "mcpToolCall", "id": "t1", "server": "nuphos", "tool": "channel_post", "arguments": {"text": "ARGS-NOT-FOR-THE-NOTE"}}));
        log.started(&command("c2", "touch done.txt", ""));
        let note = log.interruption_note();
        assert!(note.contains("interrupted because iOS suspended the app"));
        assert!(note.contains("- command `sleep 30` (finished)"));
        assert!(note.contains("- tool nuphos.channel_post (started, may not have finished)"));
        assert!(note.contains("- command `touch done.txt` (started, may not have finished)"));
        assert!(note.contains("mention that the previous turn was interrupted"));
        assert!(!note.contains("On it"));
        assert!(!note.contains("OUTPUT-NOT-FOR-THE-NOTE"));
        assert!(!note.contains("ARGS-NOT-FOR-THE-NOTE"));

        let prompt = json!([{"type": "text", "text": "Answer it now."}]);
        let input = turn_input(&prompt, Some(&note));
        assert_eq!(input.len(), 2);
        assert_eq!(input[0]["text"], json!(note));
        assert_eq!(input[1]["text"], "Answer it now.");
    }

    #[test]
    fn a_turn_without_an_interruption_has_no_note() {
        let prompt = json!([{"type": "text", "text": "Hello"}]);
        let input = turn_input(&prompt, None);
        assert_eq!(input.len(), 1);
        assert_eq!(input[0]["text"], "Hello");
    }

    #[test]
    fn an_interruption_before_any_command_says_so() {
        let note = TurnLog::default().interruption_note();
        assert!(note.contains("No command or tool call had started."));
    }

    #[test]
    fn the_note_is_bounded() {
        let mut log = TurnLog::default();
        let long = format!("echo {}", "x ".repeat(500));
        for i in 0..NOTE_MAX_ITEMS + 5 {
            log.started(&command(&format!("c{i}"), &long, ""));
        }
        let note = log.interruption_note();
        assert_eq!(note.matches("- command").count(), NOTE_MAX_ITEMS);
        assert!(note.contains("- and 5 more"));
        for line in note.lines().filter(|l| l.starts_with("- command")) {
            assert!(line.chars().count() <= NOTE_MAX_ITEM_CHARS + 50, "{line}");
        }
        assert!(note.chars().count() < 5000);
    }

    #[test]
    fn redacts_secrets_in_command_lines() {
        let out = redact("curl -H 'Authorization: Bearer sk-abc' --token abc123 https://x.test/a?b=1 API_KEY=hunter2 password=pw");
        assert!(!out.contains("sk-abc"), "{out}");
        assert!(!out.contains("abc123"), "{out}");
        assert!(!out.contains("hunter2"), "{out}");
        assert!(!out.contains("=pw"), "{out}");
        assert!(out.contains("https://x.test/a?b=1"), "{out}");
        assert_eq!(redact("echo ghp_0123456789abcdefghijABCDEFGHIJ0123"), "echo ***");
        assert_eq!(redact("sleep 30"), "sleep 30");
        assert_eq!(redact("git commit -m 'fix the build'"), "git commit -m 'fix the build'");
    }

    #[test]
    fn a_finished_item_with_multibyte_text_reports_only_its_kind_id_and_status() {
        // The old event cut the item's JSON at byte 1200; pad the command until that byte falls
        // inside a three-byte "漢" of the output.
        let item = (0..3)
            .map(|pad| json!({"type": "commandExecution", "id": "c1", "command": format!("echo {}", "x".repeat(pad)), "aggregatedOutput": format!("SECRET-OUTPUT {}", "漢".repeat(600)), "status": "completed"}))
            .find(|item| !item.to_string().is_char_boundary(1200))
            .unwrap();
        let event = super::item_event(&item);
        assert_eq!(event, json!({"codexItem": {"type": "commandExecution", "id": "c1", "status": "completed"}}));
    }

    #[test]
    fn clips_multibyte_text_on_character_boundaries() {
        let clipped = super::clip(&"é漢🙂".repeat(100), NOTE_MAX_ITEM_CHARS);
        assert_eq!(clipped.chars().count(), NOTE_MAX_ITEM_CHARS);
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn drops_a_model_the_account_no_longer_lists() {
        let models = vec![json!({"id": "a"}), json!({"id": "b", "isDefault": true})];
        assert_eq!(pick_model(Some("a"), &models).as_deref(), Some("a"));
        assert_eq!(pick_model(Some("gone"), &models), None);
        assert_eq!(pick_model(None, &models), None);
        assert_eq!(pick_model(Some("gone"), &[]).as_deref(), Some("gone"));
        assert_eq!(shown_model(Some("a"), &models), "a");
        assert_eq!(shown_model(Some("gone"), &models), "b");
        assert_eq!(shown_model(None, &models), "b");
    }
}

/// The ACP agent driven end to end with only the app-server's WebSocket stubbed.
#[cfg(test)]
mod agent_tests {
    use std::time::Duration;

    use futures::SinkExt;
    use futures::StreamExt;
    use serde_json::Value;
    use serde_json::json;
    use tokio::sync::mpsc;
    use tokio_tungstenite::tungstenite::Message;

    use super::Agent;

    fn turn_completed(turn: &str, status: &str) -> Value {
        json!({"method": "turn/completed", "params": {"threadId": "thread-1", "turn": {"id": turn, "status": status}}})
    }

    /// The tests share the runtime's one app-server client.
    static APP_SERVER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// How the stand-in app-server treats a turn.
    #[derive(Clone, Copy)]
    struct Fake {
        /// Its first turn runs until it is interrupted; later turns complete at once.
        first_turn_runs: bool,
        /// It answers turn/interrupt and then closes the socket, as when iOS reclaims it before
        /// the turn reports turn/completed.
        closes_on_interrupt: bool,
    }

    /// Stands in for the app-server: answers what a turn asks for and passes each turn/start's
    /// params to `turns`. Every turn starts a command `sleep <n>0`.
    async fn fake_app_server(turns: mpsc::UnboundedSender<Value>, fake: Fake) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
            let mut count = 0;
            while let Some(Ok(message)) = ws.next().await {
                let Message::Text(text) = message else { continue };
                let msg: Value = serde_json::from_str(text.as_str()).unwrap();
                let Some(id) = msg.get("id").cloned() else { continue };
                let mut then = Vec::new();
                let result = match msg["method"].as_str().unwrap_or_default() {
                    "thread/start" => json!({"thread": {"id": "thread-1"}}),
                    "turn/start" => {
                        count += 1;
                        let turn = format!("turn-{count}");
                        turns.send(msg["params"].clone()).unwrap();
                        let item = json!({"type": "commandExecution", "id": format!("cmd-{count}"), "command": format!("sleep {count}0"), "status": "inProgress"});
                        then.push(json!({"method": "item/started", "params": {"threadId": "thread-1", "item": item}}));
                        if count > 1 || !fake.first_turn_runs {
                            then.push(turn_completed(&turn, "completed"));
                        }
                        json!({"turn": {"id": turn}})
                    }
                    "turn/interrupt" if fake.closes_on_interrupt => json!({}),
                    "turn/interrupt" => {
                        then.push(turn_completed(msg["params"]["turnId"].as_str().unwrap(), "interrupted"));
                        json!({})
                    }
                    _ => json!({}),
                };
                ws.send(Message::Text(json!({"id": id, "result": result}).to_string().into())).await.unwrap();
                if fake.closes_on_interrupt && msg["method"] == "turn/interrupt" {
                    break;
                }
                for notification in then {
                    ws.send(Message::Text(notification.to_string().into())).await.unwrap();
                }
            }
        });
        url
    }

    fn texts(params: &Value) -> Vec<String> {
        params["input"].as_array().unwrap().iter().map(|i| i["text"].as_str().unwrap().to_string()).collect()
    }

    async fn within<T>(what: &str, f: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(10), f).await.unwrap_or_else(|_| panic!("timed out: {what}"))
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_turn_after_a_suspend_carries_the_note_once() {
        let _app_server = APP_SERVER.lock().await;
        let (turns_tx, mut turns) = mpsc::unbounded_channel();
        let url = fake_app_server(turns_tx, Fake { first_turn_runs: true, closes_on_interrupt: false }).await;
        let client = crate::codex::AppClient::connect(&url, "test").await.unwrap();
        crate::state().lock().await.codex = Some(client);
        let root = std::env::temp_dir().join(format!("nuphos-ios-runtime-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let agent = Agent::new(root.clone(), root.clone());
        let (out, mut sent) = mpsc::unbounded_channel::<String>();
        let prompt = |text: &str| json!({"sessionId": "sess-1", "prompt": [{"type": "text", "text": text}]});

        // A turn starts a command, then iOS is about to suspend the app.
        let first = {
            let (agent, out, params) = (agent.clone(), out.clone(), prompt("Run sleep 10."));
            tokio::spawn(async move { agent.prompt(&params, Some(json!(1)), &out).await })
        };
        let started = within("first turn/start", turns.recv()).await.unwrap();
        assert_eq!(texts(&started), ["Run sleep 10."]);
        within("first turn id", async {
            while agent.sessions.lock().unwrap().get("sess-1").and_then(|s| s.turn_id.clone()).is_none() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        assert_eq!(agent.suspend().await, 1);
        let ended = within("first turn end", first).await.unwrap().unwrap();
        assert_eq!(ended["stopReason"], "end_turn");
        let mut frames = Vec::new();
        while let Ok(frame) = sent.try_recv() {
            frames.push(frame);
        }
        assert!(frames.iter().any(|f| f.contains("iOS is about to pause it")), "{frames:?}");

        // The next prompt goes to Codex after a note about the interrupted turn.
        let next = within("second turn", agent.prompt(&prompt("Answer it now."), Some(json!(2)), &out)).await.unwrap();
        assert_eq!(next["stopReason"], "end_turn");
        let input = texts(&within("second turn/start", turns.recv()).await.unwrap());
        assert_eq!(input.len(), 2, "{input:?}");
        assert!(input[0].contains("interrupted because iOS suspended the app"), "{input:?}");
        assert!(input[0].contains("- command `sleep 10` (started, may not have finished)"), "{input:?}");
        assert_eq!(input[1], "Answer it now.");

        // The note goes out once: the turn after that has only the prompt.
        within("third turn", agent.prompt(&prompt("Thanks."), Some(json!(3)), &out)).await.unwrap();
        assert_eq!(texts(&within("third turn/start", turns.recv()).await.unwrap()), ["Thanks."]);
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_turn_cut_off_by_a_closed_app_server_during_a_suspend_still_leaves_the_note() {
        let _app_server = APP_SERVER.lock().await;
        let (turns_tx, mut turns) = mpsc::unbounded_channel();
        let url = fake_app_server(turns_tx.clone(), Fake { first_turn_runs: true, closes_on_interrupt: true }).await;
        crate::state().lock().await.codex = Some(crate::codex::AppClient::connect(&url, "test").await.unwrap());
        let root = std::env::temp_dir().join(format!("nuphos-ios-runtime-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let agent = Agent::new(root.clone(), root.clone());
        let (out, mut sent) = mpsc::unbounded_channel::<String>();
        let prompt = |text: &str| json!({"sessionId": "sess-1", "prompt": [{"type": "text", "text": text}]});

        // A turn starts a command, iOS is about to suspend the app, and the socket goes away
        // before the interrupted turn reports turn/completed.
        let first = {
            let (agent, out, params) = (agent.clone(), out.clone(), prompt("Run sleep 10."));
            tokio::spawn(async move { agent.prompt(&params, Some(json!(1)), &out).await })
        };
        within("first turn/start", turns.recv()).await.unwrap();
        within("first turn id", async {
            while agent.sessions.lock().unwrap().get("sess-1").and_then(|s| s.turn_id.clone()).is_none() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        within("suspend", agent.suspend()).await;
        let ended = within("first turn end", first).await.unwrap().unwrap();
        assert_eq!(ended["stopReason"], "end_turn");
        let mut frames = Vec::new();
        while let Ok(frame) = sent.try_recv() {
            frames.push(frame);
        }
        assert!(frames.iter().any(|f| f.contains("iOS is about to pause it")), "{frames:?}");
        assert!(!frames.iter().any(|f| f.contains("iOS runtime error")), "{frames:?}");

        // The app comes back on a new app-server, and the next turn carries the note.
        let url = fake_app_server(turns_tx, Fake { first_turn_runs: false, closes_on_interrupt: false }).await;
        crate::state().lock().await.codex = Some(crate::codex::AppClient::connect(&url, "test").await.unwrap());
        within("second turn", agent.prompt(&prompt("Answer it now."), Some(json!(2)), &out)).await.unwrap();
        let input = texts(&within("second turn/start", turns.recv()).await.unwrap());
        assert_eq!(input.len(), 2, "{input:?}");
        assert!(input[0].contains("- command `sleep 10` (started, may not have finished)"), "{input:?}");
        assert_eq!(input[1], "Answer it now.");
        let _ = std::fs::remove_dir_all(root);
    }
}
