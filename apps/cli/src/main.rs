//! `nuphos` — a terminal client for Nuphos agent conversations.

mod accounts;
mod agent;
mod api;
mod app;
mod bots;
mod cli;
mod config;
mod envelope;
mod login;
mod login_step;
mod render;
mod secret;
mod service;
mod shared;
mod step_up;
mod team_proof;
#[cfg(test)]
mod tls;
mod transcript;
mod triggers;
mod update;
mod vault;

use std::io::{IsTerminal, Read};

use anyhow::{bail, Context, Result};
use clap::{Parser, Subcommand};
use serde_json::Value;

use crate::api::Api;

/// A terminal client for Nuphos. Without a command it opens the interactive
/// TUI; every TUI action is also a command for scripts and other agents.
#[derive(Parser)]
#[command(name = "nuphos", version)]
struct Args {
    /// Team id or name. Defaults to the team used last.
    #[arg(long, global = true, env = "NUPHOS_TEAM")]
    team: Option<String>,
    /// Print JSON instead of text.
    #[arg(long, global = true)]
    json: bool,
    /// Run as this Nuphos Desktop account (its email, or its key from
    /// `nuphos auth list`) for this command only.
    #[arg(long, global = true)]
    account: Option<String>,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Send a message without the TUI and print the reply (reads stdin if no PROMPT).
    Exec {
        prompt: Option<String>,
        /// Continue this task instead of starting one.
        #[arg(long)]
        session: Option<String>,
        /// Runtime for a new task (id or label).
        #[arg(long = "agent", alias = "runtime")]
        runtime: Option<String>,
        /// Approve commands that need approval (otherwise they are denied).
        #[arg(long)]
        approve: bool,
    },
    /// Open the TUI on a task, or pick one.
    Resume { session: Option<String> },
    /// List recent tasks, or find them by a word in the title or first message.
    Conversations { query: Option<String> },
    /// List a task's Triggers (schedules and webhooks) with their last and next run;
    /// without SESSION, your own Triggers in the team.
    #[command(alias = "trigger", args_conflicts_with_subcommands = true)]
    Triggers {
        session: Option<String>,
        #[command(subcommand)]
        command: Option<TriggersCommand>,
    },
    /// Your end-to-end encrypted vault: enroll this device, approve others, and keep secrets.
    Vault {
        #[command(subcommand)]
        command: VaultCommand,
    },
    /// List teams, make TEAM the default, or create it with --create.
    Team {
        name: Option<String>,
        /// Create a team named NAME and make it the default.
        #[arg(long, requires = "name")]
        create: bool,
    },
    /// List runtimes (what tasks run on, such as Claude Code; find tasks with
    /// `nuphos conversations`), move --session to one, pick one for new tasks
    /// with --default, or sign an existing runtime in with --login.
    #[command(name = "agents", alias = "runtime")]
    Runtime {
        name: Option<String>,
        /// Move this task to the runtime NAME.
        #[arg(long)]
        session: Option<String>,
        /// Make NAME the runtime every new task in the team starts on.
        #[arg(long = "default", requires = "name", conflicts_with_all = ["session", "login"])]
        make_default: bool,
        /// Sign the Cloud runtime NAME in to its provider account.
        #[arg(long, requires = "name", conflicts_with = "session")]
        login: bool,
    },
    /// List your Bots in the team, create one named NAME with --create, or mint a token that is NAME in its channels.
    #[command(name = "bots", alias = "bot")]
    Bots {
        name: Option<String>,
        /// Create a Bot named NAME.
        #[arg(long, requires = "name")]
        create: bool,
        /// Mint a token a script can use as Bot NAME: it reads and posts in its channels and drives its Tasks over MCP, until the Bot is archived. Shown once.
        #[arg(long, requires = "name", conflicts_with = "create")]
        token: bool,
        /// The new Bot's face, such as 01-vermeer-girl (the desktop's Bot picker shows them).
        #[arg(long, requires = "create")]
        avatar: Option<String>,
        /// Runtime for the new Bot (id or label).
        #[arg(long = "agent", alias = "runtime", requires = "create")]
        runtime: Option<String>,
    },
    /// Show or set a task's model and reasoning effort (--session), or list the runtime's models.
    Model {
        value: Option<String>,
        #[arg(long)]
        effort: Option<String>,
        #[arg(long)]
        session: Option<String>,
    },
    /// Stop the reply in progress.
    Stop {
        #[arg(long)]
        session: String,
    },
    /// Run this computer's Claude Code and Codex as local runtimes, as the desktop app does.
    /// On Linux with systemd it installs and starts the user service `nuphos-agent`, which
    /// starts again after a reboot; elsewhere it runs in the foreground.
    Agent {
        /// Join Nuphos with a one-time token instead of signing in. Pass `-` and pipe the token
        /// to stdin, or set `NUPHOS_JOIN_TOKEN`, so it stays out of the shell history. Later
        /// runs need neither.
        #[arg(long, value_name = "TOKEN")]
        join: Option<String>,
        /// Let this computer's owner add a Custom ACP to it from another of their devices, or
        /// stop letting them, then exit. A Custom ACP is a program of their choice that runs
        /// here as this user, with this user's files and sign-ins.
        #[arg(long, value_name = "on|off", conflicts_with = "join")]
        allow_custom_acp: Option<Switch>,
    },
    /// Sign in, from Nuphos Desktop's sign-in when there is one, else through the browser,
    /// or with a code approved on another device when there is no browser here.
    Login {
        /// Sign in with a code approved on another device, even if this one has a browser.
        #[arg(long, conflicts_with = "token")]
        device: bool,
        /// Use an agent token from nuphos.ai/settings/tokens. Pass `-` and pipe it to stdin,
        /// so it stays out of the shell history. `NUPHOS_CLI_TOKEN` works without saving it.
        #[arg(long, value_name = "TOKEN")]
        token: Option<String>,
    },
    /// List the CLI and agent tokens you have signed in with, or revoke one.
    Token {
        #[command(subcommand)]
        command: TokenCommand,
    },
    /// Change the name or avatar this agent token's messages show (agent tokens only).
    AgentProfile {
        /// The name its messages show.
        #[arg(long, required_unless_present = "avatar")]
        name: Option<String>,
        /// A PNG, JPEG or WebP file, or an http(s) URL to download it from.
        #[arg(long, value_name = "FILE|URL")]
        avatar: Option<String>,
    },
    /// Sign out of the CLI (Nuphos Desktop stays signed in).
    Logout,
    /// Show who is signed in and where the session token is kept.
    Auth {
        #[command(subcommand)]
        command: AuthCommand,
    },
    /// Install the newest release over this binary.
    Update,
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum Switch {
    On,
    Off,
}

#[derive(Subcommand)]
enum TriggersCommand {
    /// What a Trigger spent over the last 7 days (its id or name).
    Usage { trigger: String },
}

#[derive(Subcommand)]
enum VaultCommand {
    /// Add this device to your vault. The first device joins at once; later ones wait for approval.
    Enroll {
        /// The name the device list shows (default: the hostname).
        #[arg(long)]
        name: Option<String>,
    },
    /// List your devices with their fingerprints; `*` marks this one.
    Devices,
    /// Let a pending device read your vault, after checking its fingerprint.
    Approve {
        device: String,
        /// Skip the fingerprint confirmation.
        #[arg(long)]
        yes: bool,
    },
    /// Remove a device. Items are not re-keyed.
    RemoveDevice { device: String },
    /// Save an item; the value is read from stdin.
    Set { name: String },
    /// Print an item's value.
    Get {
        name: String,
        /// On a computer added from Desktop: read with its device credential, without signing in.
        #[arg(long)]
        computer: bool,
        /// With --computer: whose vault (default: the computer's owner).
        #[arg(long, requires = "computer")]
        user: Option<String>,
    },
    /// List item names.
    List,
    /// Delete an item.
    Rm { name: String },
    /// Make this computer's vault key and print its public key (Desktop's "Add to Vault" runs it).
    #[command(hide = true)]
    Keygen {
        #[arg(long)]
        user: String,
    },
    /// On a computer added from Desktop: print the fingerprint to compare when approving it. Run it
    /// on the computer itself or over your own SSH.
    Fingerprint {
        /// Whose vault the computer was added to (default: the computer's owner).
        #[arg(long)]
        user: Option<String>,
    },
    /// The team key of an end-to-end encrypted team, held by your enrolled devices.
    Team {
        #[command(subcommand)]
        command: TeamKeyCommand,
    },
}

#[derive(Subcommand)]
enum TeamKeyCommand {
    /// Who holds the team key, whether this device does, and whether it is backed up.
    Status,
    /// Ask for the team key on this device, and show the code an administrator approves it with.
    Join,
    /// As an administrator, give a pending device the team key, with the code it shows.
    Approve {
        recipient: String,
        /// The code; without it, the command asks.
        code: Option<String>,
    },
    /// On a computer added from Desktop: show the code an administrator approves it with. Run it
    /// on the computer itself or over your own SSH. --team takes the team's id.
    Code {
        /// Whose vault the computer was added to (default: the computer's owner).
        #[arg(long)]
        user: Option<String>,
    },
    /// On a computer: print the team key's versions as JSON, read with its device credential
    /// (`nuphos agent` runs it for an encrypted team's turns).
    #[command(hide = true)]
    Keys,
}

#[derive(Subcommand)]
enum TokenCommand {
    /// Device sign-ins and agent tokens, newest first.
    List,
    /// Revoke the token with this id; whatever uses it is signed out.
    Revoke { id: String },
}

#[derive(Subcommand)]
enum AuthCommand {
    /// Who is signed in, and where the session token is kept.
    Status,
    /// The accounts signed in to Nuphos Desktop, and which one the CLI uses.
    List,
    /// Use a Nuphos Desktop account (its email or key) as the CLI's sign-in.
    Switch {
        /// Not `account`: that id is the global `--account` option's.
        #[arg(value_name = "ACCOUNT")]
        selector: String,
    },
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    match run(args).await {
        Ok(code) => std::process::exit(code),
        Err(e) => {
            eprintln!("nuphos: {}", render::clean(&format!("{e:#}")));
            std::process::exit(1);
        }
    }
}

/// `agents NAME` alone used to change the default runtime for every new task,
/// which is what a forgotten `--session` did silently.
fn check_runtime_pick(command: &Option<Command>) -> Result<()> {
    if let Some(Command::Runtime { name: Some(name), session: None, make_default: false, login: false }) = command {
        let name = render::clean(name);
        bail!("pass `--session ID` to move a task to {name}, or `--default` to start every new task on it");
    }
    Ok(())
}

async fn run(args: Args) -> Result<i32> {
    check_runtime_pick(&args.command)?;
    let interactive = matches!(args.command, None | Some(Command::Resume { .. }));
    if interactive && !(std::io::stdin().is_terminal() && std::io::stdout().is_terminal()) {
        bail!("the TUI needs a terminal; use `nuphos exec` to send a message from a script");
    }
    if let Some(selector) = &args.account {
        // Not for the sign-in itself, nor for `agent`, which hosts this computer
        // with the CLI's saved sign-in rather than running one command.
        if matches!(
            args.command,
            Some(Command::Login { .. } | Command::Logout | Command::Auth { .. } | Command::Agent { .. })
        ) {
            bail!(
                "--account runs one command as a desktop account; for the CLI's own sign-in use `nuphos auth switch`"
            );
        }
        config::use_account(accounts::find(accounts::desktop_accounts(), selector)?.sign_in()?);
    }
    match &args.command {
        Some(Command::Logout) => {
            login::logout().await?;
            println!("Signed out of Nuphos.");
            return Ok(0);
        }
        Some(Command::Update) => return update::update().await,
        Some(Command::Auth { command }) => return auth(command, args.json).await,
        Some(Command::Agent { allow_custom_acp: Some(switch), .. }) => {
            println!("{}", agent::allow_custom_acp(&agent::agent_home()?, matches!(switch, Switch::On))?);
            return Ok(0);
        }
        Some(Command::Agent { join, .. }) => {
            let join = agent::join_token(join.as_deref())?;
            // A joined computer has its own credential; only the session needs signing in.
            if join.is_none() && !agent::joined() {
                sign_in(std::io::stdin().is_terminal()).await?;
            }
            if service::wanted() {
                return service::install(join.as_deref());
            }
            return agent::run(join).await;
        }
        Some(Command::Login { device, token }) => {
            let api_url = config::api_url();
            let session = match token.as_deref() {
                Some(token) => login::with_token(&api_url, &read_secret(token)?).await?,
                None => login::login(&api_url, *device).await?,
            };
            println!("Signed in as {}.", who(&session));
            return Ok(0);
        }
        // A computer added to a vault from Desktop needs no sign-in of its own.
        Some(Command::Vault { command: VaultCommand::Keygen { user } }) => return vault::keygen(user).map(|_| 0),
        Some(Command::Vault { command: VaultCommand::Fingerprint { user } }) => {
            return vault::fingerprint_on_computer(user.clone()).map(|_| 0);
        }
        Some(Command::Vault { command: VaultCommand::Get { name, computer: true, user } }) => {
            return vault::get_on_computer(name, user.clone()).await.map(|_| 0);
        }
        Some(Command::Vault { command: VaultCommand::Team { command: TeamKeyCommand::Keys } }) => {
            let team = args.team.as_deref().ok_or_else(|| anyhow::anyhow!("--team is required"))?;
            return vault::team_keys_on_computer(team).await.map(|_| 0);
        }
        Some(Command::Vault { command: VaultCommand::Team { command: TeamKeyCommand::Code { user } } }) => {
            let team = args.team.as_deref().ok_or_else(|| anyhow::anyhow!("--team is required"))?;
            return vault::team_code_on_computer(team, user.clone()).map(|_| 0);
        }
        Some(Command::Token { command }) => {
            let (api, _, _) = sign_in(false).await?;
            return token(&api, command, args.json).await;
        }
        Some(Command::AgentProfile { name, avatar }) => {
            let (api, _, _) = sign_in(false).await?;
            return agent_profile(&api, name.as_deref(), avatar.as_deref(), args.json).await;
        }
        Some(Command::Resume { session }) => return tui(app::Start::Resume(session.clone()), args.team).await,
        None => return tui(app::Start::New, args.team).await,
        _ => {}
    }

    let (api, me, teams) = sign_in(false).await?;
    let me_id = shared::user_id(&me);
    let mut prefs = config::read_prefs();
    if let Some(Command::Team { name: Some(name), create: true }) = &args.command {
        let team = shared::create_team(&api, &mut prefs, name).await?;
        if args.json {
            println!("{}", serde_json::to_string_pretty(&team)?);
        } else {
            println!("Created team {}; it is now the default.", shared::label(&team));
        }
        return Ok(0);
    }
    let team = shared::pick_team(&teams, &prefs, args.team.as_deref())?;
    if args.team.is_none() {
        shared::remember_team(&mut prefs, &team);
    }
    let mut ctx = cli::Ctx { api, me_id, team, prefs, json: args.json };

    match args.command {
        Some(Command::Exec { prompt, session, runtime, approve }) => {
            let prompt = match prompt.filter(|p| p != "-") {
                Some(p) => p,
                None => {
                    let mut text = String::new();
                    std::io::stdin().read_to_string(&mut text)?;
                    text
                }
            };
            if prompt.trim().is_empty() {
                bail!("nothing to send: pass a PROMPT or pipe one on stdin");
            }
            cli::exec(&mut ctx, prompt.trim().to_string(), session, runtime, approve).await
        }
        Some(Command::Conversations { query }) => cli::conversations(&ctx, query.as_deref()).await.map(|_| 0),
        Some(Command::Triggers { command: Some(TriggersCommand::Usage { trigger }), .. }) => {
            triggers::usage(&ctx, &trigger).await.map(|_| 0)
        }
        Some(Command::Triggers { session, .. }) => triggers::list(&ctx, session.as_deref()).await.map(|_| 0),
        Some(Command::Vault { command }) => match command {
            VaultCommand::Enroll { name } => vault::enroll(&ctx, name).await,
            VaultCommand::Devices => vault::devices(&ctx).await,
            VaultCommand::Approve { device, yes } => vault::approve(&ctx, &device, yes).await,
            VaultCommand::RemoveDevice { device } => vault::remove_device(&ctx, &device).await,
            VaultCommand::Set { name } => vault::set(&ctx, &name).await,
            VaultCommand::Get { name, .. } => vault::get(&ctx, &name).await,
            VaultCommand::Keygen { .. } | VaultCommand::Fingerprint { .. } => unreachable!("handled before sign-in"),
            VaultCommand::List => vault::list(&ctx).await,
            VaultCommand::Rm { name } => vault::remove(&ctx, &name).await,
            VaultCommand::Team { command: TeamKeyCommand::Status } => vault::team_status(&ctx).await,
            VaultCommand::Team { command: TeamKeyCommand::Join } => vault::team_join(&ctx).await,
            VaultCommand::Team { command: TeamKeyCommand::Approve { recipient, code } } => {
                vault::team_approve(&ctx, &recipient, code).await
            }
            VaultCommand::Team { command: TeamKeyCommand::Code { .. } | TeamKeyCommand::Keys } => {
                unreachable!("handled before sign-in")
            }
        }
        .map(|_| 0),
        Some(Command::Team { name, .. }) => cli::team(&mut ctx, name).await.map(|_| 0),
        Some(Command::Runtime { name: Some(name), login: true, .. }) => {
            cli::login_runtime(&ctx, &name).await.map(|_| 0)
        }
        Some(Command::Runtime { name, session, make_default, .. }) => {
            cli::runtime(&mut ctx, name, session, make_default).await.map(|_| 0)
        }
        Some(Command::Bots { name, create, token, avatar, runtime }) => {
            bots::bots(&ctx, name, create, token, avatar, runtime).await.map(|_| 0)
        }
        Some(Command::Model { value, effort, session }) => {
            cli::model(&mut ctx, value, effort, session).await.map(|_| 0)
        }
        Some(Command::Stop { session }) => cli::stop(&ctx, &session).await.map(|_| 0),
        Some(
            Command::Agent { .. }
            | Command::Login { .. }
            | Command::Token { .. }
            | Command::AgentProfile { .. }
            | Command::Logout
            | Command::Auth { .. }
            | Command::Update
            | Command::Resume { .. },
        )
        | None => Ok(0),
    }
}

/// `nuphos auth status`: read locally, without checking the token with the
/// backend. There is deliberately no command that prints the token: the
/// keychain trusts this binary, so it would hand the token to any process.
async fn auth(command: &AuthCommand, json: bool) -> Result<i32> {
    match command {
        AuthCommand::Status => {
            let session = config::read_session();
            if session.token.is_none() {
                eprintln!("nuphos: not signed in; run `nuphos login`");
                return Ok(1);
            }
            println!("Signed in as {}", who(&session));
            println!("API: {}", config::api_url());
            println!("Token: {}", config::token_storage(&session));
        }
        AuthCommand::List => {
            // From the file: listing never needs a token, nor the keychain.
            let session = config::saved_session();
            // NUPHOS_CLI_TOKEN outranks the saved sign-in: commands use it, and
            // which account it is is not known without asking the backend.
            let from_env = config::env_token_set();
            let cli = if from_env { None } else { accounts::key_of(&session) };
            let desktop = accounts::desktop_accounts();
            if json {
                let rows: Vec<Value> = desktop
                    .iter()
                    .map(|a| {
                        serde_json::json!({
                            "key": a.key, "api": a.api, "who": a.who,
                            "desktopActive": a.active, "cli": cli.as_deref() == Some(a.key.as_str()),
                        })
                    })
                    .collect();
                println!("{}", serde_json::json!({ "cli": cli, "cliFromEnv": from_env, "desktop": rows }));
                return Ok(0);
            }
            match &cli {
                _ if from_env => {
                    println!("CLI: the NUPHOS_CLI_TOKEN environment variable (`nuphos team` checks whose it is)")
                }
                Some(key) => println!("CLI: {} ({})", who(&session), render::clean(key)),
                None => println!("CLI: not signed in"),
            }
            println!("Nuphos Desktop:{}", if desktop.is_empty() { " no accounts signed in" } else { "" });
            for a in &desktop {
                let marks = [
                    a.active.then_some("in use on Desktop"),
                    (cli.as_deref() == Some(a.key.as_str())).then_some("CLI"),
                ];
                let marks: Vec<&str> = marks.into_iter().flatten().collect();
                let marks = if marks.is_empty() { String::new() } else { format!("  [{}]", marks.join(", ")) };
                println!("  {}  {}{marks}", render::clean(&a.who), render::clean(&a.key));
            }
        }
        AuthCommand::Switch { selector } => {
            let target = accounts::find(accounts::desktop_accounts(), selector)?;
            // The environment's endpoint outranks the saved one: every later
            // command would send this account's token to that backend instead.
            let env_api = config::env_api_override();
            if accounts::override_conflicts(env_api.as_deref(), &target.api) {
                bail!(
                    "NUPHOS_API_URL points at {}, not {}'s backend ({}); unset it to switch to that account",
                    render::clean(env_api.as_deref().unwrap_or_default()),
                    render::clean(&target.who),
                    render::clean(&target.api)
                );
            }
            let signed = target.sign_in()?;
            let token = signed.token.as_deref().unwrap_or_default();
            // Checked with its own backend, then saved with it: the CLI talks
            // to that backend from now on.
            let session = login::with_desktop_token(&target.api, token).await?;
            println!("The CLI now uses {} on {}.", who(&session), render::clean(&target.api));
        }
    }
    Ok(0)
}

/// "Grok Bot, an agent of Yuanlin" for an agent token, else the user. Not
/// known locally for `NUPHOS_CLI_TOKEN`, which nothing has checked yet.
fn who(session: &config::Session) -> String {
    if session.from_env {
        return "whoever NUPHOS_CLI_TOKEN belongs to (not checked locally; `nuphos team` checks it)".to_string();
    }
    let user = session.user_info.as_ref().and_then(|u| u["email"].as_str()).or(session.user.as_deref());
    let user = render::clean(user.unwrap_or("unknown"));
    match &session.cli_token {
        Some(t) if t["kind"] == "agent" => {
            format!("{}, an agent of {user}", render::clean(t["name"].as_str().unwrap_or("?")))
        }
        _ => user,
    }
}

/// `-` reads the value from stdin, so it never lands in the shell history.
fn read_secret(value: &str) -> Result<String> {
    let value = if value == "-" {
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text)?;
        text
    } else {
        value.to_string()
    };
    let value = value.trim().to_string();
    if value.is_empty() {
        bail!("no token given");
    }
    Ok(value)
}

