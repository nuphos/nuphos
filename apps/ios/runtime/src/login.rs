//! Nuphos's runtime sign-in (`_openab/runtime/login*`) on the phone.
//!
//! Nuphos drives an agent's sign-in over a tunnel `control` stream, the same way it does for
//! the Desktop runtime: `_openab/runtime/login {attemptId}` starts it and answers at once, then
//! `_openab/runtime/login/frame {attemptId, frame}` notifications carry the device code, the
//! verdict and finally `{type: "exited", exitCode}`. On the phone, Codex's app-server does the
//! ChatGPT device-code sign-in itself (`account/login/start`), so this maps one onto the other.
//! The credential stays with Codex; the frames carry only the code and the verdict.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::OnceLock;

use anyhow::Result;
use anyhow::anyhow;
use serde_json::Value;
use serde_json::json;
use tokio::sync::mpsc;

use crate::emit;

type Out = mpsc::UnboundedSender<String>;

/// attemptId → Codex loginId, for cancel.
fn attempts() -> &'static Mutex<HashMap<String, String>> {
    static A: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    A.get_or_init(Default::default)
}

fn notify(out: &Out, attempt: &str, frame: Value) {
    let _ = out.send(json!({"jsonrpc": "2.0", "method": "_openab/runtime/login/frame", "params": {"attemptId": attempt, "frame": frame}}).to_string());
}

/// The `device` frame for Codex's `account/login/start` answer, and its loginId.
pub(crate) fn device_frame(started: &Value) -> Result<(String, Value)> {
    let login = started["loginId"].as_str().ok_or_else(|| anyhow!("no loginId"))?;
    let uri = started["verificationUrl"].as_str().ok_or_else(|| anyhow!("no verificationUrl"))?;
    let code = started["userCode"].as_str().ok_or_else(|| anyhow!("no userCode"))?;
    Ok((login.to_string(), json!({"type": "device", "verificationUri": uri, "userCode": code})))
}

/// The closing frames for Codex's `account/login/completed`: the verdict, then `exited`.
pub(crate) fn finish_frames(completed: &Value) -> Vec<Value> {
    if completed["success"].as_bool() == Some(true) {
        vec![json!({"type": "authenticated"}), json!({"type": "exited", "exitCode": 0})]
    } else {
        // Nuphos shows its own fixed text for an error frame; Codex's message stays on the phone.
        vec![json!({"type": "error"}), json!({"type": "exited", "exitCode": 1})]
    }
}

/// `_openab/runtime/login`: starts the device-code sign-in and answers once it runs. The rest
/// arrives as frames; a failure to start is an `error` and a non-zero `exited`.
pub(crate) async fn start(params: &Value, out: &Out) -> Result<Value> {
    let attempt = params["attemptId"].as_str().ok_or_else(|| anyhow!("attemptId required"))?.to_string();
    let codex = crate::ensure_codex().await?;
    let mut events = codex.events.subscribe();
    let started = codex.request("account/login/start", json!({"type": "chatgptDeviceCode"})).await;
    let (login, device) = match started.and_then(|s| device_frame(&s)) {
        Ok(v) => v,
        Err(err) => {
            emit(json!({"runtimeLogin": {"attemptId": attempt, "error": err.to_string()}}));
            for f in finish_frames(&json!({"success": false})) {
                notify(out, &attempt, f);
            }
            return Ok(json!({}));
        }
    };
    attempts().lock().unwrap().insert(attempt.clone(), login.clone());
    emit(json!({"runtimeLogin": {"attemptId": attempt, "state": "device"}}));
    notify(out, &attempt, device);
    let out = out.clone();
    tokio::spawn(async move {
        let completed = loop {
            match events.recv().await {
                Ok(ev) if ev["method"] == "account/login/completed"
                    && ev["params"]["loginId"].as_str().is_none_or(|id| id == login) => break ev["params"].clone(),
                Ok(ev) if ev["method"] != crate::codex::CLOSED => continue,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Ok(_) | Err(_) => break json!({"success": false}),
            }
        };
        attempts().lock().unwrap().remove(&attempt);
        emit(json!({"runtimeLogin": {"attemptId": attempt, "success": completed["success"]}}));
        for f in finish_frames(&completed) {
            notify(&out, &attempt, f);
        }
        let logged_in = crate::chatgpt_logged_in(&codex).await;
        crate::publish_login(&codex, logged_in).await;
    });
    Ok(json!({}))
}

/// `_openab/runtime/login/cancel`: Codex ends the sign-in and reports it as completed (failed).
pub(crate) async fn cancel(params: &Value) -> Result<Value> {
    let attempt = params["attemptId"].as_str().unwrap_or_default();
    let login = attempts().lock().unwrap().get(attempt).cloned();
    if let Some(login) = login {
        let codex = crate::ensure_codex().await?;
        let r = codex.request("account/login/cancel", json!({"loginId": login})).await?;
        emit(json!({"runtimeLogin": {"attemptId": attempt, "cancel": r["status"]}}));
    }
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_frame_carries_only_the_code() {
        let (login, f) = device_frame(&json!({"type": "chatgptDeviceCode", "loginId": "l1",
            "verificationUrl": "https://auth.openai.com/codex/device", "userCode": "ABCD-1234"})).unwrap();
        assert_eq!(login, "l1");
        assert_eq!(f, json!({"type": "device", "verificationUri": "https://auth.openai.com/codex/device", "userCode": "ABCD-1234"}));
        assert!(device_frame(&json!({"loginId": "l1"})).is_err());
    }

    #[test]
    fn finish_frames_end_with_exited() {
        assert_eq!(finish_frames(&json!({"success": true})),
            vec![json!({"type": "authenticated"}), json!({"type": "exited", "exitCode": 0})]);
        assert_eq!(finish_frames(&json!({"success": false, "error": "denied"})),
            vec![json!({"type": "error"}), json!({"type": "exited", "exitCode": 1})]);
    }
}
