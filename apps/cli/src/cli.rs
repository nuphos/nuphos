//! Every TUI action as a command scripts and other agents can run: `exec` sends
//! a message and prints the reply; `team`, `agents` (with `--session` or
//! `--default`) and `model` list without a value and switch with one.

use std::io::Write;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use reqwest::Method;
use serde_json::{json, Value};
use tokio::sync::mpsc::unbounded_channel;

use crate::api::{Api, StreamEvent};
use crate::config::{self, Prefs};
use crate::login_step;
use crate::render::clean;
use crate::shared::{self, label, option_of_kind};
use crate::transcript as tx;

const POLL: Duration = Duration::from_secs(2);
/// Long enough to start an agent and finish a sign-in in the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The signed-in context every command runs in.
pub struct Ctx {
    pub api: Api,
    pub me_id: String,
    pub team: Value,
    pub prefs: Prefs,
    pub json: bool,
}

impl Ctx {
    pub(crate) fn team_id(&self) -> String {
        self.team["id"].as_str().unwrap_or_default().to_string()
    }

    async fn runtimes(&self) -> Result<Vec<Value>> {
        Ok(shared::active_runtimes(self.api.runtimes(&self.team_id()).await?))
    }

    pub(crate) fn print_json(&self, value: &Value) {
        println!("{}", serde_json::to_string_pretty(value).unwrap_or_default());
    }
}

pub(crate) fn row(current: bool, columns: &[&str]) {
    println!("{} {}", if current { "*" } else { " " }, columns.iter().map(|c| clean(c)).collect::<Vec<_>>().join("  "));
}

/// `nuphos team [NAME]`: list teams, or make NAME the default.
pub async fn team(ctx: &mut Ctx, name: Option<String>) -> Result<()> {
    let teams = ctx.api.teams().await?;
    if let Some(name) = name {
        let team = shared::find(&teams, &name, "team")?;
        shared::remember_team(&mut ctx.prefs, &team);
        if ctx.json {
            ctx.print_json(&team);
        } else {
            println!("Default team: {}", label(&team));
        }
        return Ok(());
    }
    if ctx.json {
        ctx.print_json(&json!({ "current": ctx.team["id"], "teams": teams }));
        return Ok(());
    }
    for t in &teams {
        row(t["id"] == ctx.team["id"], &[&label(t), t["id"].as_str().unwrap_or_default()]);
    }
    Ok(())
}

/// `nuphos agents [NAME --session ID | NAME --default]`: list the team's
/// runtimes, move a conversation to NAME, or pick NAME for new conversations.
pub async fn runtime(ctx: &mut Ctx, name: Option<String>, session: Option<String>, make_default: bool) -> Result<()> {
    let runtimes = ctx.runtimes().await?;
    let current = match &session {
        Some(id) => {
            let detail = ctx.api.conversation(&ctx.team_id(), id).await?;
            detail["runtimeId"].as_str().and_then(|rid| runtimes.iter().find(|r| r["id"] == rid)).cloned()
        }
        None => shared::default_runtime(&runtimes, &ctx.prefs, &ctx.team_id(), &ctx.me_id),
    };
    let Some(name) = name else {
        if ctx.json {
            ctx.print_json(&json!({ "current": current.as_ref().map(|r| &r["id"]), "runtimes": runtimes }));
            return Ok(());
        }
        for r in &runtimes {
            let is_current = current.as_ref().is_some_and(|c| c["id"] == r["id"]);
            row(is_current, &[&label(r), &shared::runtime_detail(r), r["id"].as_str().unwrap_or_default()]);
        }
        return Ok(());
    };
    let target = shared::find(&runtimes, &name, "runtime")?;
    let target_id = target["id"].as_str().unwrap_or_default().to_string();
    match session {
        None if !make_default => bail!("pass --session ID to move a task, or --default to pick it for new tasks"),
        None => {
            ctx.prefs.runtime_ids.insert(ctx.team_id(), target_id);
            config::write_prefs(&ctx.prefs);
            if ctx.json {
                ctx.print_json(&target);
            } else {
                println!("New tasks in {} run on {}", label(&ctx.team), label(&target));
            }
        }
        Some(id) => {
            let mode = shared::move_mode(current.as_ref(), &target);
            let moved = ctx.api.move_runtime(&ctx.team_id(), &id, &target_id, mode).await?;
            if ctx.json {
                ctx.print_json(&moved);
            } else {
                println!("Moved to {} ({mode})", label(&target));
            }
        }
    }
    Ok(())
}

/// `nuphos agents NAME --login`: signs a Cloud agent in to its provider
/// account, again or for the first time.
pub async fn login_runtime(ctx: &Ctx, name: &str) -> Result<()> {
    let runtime = shared::find(&ctx.api.runtimes(&ctx.team_id()).await?, name, "runtime")?;
    sign_in_runtime(ctx, &runtime).await
}

