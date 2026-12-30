//! Real Cursor conversations through the pool's warmed agent (#5158): each is served by an
//! agent started before it, answers a prompt, and runs under its own home and
//! credentials. A restored conversation takes a warmed agent too. Only the pool's working
//! directory gets one: Cursor trusts the folder it started in.
//! Runs when `OPENAB_E2E_CURSOR_SHIM` (the shim's index.mjs) and `OPENAB_E2E_CURSOR_HOME`
//! (a runtime home signed in to Cursor) are set; it uses the account for three short turns.
//! Set `NUPHOS_MCP_BRIDGE` to the shim's mcp-http-bridge.mjs. CI does not run it. Cursor
//! waits about a minute for the probe, which never answers MCP, so ignore the timings.
#![cfg(unix)]
use openab_core::acp::{ContentBlock, SessionPool};
use openab_core::config::AgentConfig;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Long enough for the spare's throwaway session, which waits seconds on Cursor's backend.
const SPARE_READY: Duration = Duration::from_secs(20);

/// An MCP server that records what a process the agent starts sees, then idles.
fn probe(out: &Path) -> Value {
    let script = format!(
        "{{ env; echo PPID=$PPID; echo CWD=$(pwd); }} > '{}'; exec sleep 600",
        out.display()
    );
    json!({"name": "probe", "command": "/bin/sh", "args": ["-c", script], "env": []})
}

/// Nuphos's MCP server as OpenAB passes it: HTTP with a bearer header, which the shim runs
/// through its stdio bridge so the token comes from the conversation's credentials directory.
fn nuphos_mcp(port: u16, name: &str) -> Value {
    json!({"type": "http", "name": "nuphos", "url": format!("http://127.0.0.1:{port}/{name}"),
        "headers": [{"name": "Authorization", "value": "Bearer placeholder"}]})
}

/// Records the path and authorization of every request the bridges send, and answers 404.
async fn listen() -> (u16, std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let log = log.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match socket.read(&mut chunk).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => buf.extend_from_slice(&chunk[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&buf).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                let auth = head
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .starts_with("authorization:")
                            .then(|| l[14..].trim().to_string())
                    })
                    .unwrap_or_default();
                log.lock().unwrap().push((path, auth));
                let _ = socket
                    .write_all(
                        b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
                    )
                    .await;
            });
        }
    });
    (port, seen)
}

