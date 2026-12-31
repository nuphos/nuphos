//! `nuphos agent` runs the host as a service, so it keeps running after the terminal
//! closes and starts again after a crash or a reboot: the systemd user service
//! `nuphos-agent` on Linux, the LaunchAgent `ai.nuphos.agent` on macOS. Run by a
//! service manager, or on Linux without one, the host runs in the foreground.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};

use crate::agent;
use crate::config::write_private;

pub const UNIT: &str = "nuphos-agent.service";

/// The LaunchAgent's label; launchd hands it to the job as XPC_SERVICE_NAME.
const LABEL: &str = "ai.nuphos.agent";

/// What the service needs from the shell that installed it. HOME keeps the agent's data
/// where that shell keeps it: launchd and systemd would start the service in the
/// account's own home. PATH finds node, claude and codex.
const FORWARD: [&str; 5] = ["HOME", "PATH", "NUPHOS_API_URL", "NUPHOS_DOWNLOAD_URL", "NUPHOS_AGENT_HOME"];

/// How the shell reaches the network from behind a proxy or a TLS-inspecting gateway. The CLI's
/// downloads and the host read these, and the host passes the names network-env.mjs in the runtime
/// lists on to the agents. NODE_USE_ENV_PROXY is for the host's own Node only. A proxy URL may hold
/// a password, which the service's 0600 files keep from other users.
const NETWORK: [&str; 11] = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
    "NODE_USE_ENV_PROXY",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
];

/// The agents' own model provider, set where `nuphos agent` is run: the variables Claude Code,
/// Codex and Antigravity read, which the host passes on to them. The same list as
/// host-provider.ts in the desktop app; the service's files are 0600, as they may hold these keys.
const PROVIDER: [&str; 31] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "CLAUDE_CODE_USE_BEDROCK",
    "AWS_REGION",
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_BEARER_TOKEN_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "ANTHROPIC_VERTEX_PROJECT_ID",
    "CLOUD_ML_REGION",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "CLAUDE_CODE_USE_FOUNDRY",
    "ANTHROPIC_FOUNDRY_API_KEY",
    "ANTHROPIC_FOUNDRY_RESOURCE",
    "ANTHROPIC_FOUNDRY_BASE_URL",
    "OPENAI_BASE_URL",
    "OPENAI_API_KEY",
    "AGY_ADC_AUTH",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GEMINI_API_KEY",
    "GOOGLE_GEMINI_BASE_URL",
];

/// The service's environment: the installing shell's values of FORWARD, NETWORK and PROVIDER.
fn service_env(var: impl Fn(&str) -> Option<String>) -> Vec<(&'static str, String)> {
    FORWARD.iter().chain(&NETWORK).chain(&PROVIDER).filter_map(|key| var(key).map(|value| (*key, value))).collect()
}

/// How long a join may take before the install reports it as not joined.
const JOIN_WAIT: Duration = Duration::from_secs(60);

