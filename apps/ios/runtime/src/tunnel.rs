//! The device tunnel to the Nuphos backend: one WebSocket that multiplexes the ACP transport and
//! control streams. Same frames, heartbeat and redial rules as the Desktop tunnel client.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::Duration;

use futures::SinkExt;
use futures::StreamExt;
use serde_json::Value;
use serde_json::json;
use tokio::sync::Notify;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use crate::acp::Agent;
use crate::emit;

const BACKOFF_MS: [u64; 5] = [500, 1000, 2000, 5000, 10000];
const IDLE_MS: u64 = 12_000;
const CLOSE_SUPERSEDED: u16 = 4000;
const CLOSE_REVOKED: u16 = 4003;

pub struct Tunnel {
    pub connects: AtomicU64,
    pub connected: AtomicBool,
    pub running: AtomicBool,
    pub logged_in: AtomicBool,
    /// The app is about to be suspended; the status says `lifecycle: "sleeping"`.
    pub sleeping: AtomicBool,
    /// Wakes the loop to redial at once, e.g. when the app returns to the foreground.
    pub kick: Notify,
    /// Sends the status again on the open connection, e.g. after the models were read.
    pub resend: Notify,
    /// iOS is about to suspend the app. The tunnel closes cleanly and stays down until
    /// the app is back in the foreground, so Nuphos sees this iPhone offline at once and queues
    /// new messages (then marks them undelivered) the way it does for a closed laptop, instead
    /// of dialing a frozen app and refusing the message.
    pub parked: AtomicBool,
    /// Asks the open connection to close for `parked`.
    pub park: Notify,
}

impl Tunnel {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            connects: AtomicU64::new(0),
            connected: AtomicBool::new(false),
            running: AtomicBool::new(true),
            logged_in: AtomicBool::new(false),
            sleeping: AtomicBool::new(false),
            kick: Notify::new(),
            resend: Notify::new(),
            parked: AtomicBool::new(false),
            park: Notify::new(),
        })
    }
}

fn idle_for(every: &Value) -> u64 {
    match every.as_u64() {
        Some(ms) if ms > 0 => ((ms as f64 * 2.4).round() as u64).clamp(500, IDLE_MS),
        _ => IDLE_MS,
    }
}

pub async fn run(tunnel: Arc<Tunnel>, api: String, token: String, device_id: String, agent: Arc<Agent>) {
    let base = api.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1);
    let mut attempt = 0usize;
    let mut reclaim = false;
    while tunnel.running.load(Ordering::SeqCst) {
        if tunnel.parked.load(Ordering::SeqCst) {
            // Stays down while the app sleeps; the foreground clears `parked` and kicks.
            tunnel.kick.notified().await;
            attempt = 0;
            continue;
        }
        let url = format!("{base}/agent/devices/{device_id}/runtime-tunnel{}", if reclaim { "?reclaim=1" } else { "" });
        let outcome = session(&tunnel, &url, &token, &agent).await;
        tunnel.connected.store(false, Ordering::SeqCst);
        match outcome {
            Outcome::Closed(code) => {
                emit(json!({"tunnel": {"state": "closed", "code": code}}));
                if code == Some(CLOSE_REVOKED) {
                    tunnel.running.store(false, Ordering::SeqCst);
                    emit(json!({"tunnel": {"state": "revoked"}}));
                    return;
                }
                reclaim = code == Some(CLOSE_SUPERSEDED);
                if code.is_some() {
                    attempt = 0;
                }
            }
            Outcome::Removed => {
                // Removed while this connection was down (a redial, a suspend, a lost network),
                // so the close that tells an open connection never reached it.
                tunnel.running.store(false, Ordering::SeqCst);
                emit(json!({"tunnel": {"state": "revoked", "reason": "removed"}}));
                return;
            }
            Outcome::Idle => emit(json!({"tunnel": {"state": "idle-timeout"}})),
            Outcome::Parked => {
                emit(json!({"tunnel": {"state": "parked"}}));
                attempt = 0;
                continue;
            }
            Outcome::Kicked => {
                emit(json!({"tunnel": {"state": "redial-on-foreground"}}));
                attempt = 0;
                continue;
            }
            Outcome::Failed(err) => emit(json!({"tunnel": {"state": "dial-failed", "error": err}})),
        }
        let delay = BACKOFF_MS[attempt.min(BACKOFF_MS.len() - 1)];
        attempt += 1;
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
            _ = tunnel.kick.notified() => { attempt = 0; }
        }
    }
    emit(json!({"tunnel": {"state": "stopped"}}));
}