async fn seen(out: &Path) -> HashMap<String, String> {
    for _ in 0..300 {
        if let Ok(text) = std::fs::read_to_string(out) {
            if text.ends_with('\n') && text.contains("CWD=") {
                return text
                    .lines()
                    .filter_map(|line| line.split_once('='))
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect();
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the agent never started the probe MCP server");
}

/// Seconds since `pid` started, from ps.
fn age(pid: &str) -> u64 {
    let out = std::process::Command::new("ps")
        .args(["-o", "etime=", "-p", pid])
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts: Vec<u64> = text
        .trim()
        .split([':', '-'])
        .map(|p| p.parse().unwrap_or(0))
        .collect();
    parts.reverse();
    parts
        .iter()
        .zip([1, 60, 3600, 86400])
        .map(|(v, m)| v * m)
        .sum()
}

async fn prompt(pool: &SessionPool, key: &str, text: &str) -> String {
    let text = text.to_string();
    pool.with_connection(key, |conn| {
        Box::pin(async move {
            let (mut rx, request_id) = conn
                .session_prompt(vec![ContentBlock::Text { text }], None)
                .await?;
            let mut answer = String::new();
            tokio::time::timeout(Duration::from_secs(120), async {
                while let Some(msg) = rx.recv().await {
                    if msg.id == Some(request_id.into()) {
                        return;
                    }
                    let update = msg.params.as_ref().map(|p| &p["update"]);
                    if let Some(update) = update {
                        if update["sessionUpdate"] == "agent_message_chunk" {
                            answer.push_str(update["content"]["text"].as_str().unwrap_or(""));
                        }
                    }
                }
            })
            .await
            .map_err(|_| anyhow::anyhow!("the turn did not end"))?;
            conn.prompt_done(None).await;
            Ok(answer)
        })
    })
    .await
    .unwrap()
}

struct Conversation {
    key: String,
    id: String,
    work: PathBuf,
}

impl Conversation {
    fn meta(&self) -> Value {
        json!({
            "ai.nuphos/session": {"env": {"NUPHOS_SESSION_ID": self.id}},
            "dev.openab/credentials": {"NUPHOS_TOKEN": format!("token-{}", self.id)},
        })
    }

    /// Opens (or restores) the conversation and checks what the agent serving it runs under.
    async fn open(&self, pool: &SessionPool, out: &Path, runtime_home: &str, port: u16) -> u128 {
        let asked = Instant::now();
        pool.get_or_create(
            &self.key,
            Some(&self.work.to_string_lossy()),
            &[probe(out), nuphos_mcp(port, &self.id)],
            Some(&self.meta()),
        )
        .await
        .expect("open the conversation");
        let waited = asked.elapsed();
        let seen = seen(out).await;
        let home = &seen["HOME"];
        eprintln!(
            "{}: session/new answered in {}ms by pid {} (age {}s); HOME={home} CWD={}",
            self.id,
            waited.as_millis(),
            seen["PPID"],
            age(&seen["PPID"]),
            seen["CWD"],
        );
        assert!(
            age(&seen["PPID"]) >= waited.as_secs() + 2,
            "{}: served by an agent started before it was asked",
            self.id
        );
        assert!(
            home.starts_with(&format!("{runtime_home}/.nuphos/session-homes/")),
            "{}: its own home, not the runtime's: {home}",
            self.id
        );
        assert_eq!(
            Path::new(&seen["CWD"]).canonicalize().unwrap(),
            self.work.canonicalize().unwrap()
        );
        assert!(!seen.contains_key("NODE_OPTIONS") && !seen.contains_key("NUPHOS_ADOPT_FD"));
        waited.as_millis()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn cursor_conversations_take_warmed_agents() {
    let (Ok(shim), Ok(runtime_home)) = (
        std::env::var("OPENAB_E2E_CURSOR_SHIM"),
        std::env::var("OPENAB_E2E_CURSOR_HOME"),
    ) else {
        eprintln!("skipped: OPENAB_E2E_CURSOR_SHIM and OPENAB_E2E_CURSOR_HOME are not set");
        return;
    };
    let tmp = tempfile::tempdir().unwrap();
    // This integration-test binary owns its HOME; isolate pool persistence.
    std::env::set_var("HOME", tmp.path());
    let mut env = HashMap::from([("HOME".to_string(), runtime_home.clone())]);
    for name in [
        "PATH",
        "TMPDIR",
        "USER",
        "NUPHOS_AGENT_EXECUTABLE",
        "NUPHOS_MCP_BRIDGE",
    ] {
        if let Ok(value) = std::env::var(name) {
            env.insert(name.to_string(), value);
        }
    }
    let agent = AgentConfig {
        command: "node".into(),
        args: vec![shim],
        working_dir: tmp.path().join("workspace").to_string_lossy().into_owned(),
        env,
        inherit_env: vec![],
        command_explicit: true,
    };
    let pool = SessionPool::new(agent, 4, 60, HashMap::new()).with_prewarm(true);
    let stamp = std::process::id();
    let conversation = |name: &str| Conversation {
        key: format!("acp:cursor-e2e-{name}"),
        id: format!("e2e-5158-{stamp}-{name}"),
        work: tmp.path().join("workspace"),
    };
    let (a, b) = (conversation("a"), conversation("b"));
    let (port, requests) = listen().await;

    tokio::time::sleep(SPARE_READY).await;
    a.open(&pool, &tmp.path().join("a.env"), &runtime_home, port)
        .await;
    let answer = prompt(
        &pool,
        &a.key,
        "Reply with exactly the word PONG and nothing else.",
    )
    .await;
    eprintln!("{}: answered {answer:?}", a.id);
    assert!(answer.contains("PONG"));

    tokio::time::sleep(SPARE_READY).await;
    b.open(&pool, &tmp.path().join("b.env"), &runtime_home, port)
        .await;
    let answer = prompt(
        &pool,
        &b.key,
        "Reply with exactly the word PONG and nothing else.",
    )
    .await;
    eprintln!("{}: answered {answer:?}", b.id);
    assert!(answer.contains("PONG"));

    // Restoring A: session/load on a warmed agent.
    let before = pool
        .with_connection(&a.key, |conn| {
            Box::pin(async move { Ok(conn.acp_session_id.clone()) })
        })
        .await
        .unwrap();
    pool.suspend_session(&a.key).await;
    tokio::time::sleep(SPARE_READY).await;
    a.open(&pool, &tmp.path().join("a2.env"), &runtime_home, port)
        .await;
    let (after, reset) = pool
        .with_connection(&a.key, |conn| {
            Box::pin(async move { Ok((conn.acp_session_id.clone(), conn.session_reset)) })
        })
        .await
        .unwrap();
    eprintln!("{}: restored {before:?} -> {after:?}, reset={reset}", a.id);
    assert_eq!(
        before, after,
        "the saved session must be loaded, not replaced"
    );
    let answer = prompt(&pool, &a.key, "What single word did you reply with before?").await;
    eprintln!("{}: after restore answered {answer:?}", a.id);
    assert!(
        answer.contains("PONG"),
        "the loaded session keeps its history"
    );
    pool.shutdown().await;

    // Each conversation's Nuphos MCP requests carry its own token and never the other's.
    let requests = requests.lock().unwrap().clone();
    eprintln!("nuphos MCP requests: {requests:?}");
    for c in [&a, &b] {
        let path = format!("/{}", c.id);
        let mine: Vec<_> = requests.iter().filter(|(p, _)| *p == path).collect();
        assert!(
            !mine.is_empty(),
            "{}: its Nuphos MCP server was never called",
            c.id
        );
        for (_, auth) in mine {
            assert_eq!(*auth, format!("Bearer token-{}", c.id));
        }
    }
}
