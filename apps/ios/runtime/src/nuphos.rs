//! Nuphos account and device API: the signed-in user, device registration, removal, and
//! revoking a sign-in.

use std::time::Duration;

use anyhow::Result;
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

pub async fn me(api: &str, token: &str) -> Result<Value> {
    Ok(http().get(format!("{api}/auth/me")).bearer_auth(token).send().await?.error_for_status()?.json().await?)
}

pub async fn register(api: &str, token: &str, device_id: &str, label: &str, model: &str) -> Result<()> {
    let response = http()
        .put(format!("{api}/agent/devices"))
        .bearer_auth(token)
        .header("x-atlas-client", "nuphos-ios/runtime")
        .json(&json!({"deviceId": device_id, "label": label, "platform": "ios", "model": model, "allowLocalExec": false}))
        .send()
        .await?;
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