/// Whether this run should install the service rather than run the host itself.
/// A unit's own process, this service's or a hand-written one's, has INVOCATION_ID
/// and the service manager as its parent. A shell a terminal service started has
/// only the first, and a process `setsid` left to PID 1 only the second.
pub fn wanted() -> bool {
    if cfg!(target_os = "macos") {
        return !running();
    }
    cfg!(target_os = "linux")
        && !running()
        && systemctl(&["show-environment"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
}

/// Whether this process is a service's own: the LaunchAgent's, or a systemd unit's.
pub fn running() -> bool {
    if cfg!(target_os = "macos") {
        return std::env::var("XPC_SERVICE_NAME").as_deref() == Ok(LABEL);
    }
    std::env::var_os("INVOCATION_ID").is_some()
        && is_manager(&std::fs::read_to_string("/proc/self/stat").unwrap_or_default())
}

/// Writes the unit and its environment, (re)starts the service and, given a join
/// token, waits until the computer has joined.
pub fn install(join: Option<&str>) -> Result<i32> {
    if cfg!(target_os = "macos") {
        return install_launch_agent(join);
    }
    let config = config_home()?;
    let unit_path = config.join("systemd/user").join(UNIT);
    let env_path = config.join("nuphos/agent.env");
    let forwarded = service_env(|key| std::env::var(key).ok());
    write(&env_path, &env_file(&forwarded, join))?;
    write(&unit_path, &unit(&std::env::current_exe()?, &env_path))?;
    for args in [&["daemon-reload"][..], &["enable", "--quiet", UNIT], &["restart", UNIT]] {
        if !systemctl(args).status().is_ok_and(|s| s.success()) {
            bail!("`systemctl --user {}` failed", args.join(" "));
        }
    }
    if join.is_some() {
        let joined = wait_for_join();
        if joined {
            // The token works once; the credential it left replaces it. Until then a
            // restart may still need it.
            write(&env_path, &env_file(&forwarded, None))?;
        } else {
            eprintln!("The agent did not join Nuphos. Its log: journalctl --user -u nuphos-agent");
            let _ = Command::new("journalctl").args(["--user", "-u", UNIT, "-n", "20", "--no-pager"]).status();
            return Ok(1);
        }
    }
    println!("The agent runs as the systemd user service nuphos-agent and starts again after a restart.");
    println!("Log: journalctl --user -u nuphos-agent -f    Stop: systemctl --user disable --now nuphos-agent");
    if !lingering() {
        eprintln!(
            "It starts at boot only once you sign in to this computer. To start it at boot, run: sudo loginctl enable-linger {}",
            std::env::var("USER").unwrap_or_else(|_| "$USER".into())
        );
    }
    Ok(0)
}

/// Restarts the service on the newest CLI after `nuphos update`, when it runs.
pub fn restart_if_active() {
    if cfg!(target_os = "macos") {
        let job = format!("{}/{LABEL}", gui_domain());
        if launchctl(&["print", &job]).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()) {
            println!("Restarting the {LABEL} LaunchAgent on the new version.");
            let _ = launchctl(&["kickstart", "-k", &job]).status();
        }
        return;
    }
    if cfg!(target_os = "linux") && systemctl(&["is-active", "--quiet", UNIT]).status().is_ok_and(|s| s.success()) {
        println!("Restarting the nuphos-agent service on the new version.");
        let _ = systemctl(&["restart", UNIT]).status();
    }
}

/// The LaunchAgent in ~/Library/LaunchAgents, loaded into this user's desktop session.
/// It starts at that user's sign-in, which the Mac's screen needs too; without a desktop
/// session (only SSH) it starts at the next sign-in.
fn install_launch_agent(join: Option<&str>) -> Result<i32> {
    let home = PathBuf::from(std::env::var_os("HOME").context("HOME is not set")?);
    let plist_path = home.join("Library/LaunchAgents").join(format!("{LABEL}.plist"));
    let log = home.join("Library/Logs/nuphos-agent.log");
    let forwarded = service_env(|key| std::env::var(key).ok());
    let exe = std::env::current_exe()?;
    write(&plist_path, &plist(&exe, &forwarded, join, &log))?;
    let domain = gui_domain();
    // Replaces a job loaded from an earlier install; not loaded is fine.
    let _ = launchctl(&["bootout", &format!("{domain}/{LABEL}")]).stderr(Stdio::null()).status();
    let plist_arg = plist_path.display().to_string();
    if !launchctl(&["bootstrap", &domain, &plist_arg]).status().is_ok_and(|s| s.success()) {
        println!("Nobody is signed in to this Mac's desktop, so the agent starts when you sign in.");
        println!("To start it at boot, turn on automatic login for this user.");
        return Ok(0);
    }
    if join.is_some() {
        if !wait_for_credential() {
            eprintln!("The agent did not join Nuphos. Its log: {}", log.display());
            return Ok(1);
        }
        // The token works once; the credential it left replaces it from the next start.
        write(&plist_path, &plist(&exe, &forwarded, None, &log))?;
    }
    println!("The agent runs as the LaunchAgent {LABEL} and starts again when you sign in to this Mac.");
    println!("Log: {}    Stop: launchctl bootout {domain}/{LABEL}", log.display());
    Ok(0)
}

fn gui_domain() -> String {
    let uid = Command::new("id").arg("-u").output().map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned());
    format!("gui/{}", uid.unwrap_or_default())
}

fn launchctl(args: &[&str]) -> Command {
    let mut command = Command::new("launchctl");
    command.args(args);
    command
}

/// Kept alive while it fails; a revoked computer exits 0 under launchd, which has no
/// RestartPreventExitStatus, so it is not started again.
fn plist(exe: &Path, vars: &[(&str, String)], join: Option<&str>, log: &Path) -> String {
    let escape = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let string = |text: &str| format!("<string>{}</string>", escape(text));
    let join = join.map(|token| ("NUPHOS_JOIN_TOKEN", token.to_owned()));
    let env: String = vars
        .iter()
        .cloned()
        .chain(join)
        .map(|(key, value)| format!("\t\t<key>{key}</key>{}\n", string(&value)))
        .collect();
    let log = string(&log.display().to_string());
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n<dict>\n\
         \t<key>Label</key>{}\n\
         \t<key>ProgramArguments</key><array>{}<string>agent</string></array>\n\
         \t<key>EnvironmentVariables</key>\n\t<dict>\n{env}\t</dict>\n\
         \t<key>RunAtLoad</key><true/>\n\
         \t<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n\
         \t<key>ThrottleInterval</key><integer>10</integer>\n\
         \t<key>StandardOutPath</key>{log}\n\
         \t<key>StandardErrorPath</key>{log}\n\
         </dict>\n</plist>\n",
        string(LABEL),
        string(&exe.display().to_string()),
    )
}

