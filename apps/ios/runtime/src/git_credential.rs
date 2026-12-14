//! HTTPS credentials for `lg2` (git) pushes to github.com.
//!
//! lg2 has no credential helper and the shell's stdin is /dev/null, so its password prompt
//! always reads nothing. Instead, lg2's credential callback (patches/lg2/lg2.diff) calls
//! `nuphos_git_credential`, which this module exports from the main executable. The runtime
//! fetches the person's GitHub token itself from the conversation's `nuphos-credentials` mount
//! (`GET <mount>/personal-credentials/github/token`, the route `get_credential` vends), so the
//! token never reaches the agent, git config, the remote URL, a file or the environment.
//!
//! - Which conversation: lg2 passes the command's `CODEX_THREAD_ID`; the ACP session that owns
//!   that thread registered its mount with [`bind`].
//! - Tokens live in memory until `expiresAt` minus a margin, and are dropped by [`clear`]
//!   (`stop`, `cleanup`) or when the thread's mount changes.
//! - Nothing here logs the token, the `Authorization` header or the response body. Cached
//!   tokens are overwritten when dropped.
//! - Limit: `CODEX_THREAD_ID` is an ordinary environment variable, so a command can name another
//!   conversation's thread on the same device and push with that conversation's selected account.
//!   It still never sees the token. Selection is per conversation for agents that keep the
//!   variable they were given, not a boundary between conversations on one device.

use std::collections::HashMap;
use std::ffi::CStr;
use std::ffi::CString;
use std::ffi::c_char;
use std::ffi::c_int;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

use serde_json::Value;

const HOST: &str = "github.com";
/// A cached token is refetched this long before it expires.
const MARGIN: Duration = Duration::from_secs(5 * 60);
const FETCH_LIMIT: Duration = Duration::from_secs(20);

pub(crate) const NOT_SELECTED: &str = "lg2: no GitHub account is selected for this conversation. Ask the person to select \
their GitHub account in Nuphos, then retry. Do not put a token in git config or the remote URL.";
pub(crate) const OTHER_HOST: &str = "lg2: HTTPS credentials are only available for github.com on this device.";

/// Where one conversation's credentials come from.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Source {
    /// `<api>/agent-sessions/<conversation>/teams/<team>`.
    pub mount: String,
    /// The full `Authorization` header value.
    pub authorization: String,
}

impl std::fmt::Debug for Source {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Source").field("mount", &self.mount).finish_non_exhaustive()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Credential {
    pub login: String,
    pub token: String,
    /// None: valid until the runtime stops.
    pub expires: Option<Instant>,
}

impl Drop for Credential {
    fn drop(&mut self) {
        // SAFETY: only zero bytes are written, which keeps the string valid UTF-8.
        for b in unsafe { self.token.as_bytes_mut() } {
            unsafe { std::ptr::write_volatile(b, 0) };
        }
    }
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credential").field("login", &self.login).finish_non_exhaustive()
    }
}

#[derive(Default)]
struct Registry {
    /// Codex thread id → its conversation's source.
    threads: HashMap<String, Source>,
    /// Mount → cached credential.
    cache: HashMap<String, Credential>,
}

static REGISTRY: Mutex<Option<Registry>> = Mutex::new(None);

fn with<T>(f: impl FnOnce(&mut Registry) -> T) -> T {
    let mut guard = REGISTRY.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    f(guard.get_or_insert_with(Registry::default))
}

