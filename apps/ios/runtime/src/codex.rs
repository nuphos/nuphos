//! Codex inside this process: the code-mode host (JavaScriptCore on iOS) and the app-server each run on
//! their own threads and listen on loopback, each behind a secret drawn for this launch; nothing is
//! spawned. `AppClient` speaks the app-server's JSON-RPC over its WebSocket listener.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicI64;
use std::sync::atomic::Ordering;
use std::time::Duration;

use anyhow::Context;
use anyhow::Result;
use anyhow::anyhow;
use futures::SinkExt;
use futures::StreamExt;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use tokio::sync::broadcast;
use tokio::sync::mpsc;
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use crate::emit;

fn free_port() -> Result<u16> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

/// Settings every embedded Codex runs with. `exec_command` stays on: on iOS it runs through the
/// in-process dash shell (`shell.rs`) instead of starting a process. Snapshots stay off because
/// they would spawn a login shell.
fn overrides() -> Vec<String> {
    [
        "cli_auth_credentials_store=\"keyring\"",
        "approval_policy=\"never\"",
        "sandbox_mode=\"danger-full-access\"",
        "check_for_update_on_startup=false",
        "features.code_mode_host=true",
        "features.shell_tool=true",
        "features.unified_exec=true",
        "features.shell_snapshot=false",
        "features.shell_snapshot_v2=false",
        "features.js_repl=false",
        "features.plugins=false",
        "features.apps=false",
        "features.memories=false",
        "features.codex_git_commit=false",
        "features.image_generation=false",
        "features.browser_use=false",
        "features.computer_use=false",
        "features.multi_agent=false",
        "features.prevent_idle_sleep=false",
        // clock.sleep would hold a turn open for up to 12 hours.
        "features.sleep_tool=false",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// The running app-server: a sender that stops it and a receiver told once its runtime is gone.
/// Only one may live in this process. A replacement used to start while the old server still
/// had the thread loaded (Codex keeps an unsubscribed thread for `thread_unload_delay`, 60 s), so
/// the old one still held the thread's rollout writer lock (`thread-writer-locks/<id>.lock`) and
/// the first thread/resume on the new server failed with "already has an active writer".
type ServerHandle = (oneshot::Sender<()>, oneshot::Receiver<()>);
static SERVER: Mutex<Option<ServerHandle>> = Mutex::new(None);

/// Stops the previous app-server, if any, and waits until its runtime has dropped every loaded
/// thread, which closes their writer lock files.
async fn stop_previous() {
    let previous = SERVER.lock().unwrap().take();
    let Some((stop, done)) = previous else { return };
    let _ = stop.send(());
    match tokio::time::timeout(Duration::from_secs(8), done).await {
        Ok(_) => emit(json!({"codex": {"previousServerStopped": true}})),
        Err(_) => emit(json!({"notice": "previous app-server did not stop within 8 s"})),
    }
}

/// Starts the code-mode host and the app-server threads and returns a connected client.
pub async fn start(workspace: &Path) -> Result<Arc<AppClient>> {
    stop_previous().await;
    let host_port = free_port()?;
    // Other apps on the device can reach loopback too: the host serves only a client that sends
    // this launch's secret, hex so it goes into both URLs as is.
    let host_secret: String = hex::encode(rand::random::<[u8; 32]>());
    let host_url = format!("grpc://:{host_secret}@127.0.0.1:{host_port}");
    // Code mode runs on JavaScriptCore in this process (see code-mode-runtime's jsc backend).
    std::thread::Builder::new()
        .name("codex-code-mode-host".into())
        .spawn(move || {
            emit(json!({"js_engine": "javascriptcore"}));
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .thread_name("code-mode-host-rt")
                .enable_all()
                .build()
                .expect("host runtime");
            if let Err(err) = rt.block_on(codex_code_mode_host::run_main(&host_url)) {
                emit(json!({"notice": format!("code-mode host stopped: {err}")}));
            }
        })?;

    let server_port = free_port()?;
    let bind_address: SocketAddr = format!("127.0.0.1:{server_port}").parse()?;
    let token: String = hex::encode(rand::random::<[u8; 32]>());
    let token_sha256: [u8; 32] = sha2::Sha256::digest(token.as_bytes()).into();
    let host = url::Url::parse(&format!("http://:{host_secret}@127.0.0.1:{host_port}"))?;
    let workspace = workspace.to_path_buf();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let (done_tx, done_rx) = oneshot::channel::<()>();
    *SERVER.lock().unwrap() = Some((stop_tx, done_rx));
    std::thread::Builder::new()
        .name("codex-app-server".into())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .thread_name("codex-app-server-rt")
                .enable_all()
                .build()
                .expect("app-server runtime");
            let loader = codex_config::LoaderOverrides {
                default_cwd: codex_utils_absolute_path_from(&workspace),
                ..Default::default()
            };
            let server = codex_app_server::run_main_with_transport_options(
                // Only used to re-exec helper modes, which never run here (no process can start on
                // iOS); the app's own binary satisfies the required path.
                codex_arg0::Arg0DispatchPaths {
                    codex_self_exe: std::env::current_exe().ok(),
                    ..Default::default()
                },
                codex_utils_cli::CliConfigOverrides { raw_overrides: overrides() },
                loader,
                false,
                false,
                codex_app_server::AppServerTransport::WebSocket { bind_address },
                codex_protocol::protocol::SessionSource::Custom("nuphos_ios".into()),
                codex_websocket_auth::WebsocketAuthSettings {
                    config: Some(codex_websocket_auth::WebsocketAuthConfig::CapabilityToken {
                        source: codex_websocket_auth::WebsocketCapabilityTokenSource::TokenSha256 {
                            token_sha256,
                        },
                    }),
                },
                codex_app_server::AppServerRuntimeOptions {
                    // In-process host thread above; `Local` would spawn a host process.
                    code_mode_host_transport: codex_app_server::CodeModeHostTransport::Grpc(host),
                    plugin_startup_tasks: codex_app_server::PluginStartupTasks::Skip,
                    remote_control_startup_mode:
                        codex_app_server::RemoteControlStartupMode::DisabledEphemeral,
                    install_shutdown_signal_handler: false,
                    ..Default::default()
                },
            );
            let result = rt.block_on(async {
                tokio::select! {
                    result = server => Some(result),
                    _ = stop_rx => None,
                }
            });
            match result {
                Some(result) => emit(json!({"notice": format!("app-server exited: {:?}", result.map(|_| ()))})),
                None => emit(json!({"notice": "app-server stopped for a replacement"})),
            }
            // Dropping the runtime drops every task, and with them the loaded threads and their
            // writer lock files.
            rt.shutdown_timeout(Duration::from_secs(5));
            let _ = done_tx.send(());
        })?;

    let url = format!("ws://127.0.0.1:{server_port}");
    let mut last_err = None;
    for _ in 0..200 {
        match AppClient::connect(&url, &token).await {
            Ok(client) => {
                client.initialize().await?;
                return Ok(client);
            }
            Err(err) => last_err = Some(err),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(last_err.unwrap_or_else(|| anyhow!("app-server did not start")))
}

/// True for errors that mean the WebSocket to the app-server is gone (iOS reclaims loopback
/// sockets of a suspended app), so the caller should reconnect and retry once.
pub fn is_gone(err: &anyhow::Error) -> bool {
    let text = format!("{err:#}");
    text.contains("app-server gone") || text.contains("app-server closed") || text.contains("app-server timeout")
}

fn codex_utils_absolute_path_from(path: &Path) -> Option<codex_utils_absolute_path::AbsolutePathBuf> {
    codex_utils_absolute_path::AbsolutePathBuf::try_from(path.to_path_buf()).ok()
}

type Pending = Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value>>>>>;

/// JSON-RPC client for the embedded app-server.
pub struct AppClient {
    out: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicI64,
    /// Every notification the app-server sends.
    pub events: broadcast::Sender<Value>,
    /// Set once the socket is known dead; the client is then replaced, never reused.
    closed: Arc<AtomicBool>,
    url: String,
    token: String,
}

/// The event a client's subscribers get once its socket is gone.
pub const CLOSED: &str = "nuphos/appServerClosed";

/// Marks the client dead and fails every waiting request at once (dropping its sender).
fn close(closed: &AtomicBool, pending: &Pending) {
    closed.store(true, Ordering::SeqCst);
    pending.lock().unwrap().clear();
}

impl AppClient {
    pub(crate) async fn connect(url: &str, token: &str) -> Result<Arc<Self>> {
        let mut request = url.into_client_request()?;
        request
            .headers_mut()
            .insert("Authorization", format!("Bearer {token}").parse()?);
        let (socket, _) = tokio_tungstenite::connect_async(request)
            .await
            .context("app-server connect")?;
        let (mut sink, mut stream) = socket.split();
        let (out, mut out_rx) = mpsc::unbounded_channel::<String>();
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (events, _) = broadcast::channel(4096);
        let closed = Arc::new(AtomicBool::new(false));
        let client = Arc::new(Self {
            out: out.clone(),
            pending: pending.clone(),
            next_id: AtomicI64::new(1),
            events: events.clone(),
            closed: closed.clone(),
            url: url.to_string(),
            token: token.to_string(),
        });
        let (w_closed, w_pending) = (closed.clone(), pending.clone());
        tokio::spawn(async move {
            while let Some(text) = out_rx.recv().await {
                if sink.send(Message::Text(text.into())).await.is_err() {
                    close(&w_closed, &w_pending);
                    emit(json!({"notice": "app-server connection closed (write failed)"}));
                    break;
                }
            }
        });
        tokio::spawn(async move {
            while let Some(Ok(message)) = stream.next().await {
                let Message::Text(text) = message else { continue };
                let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else { continue };
                let has_method = value.get("method").is_some();
                match (value.get("id"), has_method) {
                    // A server request (approval, elicitation): this runtime never asks a person.
                    (Some(id), true) => {
                        let reply = json!({"id": id, "error": {"code": -32601, "message": "not supported on iOS"}});
                        let _ = out.send(reply.to_string());
                    }
                    (Some(id), false) => {
                        let Some(id) = id.as_i64() else { continue };
                        let sender = pending.lock().unwrap().remove(&id);
                        if let Some(sender) = sender {
                            let result = match value.get("error") {
                                Some(err) => Err(anyhow!("{}", err)),
                                None => Ok(value.get("result").cloned().unwrap_or(Value::Null)),
                            };
                            let _ = sender.send(result);
                        }
                    }
                    (None, true) => {
                        let _ = events.send(value);
                    }
                    _ => {}
                }
            }
            close(&closed, &pending);
            // The client keeps a sender of its own, so subscribers would never see the channel
            // close: tell them the socket is gone.
            let _ = events.send(json!({"method": CLOSED}));
            emit(json!({"notice": "app-server connection closed"}));
        });
        Ok(client)
    }

    async fn initialize(&self) -> Result<()> {
        self.request(
            "initialize",
            json!({
                "clientInfo": {"name": "nuphos_ios", "title": "Nuphos iOS", "version": "0.1.0"},
                "capabilities": {"experimentalApi": true}
            }),
        )
        .await?;
        self.notify("initialized", json!({})).await
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst) || self.out.is_closed()
    }

    /// Forces the client dead, e.g. after a health check timed out on a silently dead socket.
    pub fn mark_closed(&self) {
        close(&self.closed, &self.pending);
    }

    /// A new connection to the same app-server, when only the socket died and the server
    /// thread still listens (its threads stay loaded).
    pub async fn reconnect(&self) -> Result<Arc<AppClient>> {
        let client = tokio::time::timeout(Duration::from_secs(5), Self::connect(&self.url, &self.token))
            .await
            .map_err(|_| anyhow!("app-server reconnect timeout"))??;
        tokio::time::timeout(Duration::from_secs(10), client.initialize())
            .await
            .map_err(|_| anyhow!("app-server initialize timeout"))??;
        Ok(client)
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        if self.is_closed() {
            return Err(anyhow!("app-server gone"));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        // The reader may have closed between the check above and the insert.
        if self.is_closed() {
            self.pending.lock().unwrap().remove(&id);
            return Err(anyhow!("app-server gone"));
        }
        self.out
            .send(json!({"id": id, "method": method, "params": params}).to_string())
            .map_err(|_| anyhow!("app-server gone"))?;
        rx.await.map_err(|_| anyhow!("app-server gone"))?
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<()> {
        if self.is_closed() {
            return Err(anyhow!("app-server gone"));
        }
        self.out
            .send(json!({"method": method, "params": params}).to_string())
            .map_err(|_| anyhow!("app-server gone"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The loopback ports this process listens on, as the OS lists them.
    fn listening_ports() -> Vec<u16> {
        let pid = std::process::id().to_string();
        let output = if cfg!(target_os = "linux") {
            std::process::Command::new("ss").arg("-Hltnp").output()
        } else {
            std::process::Command::new("lsof")
                .args(["-nP", "-a", "-p", &pid, "-iTCP", "-sTCP:LISTEN", "-Fn"])
                .output()
        }
        .expect("list listening sockets");
        let owner = format!("pid={pid},");
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter(|line| !cfg!(target_os = "linux") || line.contains(&owner))
            .flat_map(|line| line.split_whitespace())
            .filter_map(|word| word.trim_start_matches('n').strip_prefix("127.0.0.1:")?.parse().ok())
            .collect()
    }

    /// Needs a large stack in a debug build (`RUST_MIN_STACK`, as `test-macos.sh` sets).
    #[tokio::test(flavor = "multi_thread")]
    async fn the_code_mode_host_refuses_a_call_without_the_launch_secret() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("nuphos-codex-start-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("codex"))?;
        std::fs::create_dir_all(dir.join("workspace"))?;
        // SAFETY: no other test in this crate reads CODEX_HOME.
        unsafe { std::env::set_var("CODEX_HOME", dir.join("codex")) };
        let before = listening_ports();
        let client = start(&dir.join("workspace")).await?;

        let http = reqwest::Client::builder().http2_prior_knowledge().build()?;
        let mut answers = Vec::new();
        for _ in 0..50 {
            answers.clear();
            for port in listening_ports().into_iter().filter(|port| !before.contains(port)) {
                // An empty GetProcessMetricsRequest, framed as gRPC, with no authorization header.
                let response = http
                    .post(format!("http://127.0.0.1:{port}/codex.code_mode.v1.CodeModeHost/GetProcessMetrics"))
                    .header("content-type", "application/grpc")
                    .header("te", "trailers")
                    .body(vec![0u8; 5])
                    .send()
                    .await;
                let header = |name| {
                    let value = response.as_ref().ok()?.headers().get(name)?;
                    Some(value.to_str().ok()?.to_string())
                };
                answers.push((port, header("grpc-status"), header("grpc-message")));
            }
            if answers.iter().any(|(_, status, _)| status.is_some()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        drop(client);
        stop_previous().await;
        let _ = std::fs::remove_dir_all(&dir);

        let grpc: Vec<_> = answers.iter().filter(|(_, status, _)| status.is_some()).collect();
        assert!(!grpc.is_empty(), "no code-mode host among {answers:?}");
        assert!(
            grpc.iter().all(|(_, status, _)| status.as_deref() == Some("16")),
            "a call without the launch secret was served: {grpc:?}"
        );
        Ok(())
    }
}
