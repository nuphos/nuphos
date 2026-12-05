//! HTTP clients on rustls with aws-lc-rs, which offers the hybrid post-quantum
//! X25519MLKEM768 key exchange first and X25519 as the fallback (#5786).
//! reqwest is built without a provider of its own and takes the process default,
//! so every client must come from here.

/// A client builder, with the TLS provider installed.
pub fn builder() -> reqwest::ClientBuilder {
    static INSTALL: std::sync::Once = std::sync::Once::new();
    INSTALL.call_once(|| {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    });
    reqwest::Client::builder()
}

/// A client with the defaults of `reqwest::Client::new()`.
pub fn client() -> reqwest::Client {
    builder().build().expect("the HTTP client builds")
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::net::TcpListener;
    use std::time::Duration;

    const X25519MLKEM768: u16 = 0x11ec;
    const X25519: u16 = 0x001d;

    #[tokio::test]
    async fn offers_hybrid_post_quantum_key_exchange() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            read_client_hello(&mut stream)
        });

        // The handshake fails once the server hangs up; only the ClientHello matters.
        let _ = super::client().get(format!("https://127.0.0.1:{port}/")).timeout(Duration::from_secs(10)).send().await;

        let (groups, key_shares) = server.join().unwrap().expect("no TLS ClientHello");
        assert_eq!(
            groups.first(),
            Some(&X25519MLKEM768),
            "X25519MLKEM768 is not the first supported group: {groups:04x?}"
        );
        assert!(groups.contains(&X25519), "no X25519 fallback: {groups:04x?}");
        assert_eq!(key_shares.first(), Some(&X25519MLKEM768), "no X25519MLKEM768 key share first: {key_shares:04x?}");
    }

    /// The supported groups and key share groups of the first TLS record, if it is
    /// a ClientHello.
    fn read_client_hello(stream: &mut impl Read) -> Option<(Vec<u16>, Vec<u16>)> {
        let mut header = [0u8; 5];
        stream.read_exact(&mut header).ok()?;
        // 0x16 is the TLS handshake record type.
        if header[0] != 0x16 {
            return None;
        }
        let mut body = vec![0u8; u16::from_be_bytes([header[3], header[4]]) as usize];
        stream.read_exact(&mut body).ok()?;
        parse_client_hello(&body)
    }

    fn parse_client_hello(msg: &[u8]) -> Option<(Vec<u16>, Vec<u16>)> {
        let mut r = Reader(msg);
        // Handshake type 1 is ClientHello.
        if r.u8()? != 1 {
            return None;
        }
        r.take(3)?; // handshake length
        r.take(2 + 32)?; // legacy_version, random
        let n = r.u8()? as usize;
        r.take(n)?; // legacy_session_id
        let n = r.u16()? as usize;
        r.take(n)?; // cipher_suites
        let n = r.u8()? as usize;
        r.take(n)?; // legacy_compression_methods
        let n = r.u16()? as usize;
        let mut exts = Reader(r.take(n)?);
        let (mut groups, mut key_shares) = (Vec::new(), Vec::new());
        while !exts.0.is_empty() {
            let kind = exts.u16()?;
            let n = exts.u16()? as usize;
            let mut ext = Reader(exts.take(n)?);
            match kind {
                // supported_groups
                0x000a => {
                    let n = ext.u16()? as usize;
                    let mut list = Reader(ext.take(n)?);
                    while !list.0.is_empty() {
                        groups.push(list.u16()?);
                    }
                }
                // key_share
                0x0033 => {
                    let n = ext.u16()? as usize;
                    let mut list = Reader(ext.take(n)?);
                    while !list.0.is_empty() {
                        key_shares.push(list.u16()?);
                        let n = list.u16()? as usize;
                        list.take(n)?;
                    }
                }
                _ => {}
            }
        }
        Some((groups, key_shares))
    }

    struct Reader<'a>(&'a [u8]);

    impl<'a> Reader<'a> {
        fn take(&mut self, n: usize) -> Option<&'a [u8]> {
            if self.0.len() < n {
                return None;
            }
            let (head, rest) = self.0.split_at(n);
            self.0 = rest;
            Some(head)
        }

        fn u8(&mut self) -> Option<u8> {
            self.take(1).map(|b| b[0])
        }

        fn u16(&mut self) -> Option<u16> {
            self.take(2).map(|b| u16::from_be_bytes([b[0], b[1]]))
        }
    }
}
