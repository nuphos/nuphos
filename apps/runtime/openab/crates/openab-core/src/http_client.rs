//! Every reqwest client in this crate is built here, so they all trust the
//! Mozilla roots bundled in the binary.
//!
//! reqwest 0.12's `rustls-tls` verified certificates against those bundled
//! roots. reqwest 0.13's `rustls` feature verifies through the OS instead
//! (rustls-platform-verifier), and on Android that verifier panics unless a
//! JVM has initialised it first, which never happens for the standalone
//! openab process. Passing the bundled roots with `tls_certs_only` keeps the
//! 0.12 behaviour on every platform. `clippy.toml` rejects building a client
//! anywhere else.
//!
//! core, gateway and mcp do not depend on one another, so each crate keeps its
//! own copy of this module; keep them in step.

use std::sync::LazyLock;

static ROOTS: LazyLock<Vec<reqwest::Certificate>> = LazyLock::new(|| {
    webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .filter_map(|der| reqwest::Certificate::from_der(der).ok())
        .collect()
});

/// `reqwest::Client::builder()` trusting only the bundled roots.
#[allow(clippy::disallowed_methods)]
pub fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().tls_certs_only(ROOTS.iter().cloned())
}

/// `reqwest::Client::new()` trusting only the bundled roots.
pub fn client() -> reqwest::Client {
    // Same panic as `reqwest::Client::new()` when the TLS backend fails to start.
    client_builder()
        .build()
        .expect("TLS backend cannot be initialized")
}

/// `reqwest::blocking::Client::builder()` trusting only the bundled roots.
#[allow(clippy::disallowed_methods)]
pub fn blocking_client_builder() -> reqwest::blocking::ClientBuilder {
    reqwest::blocking::Client::builder().tls_certs_only(ROOTS.iter().cloned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_bundled_root_is_trusted() {
        assert!(!webpki_root_certs::TLS_SERVER_ROOT_CERTS.is_empty());
        assert_eq!(ROOTS.len(), webpki_root_certs::TLS_SERVER_ROOT_CERTS.len());
    }

    #[test]
    fn builds_a_client() {
        client();
    }

    #[test]
    fn builds_a_blocking_client() {
        blocking_client_builder().build().unwrap();
    }
}