/// `nuphos token list | revoke ID`.
async fn token(api: &Api, command: &TokenCommand, json: bool) -> Result<i32> {
    match command {
        TokenCommand::List => {
            let tokens = api.cli_tokens().await?;
            if json {
                println!("{}", serde_json::to_string_pretty(&tokens)?);
                return Ok(0);
            }
            for t in &tokens {
                let used = t["lastUsedAt"].as_str().unwrap_or("never");
                println!(
                    "{}  {:<8}  {}  last used {}",
                    render::clean(t["id"].as_str().unwrap_or_default()),
                    render::clean(t["kind"].as_str().unwrap_or_default()),
                    render::clean(t["name"].as_str().unwrap_or_default()),
                    render::clean(used),
                );
            }
        }
        TokenCommand::Revoke { id } => {
            if id.len() != 24 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
                bail!("not a token id; `nuphos token list` shows them");
            }
            api.revoke_cli_token(id).await?;
            println!("Revoked {}.", render::clean(id));
        }
    }
    Ok(0)
}

/// `nuphos agent-profile --name NAME --avatar FILE|URL`: the backend accepts
/// this only from an agent token, and only for that token.
async fn agent_profile(api: &Api, name: Option<&str>, avatar: Option<&str>, json: bool) -> Result<i32> {
    let mut profile = Value::Null;
    if let Some(name) = name {
        profile = api.set_agent_name(name.trim()).await?["cliToken"].take();
    }
    if let Some(avatar) = avatar {
        profile = api.set_agent_avatar(read_avatar(avatar).await?).await?["cliToken"].take();
    }
    if json {
        println!("{}", serde_json::to_string_pretty(&profile)?);
    } else {
        let name = render::clean(profile["name"].as_str().unwrap_or_default());
        match profile["avatarUrl"].as_str() {
            Some(url) => println!("This agent is now {name}, with avatar {}.", render::clean(url)),
            None => println!("This agent is now {name}."),
        }
    }
    Ok(0)
}