enum Outcome {
    Closed(Option<u16>),
    /// Nuphos no longer has this device.
    Removed,
    Idle,
    Kicked,
    Parked,
    Failed(String),
}

/// What this computer offers; `models` lets Nuphos list and switch Codex's models.
///
/// Codex is built into the runtime and is its only agent, so the inventory names it whether it
/// is signed in or not: Nuphos lists a host's never-signed-in agent only when the host names it
/// there (#6501), and Codex signs in from that row (#6621).
fn status(tunnel: &Tunnel) -> Value {
    let mut codex = json!({"cli": {"installed": true, "loggedIn": tunnel.logged_in.load(Ordering::SeqCst), "apiKey": false}, "version": crate::BUILD});
    if let Some(models) = crate::model_catalog() {
        codex["models"] = models;
    }
    let lifecycle = if tunnel.sleeping.load(Ordering::SeqCst) { "sleeping" } else { "active" };
    json!({"t": "status", "status": {
        "agents": {"codex": codex},
        "agentInventory": ["codex"],
        "lifecycle": lifecycle,
        "agentInstances": false, "agentReset": false, "localMetrics": false, "localExec": false,
        "localUpload": false, "localDownload": false, "localTerminal": false, "localCua": false,
        "localBrowser": false, "localBrowserView": false, "localAttachments": false, "fileImport": false
    }})
}

/// The handshake was refused because Nuphos does not have this device.
fn removed(err: &tokio_tungstenite::tungstenite::Error) -> bool {
    match err {
        tokio_tungstenite::tungstenite::Error::Http(response) => {
            response.status() == 404 && response.body().as_deref().is_some_and(crate::nuphos::device_not_found)
        }
        _ => false,
    }
}

