#![cfg(target_os = "linux")]
//! Ending a session for good (`session/close`) must end an agent that is still
//! working: it ignores `session/cancel`, so waiting for its turn to finish
//! leaves its process, and the processes it started, running.

use openab_core::acp::SessionPool;
use openab_core::config::AgentConfig;
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

const AGENT: &str = r##"#!/bin/sh
# The agent's tool: a process in its group that outlives a polite cancel.
sleep 300 &
printf '%s' "$!" > "$AGENT_DIR/tool.pid"
printf '%s' "$$" > "$AGENT_DIR/agent.pid"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"agentInfo":{"name":"fake","version":"0"},"agentCapabilities":{}}}\n' "$id"
      ;;
    *'"session/new"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"sess_fake_%s"}}\n' "$id" "$$"
      ;;
  esac
done
"##;

fn alive(pidfile: &Path) -> bool {
    let pid = std::fs::read_to_string(pidfile).expect("pid file");
    // A zombie is gone: its state in /proc is Z.
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
        !stat
            .rsplit(')')
            .next()
            .unwrap_or_default()
            .trim_start()
            .starts_with('Z')
    })
}

async fn ended(agent: &Path, tool: &Path, within: Duration) -> bool {
    let deadline = std::time::Instant::now() + within;
    while alive(agent) || alive(tool) {
        if std::time::Instant::now() > deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    true
}

async fn pool_with_session(tmp: &Path, hung_secs: u64) -> std::sync::Arc<SessionPool> {
    let script = tmp.join("agent.sh");
    std::fs::write(&script, AGENT).expect("write fake agent");
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("make fake agent executable");
    }
    let config = AgentConfig {
        command: script.to_string_lossy().into_owned(),
        args: vec![],
        working_dir: tmp.to_string_lossy().into_owned(),
        env: HashMap::from([
            ("AGENT_DIR".to_string(), tmp.to_string_lossy().into_owned()),
            ("HOME".to_string(), tmp.to_string_lossy().into_owned()),
        ]),
        inherit_env: vec![],
        command_explicit: true,
    };
    let pool = std::sync::Arc::new(SessionPool::new(config, 1, hung_secs, HashMap::new()));

    pool.get_or_create("acp:session", None, &[], None)
        .await
        .expect("create session");
    tokio::time::sleep(Duration::from_millis(300)).await;

    pool
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resetting_a_working_session_ends_the_agent_and_its_tools() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let pool = pool_with_session(tmp.path(), 60).await;
    // A turn in flight: the connection stays in use for as long as the agent works.
    let turn = {
        let pool = pool.clone();
        tokio::spawn(async move {
            pool.with_connection("acp:session", |_| {
                Box::pin(async {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    Ok(())
                })
            })
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (agent, tool) = (tmp.path().join("agent.pid"), tmp.path().join("tool.pid"));

    assert!(alive(&agent) && alive(&tool), "the agent is working");
    pool.reset_session("acp:session").await.expect("reset");

    assert!(
        ended(&agent, &tool, Duration::from_secs(20)).await,
        "the agent and the process it started must end with the session"
    );
    turn.abort();
}

/// An idle session is ended by dropping its connection, with no kill left to fire later.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resetting_an_idle_session_ends_the_agent_at_once() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let pool = pool_with_session(tmp.path(), 60).await;
    let (agent, tool) = (tmp.path().join("agent.pid"), tmp.path().join("tool.pid"));

    assert!(alive(&agent) && alive(&tool), "the agent is up");
    pool.reset_session("acp:session").await.expect("reset");

    assert!(
        ended(&agent, &tool, Duration::from_secs(5)).await,
        "an idle agent ends when its connection drops"
    );
}

/// Stop asks the agent to cancel; one that ignores it must not keep working for good, even when
/// the caller keeps repeating Stop until the turn ends, as the host's does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_the_agent_ignores_ends_it_after_a_grace() {
    let tmp = tempfile::tempdir().expect("tempdir");
    // A hung threshold far off, so only the Stop can end this turn.
    let pool = pool_with_session(tmp.path(), 3600).await;
    let turn = {
        let pool = pool.clone();
        tokio::spawn(async move {
            pool.with_connection("acp:session", |conn| {
                let activity = conn.activity_handle();
                Box::pin(async move {
                    activity.touch();
                    activity.set_in_flight(true);
                    tokio::time::sleep(Duration::from_secs(120)).await;
                    Ok(())
                })
            })
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (agent, tool) = (tmp.path().join("agent.pid"), tmp.path().join("tool.pid"));

    // Nothing but the Stop itself: no cleanup pass runs here.
    let stopped = std::time::Instant::now();
    pool.cancel_session("acp:session").await.expect("stop");
    tokio::time::sleep(Duration::from_secs(5)).await;
    pool.cancel_session("acp:session")
        .await
        .expect("stop again");
    assert!(
        alive(&agent) && alive(&tool),
        "an agent still inside its grace after Stop must be left alone"
    );

    let left = Duration::from_secs(37).saturating_sub(stopped.elapsed());
    assert!(
        ended(&agent, &tool, left).await,
        "an agent that ignores Stop must end, with the process it started, about 30 s after it"
    );
    turn.abort();
}

/// A turn that ends after Stop keeps its agent, also while a later turn is still going.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stopped_turn_that_ends_keeps_its_agent_for_the_next() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let pool = pool_with_session(tmp.path(), 3600).await;
    let turn = |length: Duration| {
        let pool = pool.clone();
        tokio::spawn(async move {
            pool.with_connection("acp:session", |conn| {
                let activity = conn.activity_handle();
                Box::pin(async move {
                    activity.touch();
                    activity.set_in_flight(true);
                    tokio::time::sleep(length).await;
                    activity.set_in_flight(false);
                    Ok(())
                })
            })
            .await
        })
    };
    let (agent, tool) = (tmp.path().join("agent.pid"), tmp.path().join("tool.pid"));

    let stopped = turn(Duration::from_secs(2));
    tokio::time::sleep(Duration::from_millis(300)).await;
    pool.cancel_session("acp:session").await.expect("stop");
    stopped.await.expect("join").expect("stopped turn");

    let next = turn(Duration::from_secs(60));
    tokio::time::sleep(Duration::from_secs(33)).await;
    assert!(
        alive(&agent) && alive(&tool),
        "Stop was for the turn that ended"
    );
    next.abort();
}