/// The backend's avatar limit; reading stops once an image is larger.
const MAX_AVATAR_BYTES: usize = 2 * 1024 * 1024;

/// An avatar image from a file or an http(s) URL, at most `MAX_AVATAR_BYTES`.
async fn read_avatar(source: &str) -> Result<Vec<u8>> {
    let too_large = || anyhow::anyhow!("the image is over 2 MB");
    let mut image = Vec::new();
    if source.starts_with("https://") || source.starts_with("http://") {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build()?;
        let mut response = client.get(source).send().await?.error_for_status()?;
        while let Some(chunk) = response.chunk().await? {
            if image.len() + chunk.len() > MAX_AVATAR_BYTES {
                return Err(too_large());
            }
            image.extend_from_slice(&chunk);
        }
    } else {
        let file = std::fs::File::open(source).with_context(|| format!("reading {source}"))?;
        file.take(MAX_AVATAR_BYTES as u64 + 1).read_to_end(&mut image)?;
        if image.len() > MAX_AVATAR_BYTES {
            return Err(too_large());
        }
    }
    Ok(image)
}

/// Opens the TUI at once; it signs in and picks the team behind a loading
/// state. Only a missing session waits, for the browser sign-in.
async fn tui(start: app::Start, team: Option<String>) -> Result<i32> {
    let api_url = config::api_url();
    let mut session = config::read_session();
    if session.token.is_none() {
        session = login::login(&api_url, false).await?;
    }
    let token = session.token.clone().unwrap_or_default();
    let app = app::App::new(Api::new(api_url, token), config::read_prefs());
    if let Some((team_id, session_id)) = app.run(start, team, session).await? {
        let web = std::env::var("NUPHOS_WEB_URL").unwrap_or_else(|_| "https://nuphos.ai".into());
        let path = render::clean(&format!("/teams/{team_id}/agent/{session_id}"));
        println!("Task: {}{path}", web.trim_end_matches('/'));
        println!("Continue with: nuphos resume {}", render::clean(&session_id));
    }
    Ok(0)
}

