//! Sign-in and preferences on disk. The CLI's sign-in is `~/.config/nuphos/cli.yaml`
//! and the desktop app's is `desktop.yaml` beside it; each signs in and out on
//! its own, and `nuphos login` starts from the desktop's sign-in when there is
//! one. The token itself is in the keychain where there is one (`secret.rs`);
//! the file names the item.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::secret;

const DEFAULT_API_URL: &str = "https://api.nuphos.ai";

/// As the desktop's `Config` (`apps/desktop/electron/auth/config.ts`).
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Session {
    /// Filled from the keychain by `read_session`; written to the file only
    /// when there is no keychain.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// The keychain item holding the token, when it is there.
    #[serde(rename = "keychainAccount", skip_serializing_if = "Option::is_none")]
    pub keychain_account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(rename = "userInfo", skip_serializing_if = "Option::is_none")]
    pub user_info: Option<Value>,
    /// A device or agent token's own record (`kind`, `name`, `teamId`), when
    /// the session is one.
    #[serde(rename = "cliToken", default, skip_serializing_if = "Option::is_none")]
    pub cli_token: Option<Value>,
    /// The backend that issued the token. The CLI talks to it whatever
    /// `cli.api-url` says since: the desktop moves that file when it switches
    /// accounts, and a token is never sent to another backend.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    /// The token is `NUPHOS_CLI_TOKEN`, not the saved sign-in, which must then
    /// be left alone when the token fails.
    #[serde(skip)]
    pub from_env: bool,
    /// The token is a desktop account's, for this run only (`--account`).
    #[serde(skip)]
    pub from_account: bool,
}

/// The desktop account `--account` names, used instead of the saved sign-in
/// for this run.
static ACCOUNT: std::sync::OnceLock<Session> = std::sync::OnceLock::new();

/// Whether this run uses a desktop account (`--account`) instead of the saved sign-in.
pub fn running_as_account() -> bool {
    ACCOUNT.get().is_some()
}

/// Whether commands authenticate with `NUPHOS_CLI_TOKEN` instead of the saved sign-in.
pub fn env_token_set() -> bool {
    env_token().is_some()
}

