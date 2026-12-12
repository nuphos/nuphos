#![cfg(target_os = "linux")]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::process::Command;
use std::time::{Duration, Instant};

#[test]
fn logout_revokes_nothing_when_the_sign_out_cannot_be_saved() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("cli.yaml");
    let session =
        format!("api: http://{address}\ntoken: device-fixture\ncliToken:\n  kind: personal\n  id: device-1\n");
    std::fs::write(&config, session.as_bytes()).unwrap();
    // Readable but not writable, as on a full or read-only disk.
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o400)).unwrap();
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_nuphos"))
        .arg("logout")
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", dir.path())
        .env("NUPHOS_CLI_CONFIG", &config)
        .env("NUPHOS_API_URL", format!("http://{address}"))
        .output()
        .unwrap();

    let deadline = Instant::now() + Duration::from_millis(500);
    let mut request = None;
    while request.is_none() && Instant::now() < deadline {
        if let Ok((mut stream, _)) = listener.accept() {
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut bytes = [0; 4096];
            let len = stream.read(&mut bytes).unwrap_or(0);
            let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
            request = Some(String::from_utf8_lossy(&bytes[..len]).lines().next().unwrap_or_default().to_string());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();

    assert_eq!(request, None, "the token was revoked although the sign-out was not saved");
    assert!(!output.status.success(), "logout reported success without saving the sign-out");
    assert_eq!(std::fs::read_to_string(&config).unwrap(), session);
}