/// The browser shows either a code to paste back here or a device code to
/// confirm there, or the sign-in asks its questions one step at a time; the
/// agent keeps the sign-in, Nuphos does not.
async fn sign_in_runtime(ctx: &Ctx, runtime: &Value) -> Result<()> {
    let team = ctx.team_id();
    let id = runtime["id"].as_str().unwrap_or_default();
    let retry = format!("Try again with `nuphos agents '{}' --login`.", label(runtime));
    // For waiting on the agent or the server; time spent answering is added back.
    let mut deadline = Instant::now() + SIGN_IN_TIMEOUT;
    let wait = |deadline: Instant, what: &str| -> Result<()> {
        if Instant::now() > deadline {
            bail!("{} did not {what} in time. {retry}", label(runtime));
        }
        Ok(())
    };

    // A just-created agent is still starting, and sign-in needs it to answer.
    if !ctx.api.runtime_status(&team, id).await?["online"].as_bool().unwrap_or(false) {
        eprintln!("Starting {}…", label(runtime));
        while !ctx.api.runtime_status(&team, id).await?["online"].as_bool().unwrap_or(false) {
            wait(deadline, "start")?;
            tokio::time::sleep(POLL).await;
        }
    }

    let mut login = ctx.api.runtime_login(Method::POST, &team, id).await?;
    let attempt = login["attemptId"].as_str().unwrap_or_default().to_string();
    let mut shown = false;
    let mut shown_step = Value::Null;
    loop {
        match login["state"].as_str().unwrap_or_default() {
            "connected" => break,
            "failed" | "cancelled" => bail!(
                "{} did not sign in: {}. {retry}",
                label(runtime),
                clean(login["error"].as_str().unwrap_or("cancelled"))
            ),
            // With an answer on its way, the step is still the one it was for.
            "awaiting_authorization" if login["step"].is_object() && login["codeSubmitted"] != true => {
                let step = &login["step"];
                if *step != shown_step {
                    if let Some(page) = login_step::show(&label(runtime), step)? {
                        open_https(page);
                    }
                    shown_step = step.clone();
                }
                if login_step::takes_answer(step) {
                    let asked = Instant::now();
                    let answer = login_step::answer(step)?;
                    deadline += asked.elapsed();
                    if let Some(answer) = answer {
                        match ctx.api.submit_runtime_login_code(&team, id, &attempt, &answer).await {
                            // The next step may ask the same again, such as a key that was refused.
                            Ok(_) => shown_step = Value::Null,
                            // Not what this step takes; it still waits.
                            Err(e) if e.status == 400 => eprintln!("{}", clean(&e.message)),
                            Err(e) => return Err(e.into()),
                        }
                    }
                }
            }
            "awaiting_authorization" if !shown && login["step"].is_null() => {
                shown = true;
                if let Some(url) = login["authorizationUrl"].as_str() {
                    eprintln!("Sign {} in at:\n\n  {}\n", label(runtime), clean(url));
                    open_https(url);
                    let asked = Instant::now();
                    let code = login_step::read_line("Paste the code the page shows: ")?;
                    deadline += asked.elapsed();
                    login = ctx.api.submit_runtime_login_code(&team, id, &attempt, code.trim()).await?;
                    continue;
                }
                let uri = login["verificationUri"].as_str().unwrap_or_default();
                let code = login["userCode"].as_str().unwrap_or_default();
                eprintln!("Sign {} in at {} with the code {}", label(runtime), clean(uri), clean(code));
                open_https(uri);
            }
            _ => {}
        }
        wait(deadline, "sign in")?;
        tokio::time::sleep(POLL).await;
        login = ctx.api.runtime_login(Method::GET, &team, id).await?;
    }
    if ctx.json {
        ctx.print_json(runtime);
    } else {
        println!("{} is signed in and ready.", label(runtime));
    }
    Ok(())
}

/// Only web pages are opened; anything else is just printed.
fn open_https(url: &str) {
    if url.starts_with("https://") {
        let _ = open::that(url);
    }
}

