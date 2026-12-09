//! Exercise both independent cleanup paths with actual ACP subprocesses.
use openab_core::acp::{ContentBlock, SessionPool};
use openab_core::config::AgentConfig;
use serde_json::Value;
use std::collections::HashMap;

const AGENT: &str = r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path

def send(**fields):
    print(json.dumps({"jsonrpc": "2.0", **fields}), flush=True)

for line in sys.stdin:
    req = json.loads(line)
    method = req.get("method")
    if method == "initialize":
        send(id=req["id"], result={"agentCapabilities": {"loadSession": True}})
    elif method == "session/new":
        sid = "test_" + str(os.getpid())
        Path(sid).write_text("[]")
        send(id=req["id"], result={"sessionId": sid})
    elif method == "session/load":
        sid = req["params"]["sessionId"]
        assert Path(sid).is_file()
        send(id=req["id"], result={})
    elif method == "session/prompt":
        command = req["params"]["prompt"][0]["text"]
        if command == "stream":
            send(method="session/update", params={"sessionId": sid, "update": {
                "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working"}}})
            continue
        if command == "permission":
            send(id=1000, method="session/request_permission", params={"sessionId": sid, "options": []})
            continue
        if command == "tool":
            send(method="session/update", params={"sessionId": sid, "update": {
                "sessionUpdate": "tool_call", "toolCallId": "work", "status": "in_progress"}})
        if command == "background":
            send(method="session/update", params={"sessionId": sid, "update": {
                "sessionUpdate": "async_task_spawned", "asyncTaskId": "job"}})
        history = json.loads(Path(sid).read_text()) + [command]
        Path(sid).write_text(json.dumps(history))
        send(id=req["id"], result={"stopReason": "end_turn", "history": history})
"#;

async fn prompt(pool: &SessionPool, key: &str, text: &'static str) -> Option<Value> {
    pool.with_connection(key, |conn| {
        Box::pin(async move {
            let (mut frames, id) = conn
                .session_prompt(vec![ContentBlock::Text { text: text.into() }], None)
                .await?;
            while let Some(frame) = frames.recv().await {
                if frame.method.as_deref() == Some("session/request_permission") {
                    conn.activity_handle().begin_prompt_permission_wait();
                    return Ok(None);
                }
                if text == "stream" && frame.method.as_deref() == Some("session/update") {
                    return Ok(None);
                }
                if frame.method.is_none() && frame.id == Some(id.into()) {
                    conn.prompt_done(None).await;
                    return Ok(frame.result);
                }
            }
            panic!("worker exited before returning its reply")
        })
    })
    .await
    .unwrap()
}

async fn worker(pool: &SessionPool, key: &str) -> Option<(String, i32)> {
    pool.with_connection(key, |conn| {
        Box::pin(async move {
            Ok((
                conn.acp_session_id.clone().unwrap(),
                conn.child_pgid().unwrap(),
            ))
        })
    })
    .await
    .ok()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_pressure_protects_live_work_and_resumes_conversation_on_next_prompt() {
    tokio::time::timeout(std::time::Duration::from_secs(40), verify_cleanup())
        .await
        .expect("worker scenario timed out");
}

async fn verify_cleanup() {
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("HOME", tmp.path());
    let script = tmp.path().join("agent.py");
    std::fs::write(&script, AGENT).unwrap();
    let config = AgentConfig {
        command: "python3".into(),
        args: vec![script.to_string_lossy().into_owned()],
        working_dir: tmp.path().to_string_lossy().into_owned(),
        env: HashMap::new(),
        inherit_env: vec![],
        command_explicit: true,
    };
    let pool = SessionPool::new(config, 8, 60, HashMap::new());
    let protected = [
        "acp:relay",
        "acp:await",
        "acp:stream",
        "acp:permission",
        "acp:tool",
        "acp:background",
    ];
    for key in protected.into_iter().chain(["acp:idle", "acp:newer"]) {
        pool.get_or_create(key, None, &[], None).await.unwrap();
    }
    pool.with_connection("acp:relay", |conn| {
        Box::pin(async move {
            conn.activity_handle().mark_agent_relay();
            Ok(())
        })
    })
    .await
    .unwrap();
    pool.with_connection("acp:await", |conn| {
        Box::pin(async move {
            conn.activity_handle().begin_agent_permission_wait();
            Ok(())
        })
    })
    .await
    .unwrap();
    assert!(prompt(&pool, "acp:stream", "stream").await.is_none());
    assert!(prompt(&pool, "acp:permission", "permission")
        .await
        .is_none());
    for (key, command) in [
        ("acp:tool", "tool"),
        ("acp:background", "background"),
        ("acp:idle", "one"),
        ("acp:newer", "two"),
    ] {
        assert!(prompt(&pool, key, command).await.is_some());
    }

    let original = worker(&pool, "acp:idle").await.unwrap();
    let mut protected_workers = Vec::new();
    for key in protected {
        protected_workers.push((key, worker(&pool, key).await.unwrap()));
    }

    for available in [21, 20] {
        let sample = format!("MemTotal: 100 kB\nMemAvailable: {available} kB");
        pool.reclaim_under_host_memory_pressure(&sample, 80).await;
        assert_eq!(worker(&pool, "acp:idle").await.as_ref(), Some(&original));
    }
    let high = "MemTotal: 100 kB\nMemAvailable: 19 kB";
    pool.reclaim_under_host_memory_pressure(high, 80).await;
    assert!(worker(&pool, "acp:idle").await.is_none());
    assert!(worker(&pool, "acp:newer").await.is_some());
    pool.reclaim_under_host_memory_pressure(high, 80).await;
    assert!(worker(&pool, "acp:newer").await.is_none());
    pool.reclaim_under_host_memory_pressure(high, 80).await;
    for (key, expected) in protected_workers {
        assert_eq!(worker(&pool, key).await.as_ref(), Some(&expected), "{key}");
    }

    assert!(!pool
        .get_or_create("acp:idle", None, &[], None)
        .await
        .unwrap());
    let (restored_id, restored_pid) = worker(&pool, "acp:idle").await.unwrap();
    assert_eq!(restored_id, original.0);
    assert_ne!(restored_pid, original.1);
    let next = prompt(&pool, "acp:idle", "follow-up").await.unwrap();
    assert_eq!(next["history"], serde_json::json!(["one", "follow-up"]));

    // The normal timer is independent of host pressure. A zero cutoff makes
    // the restored idle worker eligible for this test.
    pool.cleanup_idle(0).await;
    assert!(worker(&pool, "acp:idle").await.is_none());
    assert!(worker(&pool, "acp:relay").await.is_some());
    assert!(worker(&pool, "acp:await").await.is_some());
}