/// `NUPHOS_CLI_TOKEN`, when set to something: an empty one is ignored everywhere.
fn env_token() -> Option<String> {
    std::env::var("NUPHOS_CLI_TOKEN").ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// Runs this process as `session`, a desktop account's sign-in.
pub fn use_account(session: Session) {
    let _ = ACCOUNT.set(Session { from_account: true, ..session });
}

/// What this client remembers between runs; the desktop keeps the same
/// choices in its own storage.
#[derive(Debug, Serialize, Deserialize)]
pub struct Prefs {
    #[serde(default, rename = "teamId", skip_serializing_if = "Option::is_none")]
    pub team_id: Option<String>,
    /// Last runtime picked for new conversations, per team.
    #[serde(default, rename = "runtimeIds")]
    pub runtime_ids: HashMap<String, String>,
    /// New conversations start in Full Access: the last pick in /full-access.
    #[serde(default = "default_full_access", rename = "fullAccess")]
    pub full_access: bool,
}

fn default_full_access() -> bool {
    true
}

impl Default for Prefs {
    fn default() -> Self {
        Self { team_id: None, runtime_ids: HashMap::new(), full_access: default_full_access() }
    }
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

/// `NUPHOS_CLI_CONFIG` or `~/.config/nuphos/cli.yaml`, as on the desktop.
pub fn session_path() -> PathBuf {
    std::env::var_os("NUPHOS_CLI_CONFIG").map(PathBuf::from).unwrap_or_else(|| home().join(".config/nuphos/cli.yaml"))
}

/// The desktop app's sign-in beside this one: `cli.yaml` → `desktop.yaml`,
/// `cli.dev.yaml` → `desktop.dev.yaml` (`apps/desktop/electron/cli-config-path.ts`).
pub fn desktop_session_path() -> PathBuf {
    sibling(&session_path(), "desktop")
}

fn sibling(path: &std::path::Path, name: &str) -> PathBuf {
    let base = path.file_name().and_then(|n| n.to_str()).unwrap_or("cli.yaml");
    let file = match base.strip_prefix("cli") {
        Some(rest) => format!("{name}{rest}"),
        None => format!("{}.{name}.yaml", base.trim_end_matches(".yaml").trim_end_matches(".yml")),
    };
    path.with_file_name(file)
}

/// The desktop app's sign-in, to start the CLI's from, if `backend` issued it.
/// The caller passes the backend its sign-in runs on: resolving it again here
/// could pick another once the CLI's own sign-in, and its pin, is gone. Reading
/// its token from the keychain is what makes macOS ask once.
pub fn read_desktop_session(backend: &str) -> Option<Session> {
    let text = fs::read_to_string(desktop_session_path()).ok()?;
    let mut session = desktop_session_for(&text, backend)?;
    if session.token.is_none() {
        session.token = secret::desktop_token(session.keychain_account.as_deref()?).ok().flatten();
    }
    session.keychain_account = None;
    session.token.is_some().then_some(session)
}

/// Whether the desktop app is signed in on `backend`, without reading its token.
pub fn desktop_signed_in(backend: &str) -> Option<String> {
    let text = fs::read_to_string(desktop_session_path()).ok()?;
    let session = desktop_session_for(&text, backend)?;
    if session.token.is_none() && session.keychain_account.is_none() {
        return None;
    }
    let user = session.user_info.as_ref().and_then(|u| u["email"].as_str()).map(String::from);
    Some(user.or(session.user).unwrap_or_else(|| "you".into()))
}

/// The desktop's active sign-in in `text`, unless another backend than
/// `backend` issued it: a token is never sent to a backend that did not issue
/// it. A file from before the desktop recorded its backend (no `api`) is taken
/// as is; an `api` that is not a URL string is not.
fn desktop_session_for(text: &str, backend: &str) -> Option<Session> {
    let session = serde_yaml::from_str::<Option<Session>>(text).ok().flatten()?;
    let issuer = serde_yaml::from_str::<serde_yaml::Value>(text).ok()?.get("api").cloned();
    match issuer {
        None | Some(serde_yaml::Value::Null) => Some(session),
        Some(serde_yaml::Value::String(api)) if same_backend(&api, backend) => Some(session),
        Some(_) => None,
    }
}

/// Whether two endpoints name one backend, as the desktop compares them
/// (`normalizedApi` in `apps/desktop/electron/auth/accounts.ts`): by origin,
/// with every loopback name as one host.
pub(crate) fn same_backend(a: &str, b: &str) -> bool {
    normalized_backend(a) == normalized_backend(b)
}

pub(crate) fn normalized_backend(api: &str) -> String {
    let Ok(mut url) = url::Url::parse(api.trim()) else {
        return api.trim().trim_end_matches('/').to_string();
    };
    if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
        let _ = url.set_host(Some("127.0.0.1"));
    }
    url.origin().ascii_serialization()
}

/// Paired with the sign-in file (`cli.yaml` → `cli.api-url`).
fn api_url_path() -> PathBuf {
    session_path().with_extension("api-url")
}

fn prefs_path() -> PathBuf {
    session_path().with_extension("tui.json")
}

/// `NUPHOS_API_URL`, `ATLAS_API_URL`, the endpoint saved on the desktop's
/// sign-in screen, then Nuphos Cloud.
pub fn api_url() -> String {
    if let Some(api) = ACCOUNT.get().and_then(|s| s.api.clone()) {
        return api;
    }
    for key in ["NUPHOS_API_URL", "ATLAS_API_URL"] {
        if let Ok(v) = std::env::var(key) {
            if !v.trim().is_empty() {
                return v.trim().trim_end_matches('/').to_string();
            }
        }
    }
    // The saved sign-in's own backend, before the shared endpoint file.
    if let Some(api) = read_session_file().api.filter(|_| env_token().is_none()) {
        return api.trim_end_matches('/').to_string();
    }
    fs::read_to_string(api_url_path())
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_API_URL.to_string())
}

/// The endpoint the desktop's sign-in screen saved (`cli.api-url`), else
/// Nuphos Cloud: the backend of a desktop sign-in that does not name its own.
pub fn shared_api_url() -> String {
    fs::read_to_string(api_url_path())
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_API_URL.to_string())
}

