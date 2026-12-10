//! Tells the process that started openab which address the gateway is listening on.
//!
//! A launcher that lets the gateway pick its own port (`GATEWAY_LISTEN=127.0.0.1:0`) passes an
//! inherited pipe and names it in `OPENAB_LISTEN_REPORT_FD`. openab takes the descriptor at startup,
//! marks it close-on-exec so no child process inherits it, and removes the variable from its
//! environment. Once the gateway listener is bound it writes one line and closes the pipe:
//!
//! ```text
//! openab-listen 127.0.0.1:43123
//! ```
//!
//! Without the variable nothing changes: a fixed `GATEWAY_LISTEN` behaves as before.

// Only builds with a gateway adapter bind the gateway listener.
#![cfg_attr(
    not(any(
        feature = "telegram",
        feature = "line",
        feature = "feishu",
        feature = "googlechat",
        feature = "wecom",
        feature = "teams",
        feature = "acp",
        feature = "lineworks",
    )),
    allow(dead_code)
)]

use std::io::Write;
use std::net::SocketAddr;
use std::sync::Mutex;

pub const ENV: &str = "OPENAB_LISTEN_REPORT_FD";

static REPORT: Mutex<Option<std::fs::File>> = Mutex::new(None);

/// The line written for a bound address.
pub fn line(addr: SocketAddr) -> String {
    format!("openab-listen {addr}\n")
}

/// Takes the report descriptor named in the environment, if any. Call once, early in `main`.
pub fn take_from_env() {
    let Ok(value) = std::env::var(ENV) else {
        return;
    };
    std::env::remove_var(ENV);
    match open(&value) {
        Ok(file) => *REPORT.lock().unwrap_or_else(|e| e.into_inner()) = Some(file),
        Err(e) => {
            tracing::warn!(error = %e, "{ENV} is not a usable descriptor; not reporting the listen address")
        }
    }
}

/// Whether a launcher is waiting for the listen address.
pub fn enabled() -> bool {
    REPORT.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}

/// Writes the bound address once and closes the descriptor. Later calls do nothing.
pub fn report(addr: SocketAddr) -> std::io::Result<()> {
    let Some(mut file) = REPORT.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return Ok(());
    };
    file.write_all(line(addr).as_bytes())?;
    file.flush()
}

#[cfg(unix)]
fn open(value: &str) -> std::io::Result<std::fs::File> {
    use std::os::fd::FromRawFd;
    let invalid = || {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "not a descriptor number above 2",
        )
    };
    let fd: i32 = value.trim().parse().map_err(|_| invalid())?;
    if fd <= 2 {
        return Err(invalid());
    }
    // SAFETY: fcntl on an integer descriptor has no memory effects; it fails with EBADF when the
    // descriptor is not open, which is checked before ownership is taken.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: the descriptor is open, was inherited for this purpose and nothing else owns it.
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

#[cfg(not(unix))]
fn open(_value: &str) -> std::io::Result<std::fs::File> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "listen reporting needs an inherited Unix descriptor",
    ))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::fd::IntoRawFd;

    // One test touches the process-global report slot and environment variable.
    #[test]
    fn reports_bound_port_once_then_closes() {
        let mut fds = [0; 2];
        assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
        let mut reader = unsafe { <std::fs::File as std::os::fd::FromRawFd>::from_raw_fd(fds[0]) };
        std::env::set_var(ENV, fds[1].to_string());
        take_from_env();
        assert!(
            std::env::var(ENV).is_err(),
            "the variable is not passed on to children"
        );
        assert!(enabled());
        let flags = unsafe { libc::fcntl(fds[1], libc::F_GETFD) };
        assert!(
            flags & libc::FD_CLOEXEC != 0,
            "children do not inherit the descriptor"
        );

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        assert_ne!(addr.port(), 0);
        report(addr).unwrap();
        report(addr).unwrap();
        assert!(!enabled());

        let mut out = String::new();
        reader.read_to_string(&mut out).unwrap(); // EOF: the write end is closed
        assert_eq!(out, format!("openab-listen 127.0.0.1:{}\n", addr.port()));
        std::net::TcpStream::connect(addr).unwrap();

        // Without the variable nothing is taken and nothing is written.
        take_from_env();
        assert!(!enabled());
        report(addr).unwrap();

        // A value that is not an open descriptor is ignored.
        let closed = {
            let f = std::fs::File::open("/dev/null").unwrap();
            f.into_raw_fd()
        };
        unsafe { libc::close(closed) };
        std::env::set_var(ENV, closed.to_string());
        take_from_env();
        assert!(!enabled());
        std::env::set_var(ENV, "1");
        take_from_env();
        assert!(!enabled());
    }
}