/// The desktop's session, checked with `/auth/me`, with me and my teams
/// fetched together since every command needs both. The TUI signs in through
/// the browser when there is none; commands fail instead, since nobody may be
/// there to finish a browser sign-in.
async fn sign_in(interactive: bool) -> Result<(Api, Value, Vec<Value>)> {
    let api_url = config::api_url();
    let session = config::read_session();
    if let Some(token) = session.token.clone() {
        let api = Api::new(api_url.clone(), token);
        match tokio::try_join!(api.me(), api.teams()) {
            Ok((me, teams)) => return Ok((api, me, teams)),
            // Expired or signed out elsewhere.
            Err(e) if e.is_rejected_token() => {
                if !config::forget_rejected(&session)? {
                    bail!("your sign-in changed while this command ran; run it again");
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    if !interactive {
        bail!("not signed in; run `nuphos login` (it can use Nuphos Desktop's sign-in)");
    }
    let session = login::login(&api_url, false).await?;
    let api = Api::new(api_url, session.token.unwrap_or_default());
    let (me, teams) = tokio::try_join!(api.me(), api.teams())?;
    Ok((api, me, teams))
}

#[cfg(test)]
mod avatar_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A chunked response that never ends must stop at the limit, not buffer forever.
    #[tokio::test]
    async fn an_endless_chunked_image_stops_at_the_limit() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/a.png", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request).await;
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n").await;
            let chunk = format!("{:x}\r\n{}\r\n", 64 * 1024, "x".repeat(64 * 1024));
            while socket.write_all(chunk.as_bytes()).await.is_ok() {}
        });
        let error = read_avatar(&url).await.unwrap_err();
        assert!(error.to_string().contains("over 2 MB"), "{error}");
    }

    #[tokio::test]
    async fn a_file_over_the_limit_is_refused() {
        let path = std::env::temp_dir().join(format!("nuphos-avatar-{}.png", std::process::id()));
        std::fs::write(&path, vec![0u8; MAX_AVATAR_BYTES + 1]).unwrap();
        let result = read_avatar(path.to_str().unwrap()).await;
        std::fs::remove_file(&path).unwrap();
        assert!(result.unwrap_err().to_string().contains("over 2 MB"));
        let small = std::env::temp_dir().join(format!("nuphos-avatar-ok-{}.png", std::process::id()));
        std::fs::write(&small, b"png").unwrap();
        assert_eq!(read_avatar(small.to_str().unwrap()).await.unwrap(), b"png");
        std::fs::remove_file(&small).unwrap();
    }
}