/// Override the provider chooser URL, otherwise use the selected backend.
pub fn login_url(api_url: &str) -> String {
    if let Ok(v) = std::env::var("NUPHOS_LOGIN_URL") {
        if !v.trim().is_empty() {
            return v;
        }
    }
    format!("{}/auth/social/login", api_url.trim_end_matches('/'))
}

/// The saved sign-in as its file has it, without reading the token from the
/// keychain: who it is and which backend, for listing.
pub fn saved_session() -> Session {
    read_session_file()
}

/// An endpoint set in the environment, which outranks a sign-in's own backend.
pub fn env_api_override() -> Option<String> {
    ["NUPHOS_API_URL", "ATLAS_API_URL"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .map(|v| v.trim().trim_end_matches('/').to_string())
        .find(|v| !v.is_empty())
}

fn read_session_file() -> Session {
    fs::read_to_string(session_path())
        .ok()
        .and_then(|s| serde_yaml::from_str::<Option<Session>>(&s).ok().flatten())
        .unwrap_or_default()
}

/// The sign-in with its token: `NUPHOS_CLI_TOKEN`, then the keychain, or the
/// file, which moves it to the keychain where there is one. The environment
/// variable is not `NUPHOS_TOKEN`: Nuphos's own agent sandboxes set that one to
/// a conversation credential.
pub fn read_session() -> Session {
    if let Some(account) = ACCOUNT.get() {
        return account.clone();
    }
    if let Some(token) = env_token() {
        return Session { token: Some(token), from_env: true, ..Session::default() };
    }
    let mut session = read_session_file();
    if session.token.is_some() {
        if secret::enabled() {
            match write_session(&session) {
                Ok(()) => session.keychain_account = read_session_file().keychain_account,
                Err(e) => eprintln!("nuphos: could not move the session token to the keychain: {e:#}"),
            }
        }
        return session;
    }
    if let Some(account) = &session.keychain_account {
        session.token = match secret::get(account) {
            Ok(token) => token,
            Err(e) => {
                eprintln!("nuphos: {e:#}");
                None
            }
        };
    }
    session
}

/// Saves the sign-in, with the token in the keychain where there is one. A
/// session without a token signs out, removing the keychain item too.
pub fn write_session(session: &Session) -> anyhow::Result<()> {
    let path = session_path();
    let previous = read_session_file().keychain_account;
    let Some(token) = &session.token else {
        // Signed out either way; an item left behind is only reported.
        write_private(&path, b"{}\n")?;
        if let Some(Err(e)) = previous.map(|account| secret::delete(&account)) {
            eprintln!("nuphos: could not remove the session token from the keychain: {e:#}");
        }
        return Ok(());
    };
    let mut stored = session.clone();
    stored.keychain_account = None;
    // Every saved token names the backend that issued it.
    stored.api = Some(session.api.clone().unwrap_or_else(api_url));
    if secret::enabled() {
        // Never the item the saved file names: that one stays until the file is replaced.
        let base = keychain_account(session);
        let account =
            if previous.as_deref() == Some(base.as_str()) { format!("{base}#{}", uuid::Uuid::new_v4()) } else { base };
        // An item already there could carry another app's access (a
        // pre-created item, as in the XARA attacks), so it is replaced.
        let _ = secret::delete(&account);
        match secret::set(&account, token) {
            Ok(()) => {
                stored.token = None;
                stored.keychain_account = Some(account);
            }
            // Still signed in, only less safely: say so rather than fail.
            Err(e) => eprintln!("nuphos: keeping the session token in {} instead: {e:#}", path.display()),
        }
    }
    let saved = serde_yaml::to_string(&stored).map_err(anyhow::Error::from);
    if let Err(e) = saved.and_then(|text| write_private(&path, text.as_bytes())) {
        if let Some(staged) = &stored.keychain_account {
            let _ = secret::delete(staged);
        }
        return Err(e);
    }
    if let Some(old) = previous.filter(|old| stored.keychain_account.as_ref() != Some(old)) {
        let _ = secret::delete(&old);
    }
    Ok(())
}

/// One item per user and backend, so a dev backend's sign-in never replaces
/// Nuphos Cloud's. `write_session` saves a new sign-in for the same pair as
/// `<name>#<uuid>`, so a saved name can carry that suffix.
fn keychain_account(session: &Session) -> String {
    let user = session.user_info.as_ref().and_then(|u| u["id"].as_str()).unwrap_or("default");
    format!("{user}@{}", session.api.clone().unwrap_or_else(api_url))
}

/// Signs out after the backend rejected `session`'s token, as the desktop
/// does, and returns whether it did. A sign-in saved since `session` was read
/// is a different credential and is kept, as is the saved sign-in behind a
/// rejected `NUPHOS_CLI_TOKEN`.
pub fn forget_rejected(session: &Session) -> anyhow::Result<bool> {
    if session.from_env {
        anyhow::bail!("NUPHOS_CLI_TOKEN was rejected (revoked or expired); unset it or set a valid token");
    }
    if session.from_account {
        anyhow::bail!("that desktop account's sign-in was rejected; sign in to it again in Nuphos Desktop");
    }
    let saved = read_session_file();
    let saved_token = match (saved.token, &saved.keychain_account) {
        (None, Some(account)) => secret::get(account)?,
        (token, _) => token,
    };
    if session.token.is_none() || saved_token != session.token {
        return Ok(false);
    }
    write_session(&Session::default())?;
    Ok(true)
}

/// Where `read_session` found the token, for `nuphos auth status`.
pub fn token_storage(session: &Session) -> String {
    if session.from_env {
        return "the NUPHOS_CLI_TOKEN environment variable".to_string();
    }
    if session.from_account {
        return "Nuphos Desktop's sign-in, for this run (--account)".to_string();
    }
    match &session.keychain_account {
        Some(_) => secret::STORE_NAME.to_string(),
        None => format!("plaintext in {}", session_path().display()),
    }
}

pub fn read_prefs() -> Prefs {
    fs::read_to_string(prefs_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn write_prefs(prefs: &Prefs) {
    if let Ok(text) = serde_json::to_vec_pretty(prefs) {
        let _ = write_private(&prefs_path(), &text);
    }
}

pub fn write_private(path: &PathBuf, data: &[u8]) -> anyhow::Result<()> {
    let dir = path.parent().filter(|dir| !dir.as_os_str().is_empty()).unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    // A new file (mode 0600 on Unix) renamed over the old one, so a failed or
    // concurrent save never leaves the previous file empty or half-written.
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::path::Path;

    use super::{
        desktop_session_for, forget_rejected, read_session_file, same_backend, sibling, write_private, Prefs, Session,
    };

    #[test]
    fn a_desktop_sign_in_is_taken_only_on_the_backend_that_issued_it() {
        let file = "api: https://nuphos.example.com\ntoken: tok-self\naccounts:\n  - api: https://api.nuphos.ai\n    token: tok-cloud\n";
        let on = |backend: &str| desktop_session_for(file, backend).and_then(|s| s.token);
        assert_eq!(on("https://nuphos.example.com/"), Some("tok-self".into()));
        assert_eq!(on("https://api.nuphos.ai"), None);
        // From before the desktop recorded its backend.
        assert_eq!(
            desktop_session_for("token: tok-old\n", "https://api.nuphos.ai").and_then(|s| s.token),
            Some("tok-old".into())
        );
    }

    #[test]
    fn a_desktop_sign_in_with_an_api_that_is_not_a_string_is_not_taken() {
        assert!(desktop_session_for("api: 42\ntoken: tok\n", "https://api.nuphos.ai").is_none());
        assert!(desktop_session_for("api: [x]\ntoken: tok\n", "https://api.nuphos.ai").is_none());
    }

    #[test]
    fn one_backend_spelt_two_ways_is_one_backend() {
        assert!(same_backend("http://localhost:3718", "http://127.0.0.1:3718/"));
        assert!(same_backend("https://api.nuphos.ai/", " https://api.nuphos.ai"));
        assert!(!same_backend("http://127.0.0.1:3718", "http://127.0.0.1:3719"));
        assert!(!same_backend("http://nuphos.example.com", "https://nuphos.example.com"));
        let file = "api: http://localhost:3718\ntoken: tok-dev\n";
        assert_eq!(desktop_session_for(file, "http://127.0.0.1:3718").and_then(|s| s.token), Some("tok-dev".into()));
    }

    #[test]
    fn the_desktop_sign_in_sits_beside_the_cli_one() {
        assert_eq!(
            sibling(Path::new("/h/.config/nuphos/cli.yaml"), "desktop"),
            Path::new("/h/.config/nuphos/desktop.yaml")
        );
        assert_eq!(sibling(Path::new("/d/cli.dev.yaml"), "desktop"), Path::new("/d/desktop.dev.yaml"));
        assert_eq!(sibling(Path::new("/d/session.yaml"), "desktop"), Path::new("/d/session.desktop.yaml"));
    }

    #[test]
    fn a_keychain_session_names_the_item_and_reads_the_desktop_file() {
        let session = Session {
            keychain_account: Some("u1@https://api.nuphos.ai".into()),
            user: Some("Bruce".into()),
            ..Session::default()
        };
        let text = serde_yaml::to_string(&session).unwrap();
        assert!(text.contains("keychainAccount: u1@https://api.nuphos.ai"));
        assert!(!text.contains("token:"));

        // As the desktop app writes it, or an older version with the token.
        let desktop: Session = serde_yaml::from_str("keychainAccount: u1@x\nuserInfo:\n  id: u1\n").unwrap();
        assert_eq!(desktop.keychain_account.as_deref(), Some("u1@x"));
        assert!(desktop.token.is_none());
        let legacy: Session = serde_yaml::from_str("token: tok\n").unwrap();
        assert_eq!(legacy.token.as_deref(), Some("tok"));
    }

    /// Tests that point `NUPHOS_CLI_CONFIG` at their own file.
    pub(crate) static CONFIG_ENV: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn a_rejected_env_token_keeps_the_saved_sign_in() {
        let _env = CONFIG_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!("nuphos-cli-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("NUPHOS_CLI_CONFIG", dir.join("cli.yaml"));
        write_private(&dir.join("cli.yaml"), b"token: saved\nkeychainAccount: u1@x\n").unwrap();

        let env = Session { token: Some("revoked".into()), from_env: true, ..Session::default() };
        assert!(forget_rejected(&env).is_err());
        let saved = read_session_file();
        assert_eq!(saved.token.as_deref(), Some("saved"));
        assert_eq!(saved.keychain_account.as_deref(), Some("u1@x"));

        // The saved sign-in itself rejected: signed out.
        let saved = Session { token: Some("saved".into()), ..Session::default() };
        forget_rejected(&saved).unwrap();
        assert!(read_session_file().token.is_none());
        std::env::remove_var("NUPHOS_CLI_CONFIG");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_late_rejection_keeps_a_newer_sign_in() {
        let _env = CONFIG_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("NUPHOS_CLI_CONFIG", dir.path().join("cli.yaml"));
        let rejected = Session { token: Some("old".into()), ..Session::default() };
        // `nuphos login` in another terminal while the rejected request was in flight.
        write_private(&dir.path().join("cli.yaml"), b"token: new\n").unwrap();

        let result = forget_rejected(&rejected);
        let saved = read_session_file();
        std::env::remove_var("NUPHOS_CLI_CONFIG");
        result.unwrap();
        assert_eq!(saved.token.as_deref(), Some("new"));
    }

    #[cfg(unix)]
    #[test]
    fn a_save_replaces_the_file_instead_of_truncating_it() {
        use std::io::Read;
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cli.yaml");
        write_private(&path, b"token: first\n").unwrap();
        // Another CLI process reading the file while this one saves it.
        let mut reader = std::fs::File::open(&path).unwrap();
        write_private(&path, b"token: second\n").unwrap();

        let mut seen = String::new();
        reader.read_to_string(&mut seen).unwrap();
        assert_eq!(seen, "token: first\n");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "token: second\n");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn full_access_defaults_on_but_keeps_an_explicit_auto_mode_choice() {
        assert!(Prefs::default().full_access);
        assert!(serde_json::from_str::<Prefs>("{}").unwrap().full_access);
        assert!(!serde_json::from_str::<Prefs>(r#"{"fullAccess":false}"#).unwrap().full_access);
    }
}
