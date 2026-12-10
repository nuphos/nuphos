//! Nuphos account and device API: the signed-in user, device registration, removal, and
//! revoking a sign-in.

use std::time::Duration;

use anyhow::Result;
use anyhow::anyhow;
use anyhow::bail;
use serde_json::Value;
use serde_json::json;

pub fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .use_native_tls()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("nuphos-ios-runtime/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("http client")
}

/// How long `start` may spend on the account check and the device registration together. Commands
/// run in order, so a `start` stuck on a slow network would otherwise hold back a `suspend` sent
/// while iOS is about to freeze the app.
pub const SIGN_IN_LIMIT: Duration = Duration::from_secs(8);

/// Nuphos turned the sign-in down (HTTP 401 or 403): trying again with the same session won't help.
#[derive(Debug)]
pub struct SignInRejected(pub u16);

impl std::fmt::Display for SignInRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Nuphos rejected the sign-in (HTTP {})", self.0)
    }
}

impl std::error::Error for SignInRejected {}

fn rejected(status: reqwest::StatusCode) -> Option<SignInRejected> {
    matches!(status.as_u16(), 401 | 403).then(|| SignInRejected(status.as_u16()))
}

/// The signed-in user, then this device registered under them, both within `limit`.
pub async fn sign_in_device(
    api: &str,
    token: &str,
    device_id: &str,
    label: &str,
    model: &str,
    limit: Duration,
) -> Result<Value> {
    tokio::time::timeout(limit, async {
        let me = me(api, token).await?;
        register(api, token, device_id, label, model).await?;
        Ok(me)
    })
    .await
    .map_err(|_| anyhow!("Nuphos did not answer within {} s", limit.as_secs()))?
}

pub async fn me(api: &str, token: &str) -> Result<Value> {
    let response = http().get(format!("{api}/auth/me")).bearer_auth(token).send().await?;
    if let Some(err) = rejected(response.status()) {
        return Err(err.into());
    }
    Ok(response.error_for_status()?.json().await?)
}

pub async fn register(api: &str, token: &str, device_id: &str, label: &str, model: &str) -> Result<()> {
    let response = http()
        .put(format!("{api}/agent/devices"))
        .bearer_auth(token)
        .header("x-atlas-client", "nuphos-ios/runtime")
        .json(&json!({"deviceId": device_id, "label": label, "platform": "ios", "model": model, "allowLocalExec": false}))
        .send()
        .await?;
    if let Some(err) = rejected(response.status()) {
        return Err(err.into());
    }
    if !response.status().is_success() {
        bail!("device registration returned HTTP {}", response.status());
    }
    Ok(())
}

pub async fn delete_device(api: &str, token: &str, device_id: &str) -> Result<u16> {
    let r = http().delete(format!("{api}/agent/devices/{device_id}")).bearer_auth(token).send().await?;
    Ok(r.status().as_u16())
}

pub async fn revoke(api: &str, token: &str, cli_token_id: &str) -> Result<u16> {
    let r = http().delete(format!("{api}/auth/cli-tokens/{cli_token_id}")).bearer_auth(token).send().await?;
    Ok(r.status().as_u16())
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use tokio::io::AsyncReadExt;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    use super::*;

    /// A local Nuphos that answers `/auth/me` and `/agent/devices` with the given status lines, or
    /// accepts the connection and never answers when the status is `None`.
    async fn fake_nuphos(me: Option<&'static str>, devices: Option<&'static str>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buf = vec![0; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let request = String::from_utf8_lossy(&buf[..n]).to_string();
                    let status = if request.contains("/auth/me") { me } else { devices };
                    let Some(status) = status else {
                        tokio::time::sleep(Duration::from_secs(60)).await;
                        return;
                    };
                    let body = r#"{"user":{"id":"u1"}}"#;
                    let reply = format!(
                        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(reply.as_bytes()).await;
                });
            }
        });
        api
    }

    #[tokio::test]
    async fn a_nuphos_that_never_answers_gives_up_within_the_limit() {
        let api = fake_nuphos(None, None).await;
        let started = Instant::now();
        let err = sign_in_device(&api, "t", "d", "iPhone", "iPhone", Duration::from_millis(300)).await.unwrap_err();
        assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
        assert!(err.to_string().contains("did not answer"), "{err:#}");
    }

    #[tokio::test]
    async fn a_slow_registration_counts_toward_the_same_limit() {
        let api = fake_nuphos(Some("200 OK"), None).await;
        let started = Instant::now();
        sign_in_device(&api, "t", "d", "iPhone", "iPhone", Duration::from_millis(300)).await.unwrap_err();
        assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
    }

    #[tokio::test]
    async fn a_rejected_session_is_told_apart_from_other_failures() {
        for (me, devices, auth) in [
            (Some("401 Unauthorized"), Some("200 OK"), Some(401)),
            (Some("200 OK"), Some("403 Forbidden"), Some(403)),
            (Some("503 Service Unavailable"), Some("200 OK"), None),
            (Some("200 OK"), Some("500 Internal Server Error"), None),
        ] {
            let api = fake_nuphos(me, devices).await;
            let err = sign_in_device(&api, "t", "d", "iPhone", "iPhone", SIGN_IN_LIMIT).await.unwrap_err();
            assert_eq!(err.downcast_ref::<SignInRejected>().map(|e| e.0), auth, "{me:?} {devices:?}: {err:#}");
        }
    }

    #[tokio::test]
    async fn a_good_sign_in_returns_the_user() {
        let api = fake_nuphos(Some("200 OK"), Some("200 OK")).await;
        let me = sign_in_device(&api, "t", "d", "iPhone", "iPhone", SIGN_IN_LIMIT).await.unwrap();
        assert_eq!(me["user"]["id"], "u1");
    }
}