async fn session(tunnel: &Arc<Tunnel>, url: &str, token: &str, agent: &Arc<Agent>) -> Outcome {
    let mut request = match url.into_client_request() {
        Ok(r) => r,
        Err(err) => return Outcome::Failed(err.to_string()),
    };
    let Ok(auth) = format!("Bearer {token}").parse() else { return Outcome::Failed("bad token".into()) };
    request.headers_mut().insert("Authorization", auth);
    request.headers_mut().insert("x-atlas-client", "nuphos-ios/runtime".parse().unwrap());
    let socket = match tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async(request)).await {
        Ok(Ok((socket, _))) => socket,
        Ok(Err(err)) if removed(&err) => return Outcome::Removed,
        Ok(Err(err)) => return Outcome::Failed(err.to_string()),
        Err(_) => return Outcome::Failed("connect timed out".into()),
    };
    let n = tunnel.connects.fetch_add(1, Ordering::SeqCst) + 1;
    tunnel.connected.store(true, Ordering::SeqCst);
    emit(json!({"tunnel": {"state": "connected", "connects": n}}));
    let (mut sink, mut stream) = socket.split();
    let (out, mut out_rx) = mpsc::unbounded_channel::<String>();
    let _ = out.send(status(tunnel).to_string());
    // Per tunnel stream: the sender into its ACP agent loop.
    let mut streams: HashMap<String, mpsc::UnboundedSender<String>> = HashMap::new();
    let mut idle = IDLE_MS;
    loop {
        tokio::select! {
            Some(text) = out_rx.recv() => {
                if sink.send(Message::Text(text.into())).await.is_err() {
                    return Outcome::Closed(None);
                }
            }
            _ = tunnel.resend.notified() => {
                // Sent straight to the socket so the app learns when it has left, e.g. before
                // iOS suspends it after the sleeping status.
                let frame = status(tunnel);
                let sent = sink.send(Message::Text(frame.to_string().into())).await.is_ok();
                emit(json!({"tunnel": {"statusSent": {"lifecycle": frame["status"]["lifecycle"], "ok": sent}}}));
                if !sent {
                    return Outcome::Closed(None);
                }
            }
            _ = tunnel.kick.notified() => {
                let _ = sink.close().await;
                return Outcome::Kicked;
            }
            _ = tunnel.park.notified() => {
                // A stale wake from an earlier sleep is ignored.
                if tunnel.parked.load(Ordering::SeqCst) {
                    let _ = sink.send(Message::Close(Some(tokio_tungstenite::tungstenite::protocol::CloseFrame {
                        code: tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode::Normal,
                        reason: "iPhone is going to sleep".into(),
                    }))).await;
                    let _ = sink.close().await;
                    return Outcome::Parked;
                }
            }
            next = tokio::time::timeout(Duration::from_millis(idle), stream.next()) => {
                let message = match next {
                    Err(_) => return Outcome::Idle,
                    Ok(None) => return Outcome::Closed(None),
                    Ok(Some(Err(err))) => return Outcome::Failed(err.to_string()),
                    Ok(Some(Ok(message))) => message,
                };
                let text = match message {
                    Message::Text(text) => text.to_string(),
                    Message::Close(frame) => return Outcome::Closed(frame.map(|f| u16::from(f.code))),
                    _ => continue,
                };
                let Ok(frame) = serde_json::from_str::<Value>(&text) else { continue };
                match frame["t"].as_str().unwrap_or_default() {
                    "ping" => {
                        idle = idle_for(&frame["every"]);
                        let _ = out.send(json!({"t": "pong"}).to_string());
                    }
                    "open" => {
                        let s = frame["s"].as_str().unwrap_or_default().to_string();
                        let purpose = frame["purpose"].as_str().unwrap_or_default().to_string();
                        emit(json!({"tunnel": {"open": purpose, "provider": frame["provider"]}}));
                        if purpose != "transport" && purpose != "control" {
                            let _ = out.send(json!({"t": "close", "s": s, "reason": "not available on iOS"}).to_string());
                            continue;
                        }
                        let (to_agent, from_tunnel) = mpsc::unbounded_channel::<String>();
                        let (agent_out, mut agent_rx) = mpsc::unbounded_channel::<String>();
                        streams.insert(s.clone(), to_agent);
                        let _ = out.send(json!({"t": "opened", "s": s}).to_string());
                        tokio::spawn(agent.clone().serve(from_tunnel, agent_out, purpose));
                        let out = out.clone();
                        tokio::spawn(async move {
                            while let Some(d) = agent_rx.recv().await {
                                if out.send(json!({"t": "data", "s": s, "d": d}).to_string()).is_err() {
                                    break;
                                }
                            }
                        });
                    }
                    "data" => {
                        if let (Some(s), Some(d)) = (frame["s"].as_str(), frame["d"].as_str()) {
                            if let Some(tx) = streams.get(s) {
                                let _ = tx.send(d.to_string());
                            }
                        }
                    }
                    "close" => {
                        if let Some(s) = frame["s"].as_str() {
                            streams.remove(s);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio_tungstenite::tungstenite::Error;
    use tokio_tungstenite::tungstenite::http::Response;

    use super::*;

    fn refused(status: u16, body: &str) -> Error {
        Error::Http(Response::builder().status(status).body(Some(body.as_bytes().to_vec())).unwrap().into())
    }

    #[test]
    fn only_a_device_nuphos_does_not_have_counts_as_removed() {
        assert!(removed(&refused(404, r#"{"error":{"code":"device_not_found"}}"#)));
        assert!(!removed(&refused(404, r#"{"error":{"code":"not_found"}}"#)));
        assert!(!removed(&refused(404, "")));
        assert!(!removed(&refused(503, r#"{"error":{"code":"device_not_found"}}"#)));
        assert!(!removed(&Error::ConnectionClosed));
    }

    #[test]
    fn the_status_names_codex_in_the_inventory_signed_in_or_not() {
        // Without it Nuphos hides a Codex that was never signed in, and there is no row to sign in from.
        let tunnel = Tunnel::new();
        for logged_in in [false, true] {
            tunnel.logged_in.store(logged_in, Ordering::SeqCst);
            let report = status(&tunnel);

            assert_eq!(report["status"]["agentInventory"], json!(["codex"]));
            assert_eq!(report["status"]["agents"]["codex"]["cli"]["loggedIn"], json!(logged_in));
        }
    }
}
