//! Answering the server's `reauth_required`: sensitive actions need a
//! two-factor check from the last few minutes.

use std::future::Future;
use std::io::{IsTerminal, Write};

use anyhow::{bail, Result};

use crate::api::{Api, ApiError};

/// Runs `action`. When the server asks for a recent check, takes a code from
/// the terminal, records the check and runs `action` once more.
pub async fn step_up<T, F>(api: &Api, action: impl Fn() -> F) -> Result<T>
where
    F: Future<Output = Result<T, ApiError>>,
{
    retry_with_code(api, std::io::stdin().is_terminal().then_some(ask_code), action).await
}

fn ask_code() -> std::io::Result<String> {
    eprint!("Code from your authenticator app (or a recovery code): ");
    std::io::stderr().flush()?;
    let mut code = String::new();
    std::io::stdin().read_line(&mut code)?;
    Ok(code.trim().to_string())
}

/// `ask` is `None` where nobody can type a code.
async fn retry_with_code<T, F>(
    api: &Api,
    ask: Option<impl FnMut() -> std::io::Result<String>>,
    action: impl Fn() -> F,
) -> Result<T>
where
    F: Future<Output = Result<T, ApiError>>,
{
    let refused = match action().await {
        Err(e) if e.code.as_deref() == Some("reauth_required") => e,
        other => return Ok(other?),
    };
    let Some(mut ask) = ask else { return Err(refused.into()) };
    for _ in 0..3 {
        match api.reauth(&ask()?).await {
            Ok(()) => return Ok(action().await?),
            Err(e) if e.code.as_deref() == Some("invalid_mfa_code") => {
                eprintln!("{}", crate::render::clean(&e.message))
            }
            Err(e) => return Err(e.into()),
        }
    }
    bail!("Too many wrong codes. Run the command again to retry.")
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    /// A server that gives one canned answer per request, and the requests it got.
    pub(crate) async fn server(answers: Vec<(u16, &'static str)>) -> (Api, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = Api::new(format!("http://{}", listener.local_addr().unwrap()), "token".into());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        tokio::spawn(async move {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0u8; 8192];
                let mut got = String::new();
                // Headers and a short body can arrive apart.
                loop {
                    let n = stream.read(&mut buffer).await.unwrap();
                    got.push_str(&String::from_utf8_lossy(&buffer[..n]));
                    let Some((head, sent)) = got.split_once("\r\n\r\n") else { continue };
                    let length = head
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(str::to_string))
                        .map_or(0, |l| l.trim().parse::<usize>().unwrap());
                    if sent.len() >= length {
                        break;
                    }
                }
                let line = got.lines().next().unwrap().trim_end_matches(" HTTP/1.1");
                let sent = got.split_once("\r\n\r\n").unwrap().1;
                seen.lock().unwrap().push(format!("{line} {sent}").trim_end().to_string());
                let response = format!(
                    "HTTP/1.1 {status} x\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        (api, requests)
    }

    const REFUSED: (u16, &str) = (403, r#"{"error":{"code":"reauth_required","message":"Enter a code."}}"#);
    const WRONG_CODE: (u16, &str) = (401, r#"{"error":{"code":"invalid_mfa_code","message":"Wrong code."}}"#);

    #[tokio::test]
    async fn asks_for_the_code_and_repeats_the_request() {
        let (api, requests) =
            server(vec![REFUSED, WRONG_CODE, (204, ""), (200, r#"{"device":{"state":"enrolled"}}"#)]).await;
        let mut codes = ["000000", "123456"].into_iter();
        let ask = move || Ok(codes.next().unwrap().to_string());

        let approved = retry_with_code(&api, Some(ask), || api.vault_approve_device("d1")).await.unwrap();

        assert_eq!(approved["state"], "enrolled");
        assert_eq!(
            *requests.lock().unwrap(),
            [
                "POST /vault/devices/d1/approve",
                r#"POST /auth/mfa/reauth {"code":"000000"}"#,
                r#"POST /auth/mfa/reauth {"code":"123456"}"#,
                "POST /vault/devices/d1/approve",
            ]
        );
    }

    #[tokio::test]
    async fn says_what_to_do_where_nobody_can_type() {
        let (api, requests) = server(vec![REFUSED]).await;
        let ask: Option<fn() -> std::io::Result<String>> = None;

        let error = retry_with_code(&api, ask, || api.vault_approve_device("d1")).await.unwrap_err();

        assert!(error.to_string().contains("Run it in a terminal"), "{error}");
        assert_eq!(requests.lock().unwrap().len(), 1);
    }
}