#[cfg(test)]
mod account_args {
    use clap::Parser;

    use super::{Args, AuthCommand, Command};

    #[test]
    fn auth_switch_names_its_account_without_setting_the_global_flag() {
        let args = Args::try_parse_from(["nuphos", "auth", "switch", "alex@example.com"]).unwrap();
        assert!(args.account.is_none());
        match args.command {
            Some(Command::Auth { command: AuthCommand::Switch { selector } }) => {
                assert_eq!(selector, "alex@example.com")
            }
            _ => panic!("not auth switch"),
        }
        let args = Args::try_parse_from(["nuphos", "--account", "sam@example.com", "team"]).unwrap();
        assert_eq!(args.account.as_deref(), Some("sam@example.com"));
    }
}

#[cfg(test)]
mod runtime_args {
    use clap::Parser;

    use super::{check_runtime_pick, Args, Command};

    fn check(argv: &[&str]) -> anyhow::Result<()> {
        check_runtime_pick(&Args::try_parse_from(argv)?.command)
    }

    #[test]
    fn managed_creation_is_no_longer_a_command() {
        for command in ["agents", "runtime"] {
            assert!(Args::try_parse_from(["nuphos", command, "codex", "--create"]).is_err());
            let args = Args::try_parse_from(["nuphos", command, "Codex", "--login"]).unwrap();
            assert!(matches!(args.command, Some(Command::Runtime { login: true, .. })));
        }
        assert!(Args::try_parse_from(["nuphos", "team", "Acme", "--create"]).is_ok());
    }