/// `nuphos model [VALUE] [--effort E] [--session ID]`. With a session it is
/// that conversation's setting; without one it lists the agent's models.
pub async fn model(
    ctx: &mut Ctx,
    value: Option<String>,
    effort: Option<String>,
    session: Option<String>,
) -> Result<()> {
    let team = ctx.team_id();
    if let Some(session) = session {
        let mut config = ctx.api.model_config(&team, &session).await?;
        for (kind, wanted) in [("model", &value), ("effort", &effort)] {
            let Some(wanted) = wanted else { continue };
            let option = option_of_kind(&config, kind).ok_or_else(|| anyhow!("This runtime has no {kind} setting."))?;
            let id = option["id"].as_str().unwrap_or(kind).to_string();
            let value = choice(option["options"].as_array(), wanted, kind)?;
            config = ctx.api.set_model_config(&team, &session, &id, &value).await?;
        }
        if ctx.json {
            ctx.print_json(&config);
        } else {
            print_options(&config);
        }
        return Ok(());
    }

    if value.is_some() || effort.is_some() {
        bail!("Pick a model per task: pass --session, or choose one in the app before the first message.");
    }
    let runtimes = ctx.runtimes().await?;
    let runtime = shared::default_runtime(&runtimes, &ctx.prefs, &team, &ctx.me_id)
        .ok_or_else(|| anyhow!("This team has no active runtimes. {}", shared::ADD_AGENT_HINT))?;
    let runtime_id = runtime["id"].as_str().unwrap_or_default().to_string();
    let config = ctx.api.runtime_model_config(&team, &runtime_id, &json!({})).await?;
    if ctx.json {
        ctx.print_json(&json!({ "runtime": runtime, "config": config }));
    } else {
        println!("Models on {}:", label(&runtime));
        print_options(&config);
    }
    Ok(())
}

/// A model-config value by value or display name.
fn choice(options: Option<&Vec<Value>>, wanted: &str, kind: &str) -> Result<String> {
    let options = options.cloned().unwrap_or_default();
    let lower = wanted.to_lowercase();
    options
        .iter()
        .find(|o| o["value"] == wanted || o["name"].as_str().is_some_and(|n| n.to_lowercase() == lower))
        .and_then(|o| o["value"].as_str().map(String::from))
        .ok_or_else(|| {
            let values: Vec<&str> = options.iter().filter_map(|o| o["value"].as_str()).collect();
            anyhow!("No {kind} '{}'. Choose one of: {}", clean(wanted), values.join(", "))
        })
}

fn print_options(config: &Value) {
    for option in config["options"].as_array().into_iter().flatten() {
        println!("{}:", clean(option["name"].as_str().or(option["id"].as_str()).unwrap_or_default()));
        for v in option["options"].as_array().into_iter().flatten() {
            let value = v["value"].as_str().unwrap_or_default();
            row(option["currentValue"] == value, &[value, v["name"].as_str().unwrap_or_default()]);
        }
    }
}

/// `nuphos conversations [QUERY]`: recent conversations, newest first, or
/// those whose title or first message contains QUERY.
pub async fn conversations(ctx: &Ctx, query: Option<&str>) -> Result<()> {
    let list = ctx.api.conversations(&ctx.team_id(), "mine", query).await?;
    if ctx.json {
        ctx.print_json(&json!(list));
        return Ok(());
    }
    for c in &list {
        row(
            false,
            &[
                c["sessionId"].as_str().unwrap_or_default(),
                &shared::conversation_time(c),
                &shared::conversation_title(c),
            ],
        );
    }
    Ok(())
}

/// `nuphos stop --session ID`: stops the reply in progress.
pub async fn stop(ctx: &Ctx, session: &str) -> Result<()> {
    ctx.api.cancel_runtime(&ctx.team_id(), session).await?;
    if !ctx.json {
        println!("Stopping the reply in {}", clean(session));
    }
    Ok(())
}

