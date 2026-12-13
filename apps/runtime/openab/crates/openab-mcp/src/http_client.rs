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

use rmcp::transport::{
    OAuthHttpClient, OAuthHttpClientError, OAuthHttpClientFuture, OAuthHttpRedirectPolicy,
    OAuthHttpRequest,
};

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

/// The client rmcp's MCP transport gets for servers without OAuth: the same
/// settings as rmcp's own default (no idle pooling, no redirects), which
/// `StreamableHttpClientTransport::from_uri` would build without the pinned roots.
pub(crate) fn mcp_transport_client() -> reqwest::Client {
    client_builder()
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("TLS backend cannot be initialized")
}

const OAUTH_HTTP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const OAUTH_MAX_BODY_BYTES: usize = 1024 * 1024;

/// rmcp's OAuth HTTP (metadata discovery, client registration, code exchange
/// and token refresh), for `AuthorizationManager::new_with_oauth_http_client`.
/// `AuthorizationManager::new` builds the same thing without the pinned roots:
/// a 30 s timeout, one client that follows redirects and one that does not,
/// and a 1 MiB cap on the response body.
pub(crate) struct OAuthHttp {
    follow: reqwest::Client,
    stop: reqwest::Client,
}

impl OAuthHttp {
    pub(crate) fn new() -> reqwest::Result<Self> {
        Ok(Self {
            follow: client_builder().timeout(OAUTH_HTTP_TIMEOUT).build()?,
            stop: client_builder()
                .timeout(OAUTH_HTTP_TIMEOUT)
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
        })
    }
}

impl OAuthHttp {
    async fn send(
        &self,
        request: oauth2::HttpRequest,
        redirect_policy: OAuthHttpRedirectPolicy,
    ) -> Result<oauth2::HttpResponse, OAuthHttpClientError> {
        let error = |e: reqwest::Error| OAuthHttpClientError::new(e.to_string());
        let client = match redirect_policy {
            OAuthHttpRedirectPolicy::Stop => &self.stop,
            _ => &self.follow,
        };
        let request = reqwest::Request::try_from(request).map_err(error)?;
        let mut response = client.execute(request).await.map_err(error)?;
        let mut builder = oauth2::http::Response::builder()
            .status(response.status())
            .version(response.version());
        for (name, value) in response.headers() {
            builder = builder.header(name, value);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(error)? {
            if chunk.len() > OAUTH_MAX_BODY_BYTES - body.len() {
                return Err(OAuthHttpClientError::new(format!(
                    "OAuth HTTP response body exceeds {OAUTH_MAX_BODY_BYTES} bytes"
                )));
            }
            body.extend_from_slice(&chunk);
        }
        builder
            .body(body)
            .map_err(|e| OAuthHttpClientError::new(e.to_string()))
    }
}

impl OAuthHttpClient for OAuthHttp {
    fn execute(&self, request: OAuthHttpRequest) -> OAuthHttpClientFuture<'_> {
        Box::pin(self.send(request.request, request.redirect_policy))
    }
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
    async fn serve() -> String {
        use axum::{http::header, response::IntoResponse, routing::get, Router};
        let app = Router::new()
            .route(
                "/moved",
                get(|| async {
                    (
                        axum::http::StatusCode::FOUND,
                        [(header::LOCATION, "/target")],
                    )
                }),
            )
            .route("/target", get(|| async { "arrived" }))
            .route(
                "/big",
                get(|| async { vec![b'x'; OAUTH_MAX_BODY_BYTES + 1].into_response() }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{addr}")
    }

    fn get(url: String) -> oauth2::HttpRequest {
        oauth2::http::Request::get(url).body(Vec::new()).unwrap()
    }

    #[tokio::test]
    async fn oauth_http_honours_the_redirect_policy() {
        let base = serve().await;
        let http = OAuthHttp::new().unwrap();

        let followed = http
            .send(
                get(format!("{base}/moved")),
                OAuthHttpRedirectPolicy::Follow,
            )
            .await
            .unwrap();
        assert_eq!(followed.status(), 200);
        assert_eq!(followed.body(), b"arrived");

        let stopped = http
            .send(get(format!("{base}/moved")), OAuthHttpRedirectPolicy::Stop)
            .await
            .unwrap();
        assert_eq!(stopped.status(), 302);
        assert_eq!(stopped.headers()["location"], "/target");
    }

    #[tokio::test]
    async fn oauth_http_caps_the_body() {
        let base = serve().await;
        let err = OAuthHttp::new()
            .unwrap()
            .send(get(format!("{base}/big")), OAuthHttpRedirectPolicy::Follow)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("exceeds"), "{err}");
    }

    #[tokio::test]
    async fn mcp_transport_client_does_not_follow_redirects() {
        let base = serve().await;
        let response = mcp_transport_client()
            .get(format!("{base}/moved"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 302);
    }
}