    #[test]
    fn a_runtime_name_without_session_or_default_changes_nothing() {
        let error = check(&["nuphos", "agents", "Codex"]).unwrap_err().to_string();
        assert!(error.contains("--session") && error.contains("--default"), "{error}");
    }

    #[test]
    fn listing_moving_defaulting_and_signing_in_still_parse() {
        for argv in [
            &["nuphos", "agents"][..],
            &["nuphos", "agents", "Codex", "--session", "abc"],
            &["nuphos", "agents", "Codex", "--default"],
            &["nuphos", "agents", "Codex", "--login"],
            &["nuphos", "runtime", "Codex", "--default"],
        ] {
            check(argv).unwrap_or_else(|e| panic!("{argv:?}: {e}"));
        }
    }

    #[test]
    fn default_does_not_combine_with_a_session() {
        assert!(Args::try_parse_from(["nuphos", "agents", "Codex", "--default", "--session", "abc"]).is_err());
        assert!(Args::try_parse_from(["nuphos", "agents", "--default"]).is_err());
    }
}

#[cfg(test)]
mod triggers_args {
    use clap::Parser;

    use super::{Args, Command, TriggersCommand};

    #[test]
    fn a_task_id_lists_its_triggers_and_usage_stays_a_subcommand() {
        let args = Args::try_parse_from(["nuphos", "triggers", "sess-1"]).unwrap();
        assert!(matches!(args.command, Some(Command::Triggers { session: Some(s), command: None }) if s == "sess-1"));
        let args = Args::try_parse_from(["nuphos", "triggers"]).unwrap();
        assert!(matches!(args.command, Some(Command::Triggers { session: None, command: None })));
        let args = Args::try_parse_from(["nuphos", "triggers", "usage", "Nightly"]).unwrap();
        assert!(matches!(
            args.command,
            Some(Command::Triggers { session: None, command: Some(TriggersCommand::Usage { trigger }) }) if trigger == "Nightly"
        ));
    }
}

