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
            (Some(thread), false) => return Ok(thread),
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

    async fn run_turn(&self, sid: &str, params: &Value, out: &Out) -> Result<&'static str> {
        let mut input = Vec::new();
        for block in params["prompt"].as_array().into_iter().flatten() {
            match block["type"].as_str() {
                Some("text") => input.push(json!({"type": "text", "text": block["text"], "text_elements": []})),
                Some("resource_link") => input.push(json!({"type": "text", "text": format!("[attachment {} {}]", block["name"].as_str().unwrap_or(""), block["uri"].as_str().unwrap_or("")), "text_elements": []})),
                Some("resource") => input.push(json!({"type": "text", "text": block["resource"]["text"].as_str().unwrap_or(""), "text_elements": []})),
                _ => {}
            }
        }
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
        }
        emit(json!({"codex": {"turnStarted": turn_id, "threadId": thread}}));
        let mut streamed: HashSet<String> = HashSet::new();
        // Tool calls shown as running. A turn that ends early (interrupted before iOS suspends
        // the app, or a lost app-server) gets no item/completed for them, and the app's timer on
        // that row would keep counting, so they are closed when the turn ends.
        let mut open: HashSet<String> = HashSet::new();
        let result = loop {
            let event = match events.recv().await {
                Ok(event) => event,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break Err(anyhow!("app-server closed")),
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
                        let mut evidence = item.to_string();
                        evidence.truncate(1200);
                        emit(json!({"codexItem": {"type": kind, "item": evidence}}));
                        open.remove(item_id);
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
                    let suspended = status == "interrupted"
                        && self.sessions.lock().unwrap().get_mut(sid).is_some_and(|s| std::mem::take(&mut s.suspending));
                    if suspended {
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
    use super::{pick_model, shown_model};
    use serde_json::json;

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