/// Whether the parent in `/proc/self/stat` is a systemd manager, the system's or a user's.
fn is_manager(stat: &str) -> bool {
    // The fields after the parenthesized command name: state, then the parent's pid.
    let parent = stat.rsplit_once(") ").and_then(|(_, rest)| rest.split(' ').nth(1));
    parent.is_some_and(|pid| {
        std::fs::read_to_string(format!("/proc/{pid}/comm")).is_ok_and(|comm| comm.trim_end() == "systemd")
    })
}

fn systemctl(args: &[&str]) -> Command {
    let mut command = Command::new("systemctl");
    command.arg("--user").args(args);
    command
}

fn config_home() -> Result<PathBuf> {
    match std::env::var_os("XDG_CONFIG_HOME").filter(|dir| !dir.is_empty()) {
        Some(dir) => Ok(PathBuf::from(dir)),
        None => Ok(PathBuf::from(std::env::var_os("HOME").context("HOME is not set")?).join(".config")),
    }
}

/// Mode 0600: the environment may hold the join token.
fn write(path: &Path, contents: &str) -> Result<()> {
    write_private(path, contents.as_bytes()).with_context(|| format!("could not write {}", path.display()))
}

/// Joined once the credential is there; not when the service stopped for good
/// (a refused token exits 78, which it does not restart after) or time ran out.
fn wait_for_join() -> bool {
    let deadline = Instant::now() + JOIN_WAIT;
    while Instant::now() < deadline {
        if agent::joined() {
            return true;
        }
        if systemctl(&["is-failed", "--quiet", UNIT]).status().is_ok_and(|s| s.success()) {
            return false;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    agent::joined()
}

/// Joined once the credential is there, within JOIN_WAIT.
fn wait_for_credential() -> bool {
    let deadline = Instant::now() + JOIN_WAIT;
    while Instant::now() < deadline {
        if agent::joined() {
            return true;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    agent::joined()
}

/// Without linger, a user's services start at their first sign-in, not at boot.
fn lingering() -> bool {
    let user = std::env::var("USER").unwrap_or_default();
    let linger = Command::new("loginctl").args(["show-user", &user, "--property=Linger", "--value"]).output();
    if linger.is_ok_and(|out| out.stdout.starts_with(b"yes")) {
        return true;
    }
    // Allowed without a password on some systems.
    Command::new("loginctl")
        .args(["--no-ask-password", "enable-linger"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn unit(exe: &Path, env: &Path) -> String {
    // `%` starts a specifier, and `$` a variable in ExecStart. ExecStart takes a quoted path;
    // EnvironmentFile takes the rest of the line.
    let path = |path: &Path| path.display().to_string().replace('%', "%%");
    let exe = path(exe).replace('$', "$$");
    format!(
        "[Unit]\nDescription=Nuphos local runtimes\n\n[Service]\nExecStart=\"{}\" agent\nEnvironmentFile=-{}\n\
         Restart=always\nRestartSec=10\nRestartPreventExitStatus=78\n\n[Install]\nWantedBy=default.target\n",
        exe,
        path(env),
    )
}

fn env_file(vars: &[(&str, String)], join: Option<&str>) -> String {
    let join = join.map(|token| ("NUPHOS_JOIN_TOKEN", token.to_owned()));
    vars.iter().cloned().chain(join).map(|(key, value)| format!("{key}={value}\n")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unit_restarts_until_the_computer_is_revoked() {
        let text = unit(Path::new("/home/a b/.local/bin/nuphos"), Path::new("/home/a b/.config/nuphos/agent.env"));
        assert!(text.contains("ExecStart=\"/home/a b/.local/bin/nuphos\" agent\n"));
        assert!(text.contains("EnvironmentFile=-/home/a b/.config/nuphos/agent.env\n"));
        assert!(text.contains("Restart=always\n"));
        assert!(text.contains("RestartPreventExitStatus=78\n"));
        assert!(text.contains("WantedBy=default.target\n"));
    }

    #[test]
    fn unit_escapes_specifiers() {
        assert!(unit(Path::new("/opt/100%/nuphos"), Path::new("/e")).contains("\"/opt/100%%/nuphos\""));
    }

    #[test]
    fn unit_escapes_variables_in_exec_start() {
        assert!(unit(Path::new("/opt/$x/nuphos"), Path::new("/e")).contains("\"/opt/$$x/nuphos\""));
    }

    #[test]
    fn a_shell_is_not_run_by_the_service_manager() {
        // This test's parent is cargo, not systemd; a stat without a parent is not one either.
        assert!(!is_manager(&std::fs::read_to_string("/proc/self/stat").unwrap_or_default()));
        assert!(!is_manager(""));
        assert!(!is_manager("12 (a) b) S"));
    }

    #[test]
    fn plist_keeps_the_agent_alive_with_the_token_only_when_given() {
        let vars = [("PATH", "/usr/bin:/bin".to_owned()), ("NUPHOS_API_URL", "https://a.dev/?x=1&y=<2>".to_owned())];
        let log = Path::new("/Users/a/Library/Logs/nuphos-agent.log");
        let text = plist(Path::new("/Users/a b/.local/bin/nuphos"), &vars, Some("nbj_1"), log);
        assert!(text.contains("<key>Label</key><string>ai.nuphos.agent</string>"));
        assert!(text.contains("<array><string>/Users/a b/.local/bin/nuphos</string><string>agent</string></array>"));
        assert!(text.contains("<key>NUPHOS_API_URL</key><string>https://a.dev/?x=1&amp;y=&lt;2&gt;</string>"));
        assert!(text.contains("<key>NUPHOS_JOIN_TOKEN</key><string>nbj_1</string>"));
        assert!(text.contains("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>"));
        assert!(!plist(Path::new("/n"), &vars, None, log).contains("NUPHOS_JOIN_TOKEN"));
    }

    #[test]
    fn the_service_keeps_the_home_it_was_installed_from() {
        // launchd and systemd start the service in the account's own home; installed from
        // another HOME, the agent's data has to stay there.
        let env = service_env(|key| (key == "HOME").then(|| "/tmp/isolated".to_owned()));
        assert_eq!(env, [("HOME", "/tmp/isolated".to_owned())]);
        let log = Path::new("/tmp/isolated/Library/Logs/nuphos-agent.log");
        assert!(plist(Path::new("/n"), &env, None, log).contains("<key>HOME</key><string>/tmp/isolated</string>"));
        assert!(env_file(&env, None).contains("HOME=/tmp/isolated\n"));
    }

    #[test]
    fn the_service_keeps_the_model_provider_only_when_set() {
        let shell = |key: &str| match key {
            "PATH" => Some("/usr/bin".to_owned()),
            "CLAUDE_CODE_USE_BEDROCK" => Some("1".to_owned()),
            "OPENAI_API_KEY" => Some("sk-test".to_owned()),
            "UNRELATED_TOKEN" => Some("other".to_owned()),
            _ => None,
        };
        let env = service_env(shell);
        assert_eq!(
            env,
            [
                ("PATH", "/usr/bin".to_owned()),
                ("CLAUDE_CODE_USE_BEDROCK", "1".to_owned()),
                ("OPENAI_API_KEY", "sk-test".to_owned())
            ]
        );
        assert_eq!(
            service_env(|key| (key == "PATH").then(|| "/usr/bin".to_owned())),
            [("PATH", "/usr/bin".to_owned())]
        );
    }

    #[test]
    fn the_service_keeps_the_proxy_and_ca_settings() {
        // Each is read in either case by some program the service runs, so each goes on as it was set.
        let shell = [
            ("HTTPS_PROXY", "http://user:pass@proxy.test:3128"),
            ("https_proxy", "http://lower.test:3128"),
            ("no_proxy", "localhost"),
            ("NODE_USE_ENV_PROXY", "1"),
            ("NODE_EXTRA_CA_CERTS", "/etc/ca.pem"),
            ("SSL_CERT_FILE", "/etc/ca-all.pem"),
        ];
        let env = service_env(|key| shell.iter().find(|(name, _)| *name == key).map(|(_, value)| value.to_string()));
        assert_eq!(env.len(), shell.len());
        for (key, value) in shell {
            assert!(env.contains(&(key, value.to_owned())), "{key} is missing: {env:?}");
        }
    }

    #[test]
    fn env_file_holds_the_token_only_when_given() {
        let vars = [("PATH", "/usr/bin:/bin".to_owned()), ("NUPHOS_API_URL", "https://api.dev".to_owned())];
        assert_eq!(env_file(&vars, None), "PATH=/usr/bin:/bin\nNUPHOS_API_URL=https://api.dev\n");
        assert!(env_file(&vars, Some("nbj_1")).ends_with("NUPHOS_JOIN_TOKEN=nbj_1\n"));
    }

    #[test]
    fn a_save_replaces_the_file_instead_of_rewriting_it() {
        use std::io::Read;
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent.env");
        std::fs::write(&path, "PATH=/old\n").unwrap();
        std::fs::set_permissions(&path, PermissionsExt::from_mode(0o644)).unwrap();
        let mut reader = std::fs::File::open(&path).unwrap();
        write(&path, "PATH=/new\n").unwrap();

        let mut seen = String::new();
        reader.read_to_string(&mut seen).unwrap();
        assert_eq!(seen, "PATH=/old\n");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "PATH=/new\n");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