#[cfg(test)]
mod vault_args {
    use clap::Parser;

    use super::{Args, Command, TeamKeyCommand, VaultCommand};

    #[test]
    fn vault_subcommands_parse() {
        let args = Args::try_parse_from(["nuphos", "vault", "approve", "dev-1", "--yes"]).unwrap();
        assert!(matches!(
            args.command,
            Some(Command::Vault { command: VaultCommand::Approve { device, yes: true } }) if device == "dev-1"
        ));
        let args = Args::try_parse_from(["nuphos", "vault", "remove-device", "dev-1"]).unwrap();
        assert!(matches!(args.command, Some(Command::Vault { command: VaultCommand::RemoveDevice { .. } })));
        let args = Args::try_parse_from(["nuphos", "vault", "set", "token"]).unwrap();
        assert!(
            matches!(args.command, Some(Command::Vault { command: VaultCommand::Set { name } }) if name == "token")
        );
        let args = Args::try_parse_from(["nuphos", "vault", "team", "approve", "r-1", "2PRD-4PP1"]).unwrap();
        assert!(matches!(
            args.command,
            Some(Command::Vault { command: VaultCommand::Team { command: TeamKeyCommand::Approve { recipient, code: Some(code) } } })
                if recipient == "r-1" && code == "2PRD-4PP1"
        ));
        let args = Args::try_parse_from(["nuphos", "vault", "team", "status"]).unwrap();
        assert!(matches!(args.command, Some(Command::Vault { command: VaultCommand::Team { .. } })));
    }