/// The `nuphos-credentials` entry of an ACP `mcpServers` list, as a [`Source`].
pub(crate) fn source_from(servers: &Value) -> Option<Source> {
    let server = servers.as_array()?.iter().find(|s| s["name"] == "nuphos-credentials")?;
    let url = server["url"].as_str()?;
    let mount = url.strip_suffix("/mcp")?;
    if !(mount.starts_with("https://") || mount.starts_with("http://")) {
        return None;
    }
    let authorization = server["headers"]
        .as_array()?
        .iter()
        .find(|h| h["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case("authorization")))?["value"]
        .as_str()?;
    Some(Source { mount: mount.to_string(), authorization: authorization.to_string() })
}

/// Records which conversation a Codex thread belongs to. A changed mount or header drops the
/// old mount's cached token.
pub(crate) fn bind(thread: &str, source: Option<Source>) {
    with(|r| match source {
        Some(source) => {
            if let Some(old) = r.threads.insert(thread.to_string(), source.clone())
                && old != source
            {
                r.cache.remove(&old.mount);
            }
        }
        None => {
            if let Some(old) = r.threads.remove(thread) {
                r.cache.remove(&old.mount);
            }
        }
    })
}

/// Forgets every thread and token (`stop`, `cleanup`).
pub(crate) fn clear() {
    with(|r| *r = Registry::default());
}

/// The source for a command's thread; without a thread id, the only one there is.
fn source_for(thread: Option<&str>) -> Option<Source> {
    with(|r| match thread.filter(|t| !t.is_empty()) {
        Some(t) => r.threads.get(t).cloned(),
        None => {
            let mut all = r.threads.values();
            let first = all.next()?.clone();
            all.all(|s| *s == first).then_some(first)
        }
    })
}

/// The host of an `https://` URL on port 443, lowercased.
pub(crate) fn https_host(url: &str) -> Option<String> {
    let url = url::Url::parse(url).ok()?;
    (url.scheme() == "https" && url.port_or_known_default() == Some(443))
        .then(|| url.host_str().map(str::to_ascii_lowercase))
        .flatten()
}

/// Why no credential came back; the text is what lg2 prints.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Failure(pub String);

fn unavailable(what: impl std::fmt::Display) -> Failure {
    Failure(format!("lg2: could not get a GitHub credential from Nuphos ({what}). Retry later."))
}

/// Maps the backend's answer to a credential or the message lg2 prints.
/// `wall` is the current Unix time in seconds, taken together with `now`.
pub(crate) fn parse(status: u16, body: &str, now: Instant, wall: u64) -> Result<Credential, Failure> {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let code = json["error"]["code"].as_str().unwrap_or_default();
    match status {
        200 => {}
        404 | 409 => return Err(Failure(NOT_SELECTED.into())),
        403 if code == "personal_credential_not_selected" => return Err(Failure(NOT_SELECTED.into())),
        other => return Err(unavailable(other)),
    }
    let (Some(token), Some(login)) = (json["token"].as_str(), json["login"].as_str()) else {
        return Err(unavailable("unexpected response"));
    };
    if token.is_empty() || login.is_empty() {
        return Err(unavailable("unexpected response"));
    }
    let expires = match json["expiresAt"].as_str() {
        None => None,
        Some(at) => {
            let at = unix_seconds(at).ok_or_else(|| unavailable("unexpected response"))?;
            let left = Duration::from_secs(at.saturating_sub(wall));
            if left <= MARGIN {
                return Err(unavailable("the token expires too soon"));
            }
            Some(now + left)
        }
    };
    Ok(Credential { login: login.to_string(), token: token.to_string(), expires })
}

/// Seconds since the Unix epoch of a UTC `YYYY-MM-DDTHH:MM:SS[.fff]Z` time (`toISOString`).
pub(crate) fn unix_seconds(at: &str) -> Option<u64> {
    let b = at.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[b.len() - 1] != b'Z' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| at.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (hh, mm, ss) = (n(11..13)?, n(14..16)?, n(17..19)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 || ss > 60 {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    u64::try_from(days * 86400 + hh * 3600 + mm * 60 + ss).ok()
}

/// Whether a cached credential can still be handed out at `now`.
pub(crate) fn fresh(credential: &Credential, now: Instant) -> bool {
    credential.expires.is_none_or(|at| at.checked_sub(MARGIN).is_some_and(|use_until| now < use_until))
}

fn fetch(source: &Source) -> Result<Credential, Failure> {
    let rt = crate::runtime().ok_or_else(|| unavailable("runtime not started"))?;
    let url = format!("{}/personal-credentials/github/token", source.mount);
    let authorization = source.authorization.clone();
    let answer = rt.block_on(async move {
        let response = tokio::time::timeout(
            FETCH_LIMIT,
            crate::nuphos::http().get(url).header("Authorization", authorization).send(),
        )
        .await
        .map_err(|_| unavailable("timed out"))?
        .map_err(|_| unavailable("network error"))?;
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        Ok::<_, Failure>((status, body))
    })?;
    let wall = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default();
    parse(answer.0, &answer.1, Instant::now(), wall)
}

/// The credential for an HTTPS URL fetched by a command of `thread`.
pub(crate) fn credential(url: &str, thread: Option<&str>) -> Result<Credential, Failure> {
    if https_host(url).as_deref() != Some(HOST) {
        return Err(Failure(OTHER_HOST.into()));
    }
    let source = source_for(thread).ok_or_else(|| Failure(NOT_SELECTED.into()))?;
    let now = Instant::now();
    if let Some(hit) = with(|r| r.cache.get(&source.mount).filter(|c| fresh(c, now)).cloned()) {
        return Ok(hit);
    }
    let credential = fetch(&source)?;
    with(|r| {
        // Kept only while the thread still points at this source.
        if r.threads.values().any(|s| *s == source) {
            r.cache.insert(source.mount.clone(), credential.clone());
        }
    });
    Ok(credential)
}

fn c_string(s: &str) -> *mut c_char {
    match CString::new(s) {
        Ok(c) => unsafe { libc::strdup(c.as_ptr()) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Called by lg2's credential callback for an HTTPS username/password request.
///
/// Returns 0 and sets `user` and `pass`, or 1 and sets `message`. The strings are allocated with
/// `malloc`; the caller frees them (and clears `pass` first).
///
/// # Safety
/// `url` must be a valid C string; `thread` NULL or a valid C string; the out pointers valid.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nuphos_git_credential(
    url: *const c_char,
    thread: *const c_char,
    user: *mut *mut c_char,
    pass: *mut *mut c_char,
    message: *mut *mut c_char,
) -> c_int {
    let read = |p: *const c_char| (!p.is_null()).then(|| unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned());
    let url = read(url).unwrap_or_default();
    let thread = read(thread);
    let result = std::panic::catch_unwind(|| credential(&url, thread.as_deref()))
        .unwrap_or_else(|_| Err(unavailable("internal error")));
    unsafe {
        match result {
            Ok(c) => {
                *user = c_string(&c.login);
                *pass = c_string(&c.token);
                if (*user).is_null() || (*pass).is_null() {
                    for out in [user, pass] {
                        let p = *out;
                        if !p.is_null() {
                            std::ptr::write_bytes(p, 0, libc::strlen(p));
                            libc::free(p.cast());
                        }
                        *out = std::ptr::null_mut();
                    }
                    *message = c_string("lg2: could not get a GitHub credential from Nuphos (unexpected response). Retry later.");
                    return 1;
                }
                0
            }
            Err(Failure(text)) => {
                *message = c_string(&text);
                1
            }
        }
    }
}

/// Keeps the export through `-dead_strip`.
pub fn link() {
    std::hint::black_box(nuphos_git_credential as unsafe extern "C" fn(_, _, _, _, _) -> _);
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn servers(url: &str) -> Value {
        json!([
            {"name": "nuphos-tools", "type": "http", "url": "https://api.test/agent-sessions/c1/teams/t1/mcp-tools",
             "headers": [{"name": "Authorization", "value": "Bearer tools"}]},
            {"name": "nuphos-credentials", "type": "http", "url": url,
             "headers": [{"name": "Authorization", "value": "Bearer conv"}]}
        ])
    }

    #[test]
    fn the_source_is_the_credentials_mount_and_its_header() {
        let s = source_from(&servers("https://api.test/agent-sessions/c1/teams/t1/mcp")).unwrap();
        assert_eq!(s.mount, "https://api.test/agent-sessions/c1/teams/t1");
        assert_eq!(s.authorization, "Bearer conv");
        assert!(source_from(&servers("https://api.test/agent-sessions/c1/teams/t1/mcp-tools")).is_none());
        assert!(source_from(&servers("file:///x/mcp")).is_none());
        assert!(source_from(&json!([])).is_none());
        assert!(!format!("{s:?}").contains("conv"));
    }

    #[test]
    fn only_https_github_is_served() {
        assert_eq!(https_host("https://github.com/o/r.git").as_deref(), Some("github.com"));
        assert_eq!(https_host("https://x@GitHub.com:443/o/r").as_deref(), Some("github.com"));
        assert_eq!(https_host("http://github.com/o/r"), None);
        assert_eq!(https_host("https://github.com:8443/o/r"), None);
        assert_eq!(credential("https://gitlab.com/o/r.git", None), Err(Failure(OTHER_HOST.into())));
        assert_eq!(credential("https://github.com.evil.test/o/r.git", None), Err(Failure(OTHER_HOST.into())));
    }

    #[test]
    fn responses_map_to_a_credential_or_a_message() {
        let now = Instant::now();
        let wall = unix_seconds("2026-12-11T10:00:00Z").unwrap();
        assert_eq!(wall, 1_796_983_200);
        assert_eq!(unix_seconds("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(unix_seconds("2024-02-29T12:34:56.789Z"), Some(1_709_210_096));
        assert_eq!(unix_seconds("2026-12-11T10:00:00+08:00"), None);
        let ok = parse(200, r#"{"token":"tok","login":"octo","expiresAt":"2026-12-11T11:00:00.000Z"}"#, now, wall).unwrap();
        assert_eq!(ok.login, "octo");
        assert_eq!(ok.expires, Some(now + Duration::from_secs(3600)));
        assert!(!format!("{ok:?}").contains("tok"));
        let forever = parse(200, r#"{"token":"tok","login":"octo","expiresAt":null}"#, now, wall).unwrap();
        assert_eq!(forever.expires, None);
        for (status, body) in [
            (404, r#"{"error":{"code":"personal_credential_not_connected"}}"#),
            (409, "{}"),
            (403, r#"{"error":{"code":"personal_credential_not_selected"}}"#),
        ] {
            assert_eq!(parse(status, body, now, wall), Err(Failure(NOT_SELECTED.into())), "{status}");
        }
        let generic = |what: &str| Err(unavailable(what));
        assert_eq!(parse(403, r#"{"error":{"code":"forbidden"}}"#, now, wall), generic("403"));
        assert_eq!(parse(401, "", now, wall), generic("401"));
        assert_eq!(parse(502, "<html>", now, wall), generic("502"));
        assert_eq!(parse(200, r#"{"login":"octo"}"#, now, wall), generic("unexpected response"));
        assert_eq!(parse(200, r#"{"token":"t","login":"o","expiresAt":"soon"}"#, now, wall), generic("unexpected response"));
        for at in ["2026-12-11T09:00:00.000Z", "2026-12-11T10:04:00.000Z"] {
            assert_eq!(parse(200, &format!(r#"{{"token":"t","login":"o","expiresAt":"{at}"}}"#), now, wall), generic("the token expires too soon"), "{at}");
        }
    }

    #[test]
    fn a_cached_token_is_used_until_shortly_before_it_expires() {
        let now = Instant::now();
        let c = |left: u64| Credential { login: "o".into(), token: "t".into(), expires: Some(now + Duration::from_secs(left)) };
        assert!(fresh(&c(3600), now));
        assert!(!fresh(&c(60), now));
        let mut forever = c(0);
        forever.expires = None;
        assert!(fresh(&forever, now));
    }

    #[test]
    fn threads_find_their_own_conversation() {
        clear();
        let a = Source { mount: "https://api.test/agent-sessions/a/teams/t".into(), authorization: "Bearer a".into() };
        let b = Source { mount: "https://api.test/agent-sessions/b/teams/t".into(), authorization: "Bearer b".into() };
        assert_eq!(credential("https://github.com/o/r", Some("th-a")), Err(Failure(NOT_SELECTED.into())));
        bind("th-a", Some(a.clone()));
        assert_eq!(source_for(Some("th-a")), Some(a.clone()));
        assert_eq!(source_for(None), Some(a.clone()));
        bind("th-b", Some(b.clone()));
        assert_eq!(source_for(Some("th-b")), Some(b.clone()));
        assert_eq!(source_for(None), None, "ambiguous without a thread id");
        assert_eq!(source_for(Some("unknown")), None);

        let token = Credential { login: "o".into(), token: "t".into(), expires: None };
        with(|r| r.cache.insert(a.mount.clone(), token.clone()));
        assert_eq!(credential("https://github.com/o/r", Some("th-a")), Ok(token));
        let rotated = Source { authorization: "Bearer a2".into(), ..a.clone() };
        bind("th-a", Some(rotated));
        assert!(with(|r| r.cache.is_empty()), "a new header drops the cached token");
        bind("th-b", None);
        assert_eq!(source_for(Some("th-b")), None);
        clear();
        assert_eq!(source_for(None), None);
    }
}
