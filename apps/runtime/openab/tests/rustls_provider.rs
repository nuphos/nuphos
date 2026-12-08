//! Guards the crypto provider install at the top of `main`.
//!
//! `openab` links rustls with both ring and aws-lc-rs (the AWS SDK brings aws-lc-rs), so
//! rustls picks no process default and `ClientConfig::builder()` panics unless `main`
//! installed one. This runs the real binary against a loopback port as its gateway and
//! reads the TLS ClientHello it sends. Without the install the wss connector panics
//! after the TCP connect and nothing is sent. The installed provider must be aws-lc-rs,
//! which offers the hybrid post-quantum X25519MLKEM768 key exchange first (#5786).

use std::io::Read;
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const X25519MLKEM768: u16 = 0x11ec;
const X25519: u16 = 0x001d;

#[test]
fn gateway_wss_offers_hybrid_post_quantum_key_exchange() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config.toml");
    std::fs::write(
        &config,
        format!("[gateway]\nurl = \"wss://127.0.0.1:{port}\"\nplatform = \"telegram\"\n"),
    )
    .unwrap();

    let mut child = Command::new(env!("CARGO_BIN_EXE_openab"))
        .args(["run", "-c"])
        .arg(&config)
        .current_dir(dir.path())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    listener.set_nonblocking(true).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    let hello = loop {
        match listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(10)))
                    .unwrap();
                break read_client_hello(&mut stream);
            }
            Err(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break None,
        }
    };
    let _ = child.kill();
    let _ = child.wait();

    let (groups, key_shares) =
        hello.expect("no TLS ClientHello; is the provider install in main gone?");
    assert_eq!(
        groups.first(),
        Some(&X25519MLKEM768),
        "X25519MLKEM768 is not the first supported group: {groups:04x?}"
    );
    assert!(
        groups.contains(&X25519),
        "no X25519 fallback: {groups:04x?}"
    );
    assert_eq!(
        key_shares.first(),
        Some(&X25519MLKEM768),
        "no X25519MLKEM768 key share first: {key_shares:04x?}"
    );
}

/// The supported groups and key share groups of the first TLS record, if it is a
/// ClientHello.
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