    #[test]
    fn a_computer_reads_without_signing_in_and_names_whose_vault() {
        let args = Args::try_parse_from(["nuphos", "vault", "get", "token", "--computer", "--user", "u1"]).unwrap();
        assert!(matches!(
            args.command,
            Some(Command::Vault { command: VaultCommand::Get { computer: true, user: Some(u), .. } }) if u == "u1"
        ));
        assert!(Args::try_parse_from(["nuphos", "vault", "get", "token", "--user", "u1"]).is_err());
        let args = Args::try_parse_from(["nuphos", "vault", "keygen", "--user", "u1"]).unwrap();
        assert!(
            matches!(args.command, Some(Command::Vault { command: VaultCommand::Keygen { user } }) if user == "u1")
        );
        let args = Args::try_parse_from(["nuphos", "vault", "fingerprint"]).unwrap();
        assert!(matches!(args.command, Some(Command::Vault { command: VaultCommand::Fingerprint { user: None } })));
        let args = Args::try_parse_from(["nuphos", "vault", "team", "keys", "--team", "t1"]).unwrap();
        assert!(matches!(
            args.command,
            Some(Command::Vault { command: VaultCommand::Team { command: TeamKeyCommand::Keys } })
        ));
        assert_eq!(args.team.as_deref(), Some("t1"));
        let args = Args::try_parse_from(["nuphos", "vault", "team", "code", "--team", "t1", "--user", "u1"]).unwrap();
        assert!(matches!(
            args.command,
            Some(Command::Vault { command: VaultCommand::Team { command: TeamKeyCommand::Code { user: Some(u) } } }) if u == "u1"
        ));
    }
}
