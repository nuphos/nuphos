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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resetting_a_working_session_ends_the_agent_and_its_tools() {
    let tmp = tempfile::tempdir().expect("tempdir");
    std::env::set_var("HOME", tmp.path());
    std::env::set_var("AGENT_DIR", tmp.path());
    let script = tmp.path().join("agent.sh");
    std::fs::write(&script, AGENT).expect("write fake agent");
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("make fake agent executable");
    }
    let config = AgentConfig {
        command: script.to_string_lossy().into_owned(),
        args: vec![],
        working_dir: tmp.path().to_string_lossy().into_owned(),
        env: HashMap::new(),
        inherit_env: vec!["AGENT_DIR".into()],
        command_explicit: true,
    };
    let pool = std::sync::Arc::new(SessionPool::new(config, 1, 60, HashMap::new()));

    pool.get_or_create("acp:working", None, &[], None)
        .await
        .expect("create session");
    // A turn in flight: the connection stays in use for as long as the agent works.
    let turn = {
        let pool = pool.clone();
        tokio::spawn(async move {
            pool.with_connection("acp:working", |_| {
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
    pool.reset_session("acp:working").await.expect("reset");
    tokio::time::sleep(Duration::from_secs(14)).await;

    assert!(
        !alive(&agent),
        "the agent process must end with its session"
    );
    assert!(
        !alive(&tool),
        "a process the agent started must end with it"
    );
    turn.abort();
}