/// `nuphos exec PROMPT`: sends one message and prints the reply. The reply
/// text goes to stdout and tool activity to stderr; `--json` prints every
/// stream event instead. New conversations use the mode last picked in
/// /full-access (Full Access by default); Full Access never asks for approval.
/// In Auto Mode, a command that needs approval is denied unless
/// `--approve` is given. Exit status: 0, 1 on error, 2 when an approval was
/// denied.
pub async fn exec(
    ctx: &mut Ctx,
    prompt: String,
    session: Option<String>,
    runtime: Option<String>,
    approve: bool,
) -> Result<i32> {
    let team = ctx.team_id();
    let (session_id, mut messages, base_index, first) = match &session {
        Some(id) => {
            let detail = ctx.api.conversation(&team, id).await?;
            let messages = detail["messages"].as_array().cloned().unwrap_or_default();
            (id.clone(), messages, detail["messagesFirstIndex"].as_u64().unwrap_or(0) as usize, false)
        }
        None => (uuid::Uuid::new_v4().to_string(), Vec::new(), 0, true),
    };
    if let Some(at) = tx::pending_approval(&messages) {
        tx::answer_approval(&mut messages, at, false);
    }
    messages.push(tx::user_message(&prompt));

    let mut body = tx::chat_body(&session_id, &team, base_index, &messages);
    if first {
        let runtimes = ctx.runtimes().await?;
        let runtime = match runtime {
            Some(name) => Some(shared::find(&runtimes, &name, "runtime")?),
            None => shared::default_runtime(&runtimes, &ctx.prefs, &team, &ctx.me_id),
        };
        body["permissionMode"] = json!(if ctx.prefs.full_access { "bypass" } else { "auto" });
        if let Some(r) = runtime {
            body["runtimeId"] = r["id"].clone();
            body["agentRuntime"] = r["provider"].clone();
        }
    } else if runtime.is_some() {
        bail!("--agent picks the runtime for a new task; use `nuphos agents NAME --session ID` to move one.");
    }

    let (sender, mut rx) = unbounded_channel();
    let mut current = body["streamId"].as_str().unwrap_or_default().to_string();
    tokio::spawn({
        let api = ctx.api.clone();
        let sender = sender.clone();
        async move { api.chat(body, sender).await }
    });

    let mut assistant: Option<usize> = None;
    let mut ends_with_newline = true;
    let mut denied = false;
    let mut error = None;
    let stdout = std::io::stdout();
    while let Some(event) = rx.recv().await {
        match event {
            StreamEvent::Frame(id, frame) if id == current => {
                if ctx.json {
                    println!("{frame}");
                }
                let kind = frame["type"].as_str().unwrap_or_default().to_string();
                if kind.starts_with("atlas-") || kind == "phase" || kind == "runtime-state" {
                    continue;
                }
                if kind == "error" {
                    error = frame["errorText"].as_str().map(String::from);
                    continue;
                }
                let i = *assistant.get_or_insert_with(|| {
                    messages.push(tx::assistant_message());
                    messages.len() - 1
                });
                tx::apply(&mut messages[i], &frame);
                if ctx.json {
                    continue;
                }
                match kind.as_str() {
                    "text-delta" => {
                        let text: String = frame["delta"]
                            .as_str()
                            .unwrap_or_default()
                            .split('\n')
                            .map(clean)
                            .collect::<Vec<_>>()
                            .join("\n");
                        if !text.is_empty() {
                            ends_with_newline = text.ends_with('\n');
                            let mut out = stdout.lock();
                            let _ = out.write_all(text.as_bytes());
                            let _ = out.flush();
                        }
                    }
                    "tool-output-available" | "tool-output-error" | "tool-output-denied" => {
                        if let Some(part) = tool_part(&messages[i], &frame) {
                            eprintln!("{}", tool_line(part));
                        }
                    }
                    _ => {}
                }
                // Answer an approval right away, then follow the continuation.
                if let Some(at) = tx::pending_approval(&messages) {
                    let part = &messages[at.0]["parts"][at.1];
                    let command = part["input"]["command"]
                        .as_str()
                        .map(String::from)
                        .unwrap_or_else(|| part["input"].to_string());
                    eprintln!("? approval needed:\n{}", clean_block(&command));
                    eprintln!(
                        "  → {}",
                        if approve { "approved (--approve)" } else { "denied (pass --approve to allow)" }
                    );
                    denied |= !approve;
                    tx::answer_approval(&mut messages, at, approve);
                    let mut next = tx::chat_body(&session_id, &team, base_index, &messages);
                    next["continueAfterInterruption"] = json!(true);
                    next["resumeReason"] = json!("approval-decision");
                    current = next["streamId"].as_str().unwrap_or_default().to_string();
                    let api = ctx.api.clone();
                    let sender = sender.clone();
                    tokio::spawn(async move { api.chat(next, sender).await });
                }
            }
            StreamEvent::Ended(id, failure) if id == current => {
                if failure.is_some() {
                    error = failure;
                }
                break;
            }
            _ => {}
        }
    }

    if !ctx.json && !ends_with_newline {
        println!();
    }
    if ctx.json {
        println!("{}", json!({ "type": "nuphos-session", "sessionId": session_id, "teamId": team }));
    } else {
        eprintln!("task {session_id}");
    }
    if let Some(error) = error {
        eprintln!("nuphos: {}", clean(&error));
        return Ok(1);
    }
    Ok(if denied { 2 } else { 0 })
}

fn tool_part<'a>(message: &'a Value, frame: &Value) -> Option<&'a Value> {
    tx::parts(message).iter().find(|p| tx::is_tool(p) && p["toolCallId"] == frame["toolCallId"])
}

fn tool_line(part: &Value) -> String {
    let mark = match tx::tool_state(part) {
        "output-available" => "✓",
        "output-denied" => "⊘",
        _ => "✗",
    };
    let title = part["title"].as_str().unwrap_or_else(|| tx::tool_name(part));
    let command = part["input"]["command"].as_str().and_then(|c| c.lines().next()).unwrap_or_default();
    let mut line = clean(&format!("{mark} {title}  {command}"));
    if let Some(error) = part["errorText"].as_str() {
        line.push_str(&format!("\n  └ {}", clean(error)));
    }
    line
}

fn clean_block(text: &str) -> String {
    text.lines().map(|l| format!("  │ {}", clean(l))).collect::<Vec<_>>().join("\n")
}
