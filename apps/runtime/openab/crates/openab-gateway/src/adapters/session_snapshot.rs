//! The public session projection is assembled inside the runtime, including gateway waits.
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};

#[derive(Default)]
pub struct SessionSnapshots(
    Mutex<HashMap<String, Value>>,
    Mutex<HashMap<String, (String, u64, String)>>,
);

impl SessionSnapshots {
    pub fn should_publish(&self, channel: &str, snapshot: &Value, owner: &str) -> bool {
        let identity = (
            snapshot["epoch"].as_str().unwrap_or_default().to_string(),
            snapshot["revision"].as_u64().unwrap_or(0),
            owner.to_string(),
        );
        let mut published = self.1.lock().unwrap_or_else(|e| e.into_inner());
        if published.get(channel) == Some(&identity) {
            return false;
        }
        published.insert(channel.into(), identity);
        true
    }

    pub fn project(&self, channel: &str, provider: Value, request_pending: bool) -> Value {
        let provider_state = provider["providerState"]
            .as_str()
            .or_else(|| provider["state"].as_str())
            .unwrap_or("unknown");
        let operation = provider["operation"].as_str().unwrap_or("none");
        let tools: Vec<Value> = provider["tools"]
            .as_object()
            .map(|tools| tools.values().cloned().collect())
            .unwrap_or_default();
        let requests: Vec<Value> = provider["requests"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|request| {
                let mut request = request.clone();
                request["label"] = json!(match request["kind"].as_str() {
                    Some("plan") => "Waiting for plan approval",
                    Some("permission-grant") => "Waiting for access approval",
                    Some("authorization-rule" | "agent-permission") => "Waiting for approval",
                    Some("client-tool") => "Waiting for a tool on your device",
                    _ => "Waiting for input",
                });
                request
            })
            .collect();
        let background_tasks = provider["asyncTasks"].as_object().is_some_and(|tasks| {
            tasks.values().any(|task| {
                !matches!(
                    task["state"].as_str(),
                    Some("completed" | "failed" | "cancelled" | "stopped")
                )
            })
        });
        let executing = provider["state"] == "active";
        let automation = provider["automation"].clone();
        let resuming = automation["running"] == true;
        let resume_pending = automation["pending"]
            .as_array()
            .is_some_and(|v| !v.is_empty());
        let active_flags = provider
            .pointer("/providerDetails/activeFlags")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        // An owed continuation is not busy: a person's prompt runs first and the
        // continuation waits for the provider to go idle again.
        let busy =
            resuming || request_pending || executing || operation != "none" || !requests.is_empty();
        // A person is only ever shown as needed through a registered request: that
        // record is what clients render and answer. A relayed permission no client
        // registered (still in flight, auto-allowed, or stranded on a connection
        // that went silent) is part of the running turn, not a wait on anyone.
        // A pending request with an idle provider is either about to start or
        // being released after the provider finished. Only the previous
        // snapshot of this request can tell which: it saw the provider run.
        let ran = self
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(channel)
            .is_some_and(|previous| {
                previous["requestPending"] == true
                    && (previous["phase"] == "finishing" || previous["providerState"] == "active")
            });
        let (phase, label) = if operation == "cancelling"
            || (busy && provider["gateway"]["cancelling"] == true)
        {
            ("cancelling", "Stopping…".to_string())
        } else if provider["gateway"]["configuring"].as_u64().unwrap_or(0) > 0 {
            (
                "configuring",
                "Reading or updating session settings…".to_string(),
            )
        } else if operation == "loading" {
            ("loading", "Loading the session…".to_string())
        } else if let Some(request) = requests.first() {
            (
                "waiting_for_input",
                request["label"]
                    .as_str()
                    .unwrap_or("Waiting for input")
                    .to_string(),
            )
        } else if provider["gateway"]["steering"].as_u64().unwrap_or(0) > 0 {
            ("steering", "Sending your message…".to_string())
        } else if resuming {
            (
                "resuming",
                "Continuing after a background task…".to_string(),
            )
        } else if resume_pending
            && automation["blockedOn"] == "connection"
            && !executing
            && !request_pending
        {
            (
                "resume_disconnected",
                "Automatic continuation paused: output connection lost".to_string(),
            )
        } else if resume_pending && !executing && !request_pending {
            (
                "resume_pending",
                "Waiting to continue after a background task…".to_string(),
            )
        } else if executing && !active_flags.is_empty() {
            (
                "provider_wait",
                format!(
                    "Runtime: {}",
                    active_flags
                        .iter()
                        .map(|v| v
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| v.to_string()))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            )
        } else if !matches!(
            provider_state,
            "idle" | "dormant" | "active" | "unknown" | "interrupted" | "systemError" | "notLoaded"
        ) {
            ("provider_state", format!("Runtime: {provider_state}"))
        } else if let Some(step) = provider["planStep"].as_str().filter(|_| {
            // A raw ACP agent can emit a live plan without provider lifecycle metadata.
            request_pending
                && operation == "prompt"
                && provider_state == "idle"
                && provider["providerDetails"]["source"] == "session_initialized"
                && tools.is_empty()
        }) {
            ("plan", step.to_string())
        } else if request_pending && !executing {
            match provider_state {
                "idle" if ran => ("finishing", "Finishing the request…".to_string()),
                "idle" => ("starting", "Starting…".to_string()),
                "interrupted" | "systemError" | "notLoaded" => (
                    "finishing",
                    "Finalizing the interrupted request…".to_string(),
                ),
                _ => ("preparing", "Preparing the session…".to_string()),
            }
        } else if executing && !tools.is_empty() {
            ("running_tools", "Running tools…".to_string())
        } else if executing {
            if let Some(step) = provider["planStep"].as_str() {
                ("plan", step.to_string())
            } else if let Some(retry) = provider["activity"].get("retry") {
                let message = retry["message"]
                    .as_str()
                    .unwrap_or("Retrying the model request…");
                (
                    "retrying",
                    match retry["additionalDetails"]
                        .as_str()
                        .and_then(|d| d.lines().next())
                        .filter(|d| !d.is_empty())
                    {
                        Some(details) => format!("{message} — {details}"),
                        None => message.to_string(),
                    },
                )
            } else if provider["activity"] == "responding" {
                ("responding", "Responding…".to_string())
            } else if provider["activity"] == "thinking" {
                ("thinking", "Thinking…".to_string())
            } else {
                ("working", "Working…".to_string())
            }
        } else if operation == "prompt" {
            (
                "finishing",
                "Waiting for the runtime to finish the request…".to_string(),
            )
        } else if provider
            .pointer("/gateway/lastOutcome/error/message")
            .is_some()
        {
            // Why it failed is the turn's own notice; the agent's raw error is not for people.
            ("failed", "Request failed".to_string())
        } else if provider
            .pointer("/gateway/lastOutcome/result/stopReason")
            .and_then(Value::as_str)
            == Some("cancelled")
        {
            ("cancelled", "Stopped".to_string())
        } else if provider_state == "interrupted"
            || provider_state == "systemError"
            || provider_state == "notLoaded"
        {
            ("interrupted", "Session interrupted".to_string())
        } else if let Some(error) = automation["error"].as_str() {
            (
                "resume_failed",
                format!("Automatic continuation failed: {error}"),
            )
        } else if provider_state == "unknown" {
            ("unknown", "Runtime state is unknown".to_string())
        } else if provider_state != "idle" && provider_state != "dormant" {
            ("provider_state", format!("Runtime: {provider_state}"))
        } else if !tools.is_empty() || background_tasks {
            (
                "background_tools",
                "Background tools are still running".to_string(),
            )
        } else if provider_state == "dormant" {
            ("dormant", "Ready to start".to_string())
        } else {
            ("idle", "Ready".to_string())
        };
        let send = !busy
            && matches!(
                provider_state,
                "idle" | "dormant" | "interrupted" | "notLoaded" | "systemError"
            );
        let state = if busy {
            "active"
        } else {
            provider["state"].as_str().unwrap_or("unknown")
        };
        let mut value = json!({
            "schemaVersion": 2, "state": state, "phase": phase, "label": label,
            "providerState": provider_state, "providerEpoch": provider["epoch"],
            "operation": operation, "requestPending": request_pending,
            "providerDetails": provider["providerDetails"], "asyncTasks": provider["asyncTasks"], "automation": automation,
            "commands": provider["commands"],
            "lastOutcome": provider["gateway"]["lastOutcome"],
            "tools": tools, "requests": requests,
            "actions": {"send": send, "cancel": busy && phase != "cancelling" && phase != "configuring", "steer": provider["steeringSupported"] == true && executing && !matches!(phase, "cancelling" | "configuring" | "loading"), "reply": phase != "cancelling" && requests.iter().any(|request| request["kind"] != "client-tool")}
        });
        let mut registry = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(previous) = registry.get(channel) {
            value["epoch"] = previous["epoch"].clone();
            value["revision"] = previous["revision"].clone();
            if value != *previous {
                value["revision"] = json!(previous["revision"].as_u64().unwrap_or(0) + 1);
            }
        } else {
            value["epoch"] = json!(uuid::Uuid::new_v4().to_string());
            value["revision"] = json!(0);
        }
        registry.insert(channel.to_string(), value.clone());
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_agents_slash_commands_reach_clients() {
        let snapshots = SessionSnapshots::default();
        let commands = json!([{"name":"review","description":"Review the diff","hint":"branch"}]);
        assert_eq!(
            snapshots.project("s", json!({"state":"idle","commands":commands}), false)["commands"],
            commands
        );
        assert_eq!(
            snapshots.project("t", json!({"state":"idle"}), false)["commands"],
            Value::Null
        );
    }
    #[test]
    fn a_cancelled_background_task_is_over() {
        let phase = |state: &str| {
            let provider = json!({"state":"idle","asyncTasks":{"t":{"id":"t","state":state}}});
            SessionSnapshots::default().project("s", provider, false)["phase"].clone()
        };
        assert_eq!(phase("running"), "background_tools");
        for over in ["completed", "failed", "cancelled", "stopped"] {
            assert_eq!(phase(over), "idle", "{over}");
        }
    }
    #[test]
    fn a_turn_the_agent_ended_early_is_not_an_error() {
        for reason in ["max_tokens", "max_turn_requests", "refusal"] {
            let phase = |tasks: Value| {
                let provider = json!({"state":"idle","asyncTasks":tasks,
                    "gateway":{"lastOutcome":{"result":{"stopReason":reason}}}});
                SessionSnapshots::default().project("s", provider, false)["phase"].clone()
            };
            assert_eq!(phase(json!({})), "idle", "{reason}");
            let running = json!({"t":{"id":"t","state":"running"}});
            assert_eq!(phase(running), "background_tools", "{reason}");
        }
    }
    #[test]
    fn native_steering_capability_is_runtime_owned() {
        let snapshots = SessionSnapshots::default();
        assert_eq!(
            snapshots.project(
                "s",
                json!({"state":"active","steeringSupported":true}),
                true
            )["actions"]["steer"],
            true
        );
        for provider in [
            json!({"state":"active"}),
            json!({"state":"idle","steeringSupported":true}),
            json!({"state":"active","steeringSupported":true,"operation":"cancelling"}),
        ] {
            assert_eq!(
                snapshots.project("s", provider, true)["actions"]["steer"],
                false
            );
        }
        assert_eq!(
            snapshots.project("s", json!({"state":"idle","gateway":{"steering":1}}), true)["phase"],
            "steering"
        );
    }
    #[test]
    fn an_active_plan_is_a_status_without_a_tool() {
        let snapshot = SessionSnapshots::default().project(
            "plan",
            json!({"state":"active", "planStep":"Inspect fictional project", "tools":{}}),
            true,
        );
        assert_eq!(snapshot["phase"], "plan");
        assert_eq!(snapshot["label"], "Inspect fictional project");
        assert_eq!(snapshot["tools"], json!([]));
    }
    #[test]
    fn a_prompt_plan_is_visible_without_a_provider_lifecycle_extension() {
        let snapshots = SessionSnapshots::default();
        let mut provider = json!({
            "state": "idle", "providerState": "idle", "operation": "prompt",
            "providerDetails": {"source": "session_initialized"},
            "planStep": "Inspect fictional project", "tools": {},
        });
        let live = snapshots.project("raw", provider.clone(), true);
        assert_eq!(live["providerState"], "idle");
        assert_eq!(live["phase"], "plan");
        assert_eq!(live["label"], "Inspect fictional project");
        assert_eq!(live["tools"], json!([]));
        assert_eq!(
            snapshots.project("raw", provider.clone(), false)["phase"],
            "finishing"
        );

        provider["providerDetails"] = json!({"state": "idle"});
        assert_eq!(
            snapshots.project("raw", provider, true)["phase"],
            "starting"
        );
    }
    #[test]
    fn owed_continuation_does_not_block_a_person() {
        let owed = SessionSnapshots::default().project(
            "a",
            json!({"state":"idle","automation":{"pending":["task"]}}),
            false,
        );
        assert_eq!(owed["phase"], "resume_pending");
        assert_eq!(owed["actions"]["send"], true);
        let running = SessionSnapshots::default().project(
            "a",
            json!({"state":"idle","automation":{"pending":["task"],"running":true}}),
            false,
        );
        assert_eq!(running["actions"]["send"], false);
    }
    #[test]
    fn a_failed_request_is_labelled_without_the_agent_error() {
        let provider = json!({"state":"idle","gateway":{"lastOutcome":{"error":{
            "code":-32603,"message":"Internal error: You've hit your usage limit"}}}});
        let snapshot = SessionSnapshots::default().project("s", provider, false);
        assert_eq!(snapshot["phase"], "failed");
        assert_eq!(snapshot["label"], "Request failed");
    }

    #[test]
    fn a_successful_request_is_not_labelled_failed() {
        // The gateway records every finished prompt as {result, error}; a success has a null error.
        let provider = json!({"state":"idle","gateway":{"lastOutcome":{
            "result":{"stopReason":"end_turn"},"error":null}}});
        let snapshot = SessionSnapshots::default().project("s", provider, false);
        assert_ne!(snapshot["phase"], "failed");
        assert_ne!(snapshot["label"], "Request failed");
    }

    #[test]
    fn gateway_wait_is_visible_even_after_provider_idle() {
        let states = SessionSnapshots::default();
        let pending = states.project("a", json!({"state":"idle"}), true);
        assert_eq!(pending["phase"], "starting");
        assert_eq!(pending["actions"]["send"], false);
        states.project("a", json!({"state":"active"}), true);
        let finishing = states.project("a", json!({"state":"idle"}), true);
        assert_eq!(finishing["phase"], "finishing");
        assert_eq!(finishing["actions"]["send"], false);
        let done = states.project("a", json!({"state":"idle"}), false);
        assert_eq!(done["actions"]["send"], true);
        assert_eq!(done["epoch"], pending["epoch"]);
        assert_eq!(done["revision"], 3);
        assert_eq!(states.project("a", json!({"state":"idle"}), false), done);
    }
    #[test]
    fn background_work_is_visible_but_does_not_block_new_messages() {
        let state = SessionSnapshots::default().project(
            "a",
            json!({"state":"idle", "tools":{"t":{"id":"t","status":"in_progress"}}}),
            false,
        );
        assert_eq!(state["phase"], "background_tools");
        assert_eq!(state["actions"]["send"], true);
        assert_eq!(state["state"], "idle");
    }
    #[test]
    fn approval_is_shown_only_for_a_registered_request() {
        let states = SessionSnapshots::default();
        let relayed = states.project(
            "a",
            json!({"state":"active","tools":{"t":{"id":"t"}}}),
            true,
        );
        assert_eq!(relayed["label"], "Running tools…");
        let registered = states.project(
            "a",
            json!({"state":"active","requests":[{"waitId":"w","kind":"agent-permission"}]}),
            true,
        );
        assert_eq!(registered["label"], "Waiting for approval");
        assert_eq!(registered["actions"]["reply"], true);
    }
    #[test]
    fn a_model_retry_is_shown_instead_of_working() {
        let retrying = SessionSnapshots::default().project(
            "a",
            json!({"state":"active","operation":"prompt","activity":{"retry":{
                "message":"Reconnecting... 3/5",
                "additionalDetails":"Selected model is at capacity. Please try a different model.\nRequest id: fictional-1"
            }}}),
            true,
        );
        assert_eq!(retrying["phase"], "retrying");
        assert_eq!(
            retrying["label"],
            "Reconnecting... 3/5 — Selected model is at capacity. Please try a different model."
        );
    }
    #[test]
    fn cancel_and_unfamiliar_states_are_never_hidden() {
        let states = SessionSnapshots::default();
        let stopping = states.project(
            "a",
            json!({"state":"active","operation":"cancelling"}),
            true,
        );
        assert_eq!(stopping["phase"], "cancelling");
        assert_eq!(stopping["actions"]["cancel"], false);
        let unknown = states.project(
            "a",
            json!({"state":"unknown","providerState":"rate_limited"}),
            false,
        );
        assert_eq!(unknown["label"], "Runtime: rate_limited");
        assert_eq!(unknown["actions"]["send"], false);
        let unknown_pending = states.project(
            "a",
            json!({"state":"unknown","providerState":"rate_limited","operation":"prompt"}),
            true,
        );
        assert_eq!(unknown_pending["label"], "Runtime: rate_limited");
        assert_eq!(unknown_pending["actions"]["send"], false);
    }
}
