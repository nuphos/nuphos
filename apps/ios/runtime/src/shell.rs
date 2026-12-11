//! In-process POSIX shell for Codex's `exec_command` on iOS: ios_system + dash_iOS.
//!
//! Every command runs as `dash -c <script>` in its own ios_system session on threads of this
//! process; stdin is /dev/null and stdout/stderr go to temp files that a supervisor thread
//! streams to Codex. The supervisor is also the watchdog:
//!
//! - hard time limit (`NUPHOS_SHELL_MAX_SECS`, default 600 s) and Codex interrupt/terminate:
//!   cancel the command tree (`ashell_cancel_owned_streams`), wait up to 5 s, report 124/130;
//! - a tree that ignores the cancel keeps its slot; a health probe (`echo ok`, 2 s) then decides
//!   whether the shell is still usable. When it is not, the shell is marked unavailable and later
//!   commands fail at once with a clear message. Codex's file tools and apply_patch do not use
//!   this module and keep working.
//!
//! Commands run one at a time (`run_gate`): ios_system keeps one working directory for the whole
//! process (`ios_switchSession` and dash's `cd` call chdir), so two concurrent trees would see
//! each other's directory. A queued command waits for the running one (bounded by the time
//! limit) and can be interrupted while it waits. A tree that ignored its cancel no longer holds
//! the gate; it keeps only its slot (at most `SLOTS` such trees before the probe fails).

use std::ffi::CString;
use std::ffi::c_char;
use std::ffi::c_int;
use std::ffi::c_void;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

use codex_exec_server::InProcessShell;
use codex_exec_server::InProcessShellJob;
use codex_exec_server::InProcessShellRequest;
use codex_exec_server::InProcessShellSink;
use codex_exec_server_protocol::ExecOutputStream;

type File = libc::FILE;

unsafe extern "C" {
    static mut joinMainThread: bool;
    fn initializeEnvironment();
    fn ios_switchSession(id: *const c_void);
    fn ios_closeSession(id: *const c_void);
    fn ios_setStreams(i: *mut File, o: *mut File, e: *mut File);
    fn ios_fork() -> c_int;
    fn ios_system(cmd: *const c_char) -> c_int;
    fn ios_waitpid(pid: c_int);
    fn ios_getCommandStatus() -> c_int;
    fn ashell_register_owned_streams(
        i: *mut File,
        o: *mut File,
        e: *mut File,
        reg: *mut *mut c_void,
    ) -> c_int;
    fn ashell_wait_owned_streams(reg: *mut c_void);
    fn ashell_cancel_owned_streams(reg: *mut c_void) -> c_int;
    fn ashell_unregister_owned_streams(reg: *mut *mut c_void);
}

const SLOTS: usize = 5;
const POLL: Duration = Duration::from_millis(50);
const CANCEL_GRACE: Duration = Duration::from_secs(5);
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const OUTPUT_LIMIT: u64 = 64 * 1024 * 1024;
const UNAVAILABLE: &str = "shell runtime unavailable: an earlier command could not be stopped. \
Restart the app to use the shell again; file tools and apply_patch still work.";

pub struct Shell {
    tmp: PathBuf,
    max_run: Duration,
    poisoned: AtomicBool,
    free_slots: Mutex<usize>,
    slot_freed: Condvar,
    /// Serializes switchSession/setStreams/fork/system: they touch per-thread and global state.
    start_lock: Mutex<()>,
    probe_lock: Mutex<()>,
    /// True while a command tree runs; see the module docs.
    running: Mutex<bool>,
    run_done: Condvar,
    next_id: AtomicU64,
}

static SHELL: OnceLock<Arc<Shell>> = OnceLock::new();

/// Initializes ios_system and registers the shell with Codex. Call before Codex starts.
pub fn install(root: &Path) -> Arc<Shell> {
    SHELL
        .get_or_init(|| {
            unsafe {
                initializeEnvironment();
                joinMainThread = false;
                // ios_system points SSL_CERT_FILE at ~/Documents/cacert.pem, which does not
                // exist; curl then fails every HTTPS request with error 77 instead of using the
                // iOS trust store (Apple SecTrust). Still before any other thread starts.
                std::env::remove_var("SSL_CERT_FILE");
            }
            crate::commands::link();
            let tmp = root.join("tmp").join("shell");
            let _ = std::fs::remove_dir_all(&tmp);
            let _ = std::fs::create_dir_all(&tmp);
            let max_secs = std::env::var("NUPHOS_SHELL_MAX_SECS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(600);
            let shell = Arc::new(Shell {
                tmp,
                max_run: Duration::from_secs(max_secs),
                poisoned: AtomicBool::new(false),
                free_slots: Mutex::new(SLOTS),
                slot_freed: Condvar::new(),
                start_lock: Mutex::new(()),
                probe_lock: Mutex::new(()),
                running: Mutex::new(false),
                run_done: Condvar::new(),
                next_id: AtomicU64::new(1),
            });
            codex_exec_server::set_in_process_shell(shell.clone());
            shell
        })
        .clone()
}

pub fn get() -> Option<Arc<Shell>> {
    SHELL.get().cloned()
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Single-quotes `s` for a POSIX shell.
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The script dash runs: enter `cwd`, export variables that differ from this process, run.
fn wrap(request: &InProcessShellRequest) -> String {
    let mut out = format!("cd {} || exit 1\n", quote(&request.cwd.to_string_lossy()));
    let mut keys: Vec<_> = request.env.keys().collect();
    keys.sort();
    for key in keys {
        let value = &request.env[key];
        let valid = !key.is_empty()
            && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            && !key.as_bytes()[0].is_ascii_digit();
        if valid && std::env::var(key).ok().as_deref() != Some(value.as_str()) {
            out.push_str(&format!("export {key}={}\n", quote(value)));
        }
    }
    out.push_str(&request.script);
    out
}

pub struct Job {
    interrupted: AtomicBool,
    /// `ashell` registration of the running tree; 0 before start and after it finished.
    registration: AtomicUsize,
}

impl InProcessShellJob for Job {
    fn interrupt(&self) {
        self.interrupted.store(true, Ordering::SeqCst);
    }
}

/// Outcome of one command, also used for the health probe.
#[derive(Debug)]
pub enum Outcome {
    Exited(i32),
    /// Stopped after the limit or an interrupt; `stopped` tells whether the tree ended.
    Cancelled { timed_out: bool, stopped: bool },
}

impl Shell {
    pub fn is_available(&self) -> bool {
        !self.poisoned.load(Ordering::SeqCst)
    }

    fn take_slot(&self, wait: Duration) -> bool {
        let deadline = Instant::now() + wait;
        let mut free = lock(&self.free_slots);
        while *free == 0 {
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            free = self
                .slot_freed
                .wait_timeout(free, deadline - now)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
        *free -= 1;
        true
    }

    fn release_slot(&self) {
        *lock(&self.free_slots) += 1;
        self.slot_freed.notify_one();
    }

    /// Waits until no other tree runs. False when interrupted or after `wait`.
    fn enter_gate(&self, job: &Job, wait: Duration) -> bool {
        let deadline = Instant::now() + wait;
        let mut running = lock(&self.running);
        while *running {
            let now = Instant::now();
            if now >= deadline || job.interrupted.load(Ordering::SeqCst) {
                return false;
            }
            running = self
                .run_done
                .wait_timeout(running, (deadline - now).min(POLL))
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
        *running = true;
        true
    }

    fn leave_gate(&self) {
        *lock(&self.running) = false;
        self.run_done.notify_one();
    }

    /// Runs `script` and streams output to `sink`, blocking the calling thread. Never calls
    /// `sink.exited`; the caller reports the outcome.
    pub fn run_blocking(
        self: &Arc<Self>,
        script: String,
        limit: Duration,
        job: Arc<Job>,
        sink: &dyn Fn(ExecOutputStream, Vec<u8>),
    ) -> Outcome {
        // Any running tree ends or is abandoned within max_run + CANCEL_GRACE.
        if !self.enter_gate(&job, self.max_run + 2 * CANCEL_GRACE) {
            if job.interrupted.load(Ordering::SeqCst) {
                return Outcome::Cancelled { timed_out: false, stopped: true };
            }
            sink(ExecOutputStream::Stderr, b"shell busy: another command is still running\n".to_vec());
            return Outcome::Exited(126);
        }
        struct Gate<'a>(&'a Shell);
        impl Drop for Gate<'_> {
            fn drop(&mut self) {
                self.0.leave_gate();
            }
        }
        let _gate = Gate(self);
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let out_path = self.tmp.join(format!("{id}.out"));
        let err_path = self.tmp.join(format!("{id}.err"));
        // The tree's exit status, set once by its thread, which then wakes the supervisor.
        let finished = Arc::new((Mutex::new(None::<i32>), Condvar::new()));
        {
            let shell = self.clone();
            let (out_path, err_path) = (out_path.clone(), err_path.clone());
            let (finished, job) = (finished.clone(), job.clone());
            let spawned = std::thread::Builder::new()
                .name(format!("shell-{id}"))
                .stack_size(1024 * 1024)
                .spawn(move || {
                    let code = shell.run_tree(id, &script, &out_path, &err_path, &job);
                    let (status, wake) = &*finished;
                    *lock(status) = Some(code);
                    wake.notify_all();
                });
            if spawned.is_err() {
                sink(ExecOutputStream::Stderr, b"cannot start shell thread\n".to_vec());
                return Outcome::Exited(126);
            }
        }

        let mut out = Tail::new(out_path.clone());
        let mut err = Tail::new(err_path.clone());
        let started = Instant::now();
        let mut cancel: Option<(Instant, bool)> = None;
        loop {
            // Wakes as soon as the tree exits; otherwise after POLL to stream output and check limits.
            let exited = {
                let (status, wake) = &*finished;
                wake.wait_timeout_while(lock(status), POLL, |code| code.is_none())
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .0
                    .is_some()
            };
            for (tail, stream) in [(&mut out, ExecOutputStream::Stdout), (&mut err, ExecOutputStream::Stderr)] {
                let bytes = tail.read_new();
                if !bytes.is_empty() {
                    sink(stream, bytes);
                }
            }
            if exited {
                break;
            }
            match cancel {
                None => {
                    let timed_out = started.elapsed() >= limit;
                    let too_big = out.offset + err.offset > OUTPUT_LIMIT;
                    if timed_out || too_big || job.interrupted.load(Ordering::SeqCst) {
                        let reg = job.registration.load(Ordering::SeqCst);
                        if reg != 0 {
                            unsafe { ashell_cancel_owned_streams(reg as *mut c_void) };
                        }
                        if too_big {
                            sink(ExecOutputStream::Stderr, b"\n[output limit reached; command stopped]\n".to_vec());
                        }
                        cancel = Some((Instant::now(), timed_out || too_big));
                    }
                }
                Some((at, timed_out)) if at.elapsed() >= CANCEL_GRACE => {
                    // The tree ignored the cancel. Its thread keeps the files and the slot.
                    return Outcome::Cancelled { timed_out, stopped: false };
                }
                Some(_) => {}
            }
        }
        let _ = std::fs::remove_file(&out_path);
        let _ = std::fs::remove_file(&err_path);
        match cancel {
            Some((_, timed_out)) => Outcome::Cancelled { timed_out, stopped: true },
            None => Outcome::Exited(lock(&finished.0).unwrap_or(1)),
        }
    }

    /// Runs on the command's own thread; returns dash's exit status.
    fn run_tree(&self, id: u64, script: &str, out: &Path, err: &Path, job: &Job) -> i32 {
        let session = CString::new(format!("nr-shell-{id}")).unwrap_or_default();
        let sid = session.as_ptr() as *const c_void;
        let Ok(cmd) = CString::new(format!("dash -c {}", quote(script))) else {
            let _ = std::fs::write(err, "command contains a NUL byte\n");
            return 2;
        };
        let cs = |p: &Path| CString::new(p.to_string_lossy().as_bytes()).unwrap_or_default();
        unsafe {
            let fi = libc::fopen(c"/dev/null".as_ptr(), c"r".as_ptr());
            let fo = libc::fopen(cs(out).as_ptr(), c"w".as_ptr());
            let fe = libc::fopen(cs(err).as_ptr(), c"w".as_ptr());
            if fi.is_null() || fo.is_null() || fe.is_null() {
                for f in [fi, fo, fe] {
                    if !f.is_null() {
                        libc::fclose(f);
                    }
                }
                return 126;
            }
            libc::setvbuf(fo, std::ptr::null_mut(), libc::_IOLBF, 0);
            libc::setvbuf(fe, std::ptr::null_mut(), libc::_IONBF, 0);
            let mut reg: *mut c_void = std::ptr::null_mut();
            let root;
            {
                let _guard = lock(&self.start_lock);
                ios_switchSession(sid);
                if ashell_register_owned_streams(fi, fo, fe, &mut reg) != 0 {
                    ios_closeSession(sid);
                    libc::fclose(fi);
                    libc::fclose(fo);
                    libc::fclose(fe);
                    return 126;
                }
                job.registration.store(reg as usize, Ordering::SeqCst);
                ios_setStreams(fi, fo, fe);
                root = ios_fork();
                ios_system(cmd.as_ptr());
            }
            ios_waitpid(root);
            ashell_wait_owned_streams(reg);
            let status = ios_getCommandStatus();
            job.registration.store(0, Ordering::SeqCst);
            ashell_unregister_owned_streams(&mut reg);
            ios_closeSession(sid);
            libc::fflush(fo);
            libc::fflush(fe);
            libc::fclose(fo);
            libc::fclose(fe);
            libc::fclose(fi);
            status
        }
    }

    /// `echo ok` within 2 s; marks the shell unavailable when it fails.
    pub fn health_check(self: &Arc<Self>) -> bool {
        let _probe = lock(&self.probe_lock);
        if !self.is_available() {
            return false;
        }
        let healthy = if self.take_slot(Duration::ZERO) {
            let job = Arc::new(Job { interrupted: AtomicBool::new(false), registration: AtomicUsize::new(0) });
            let collected = Mutex::new(Vec::new());
            let outcome = self.run_blocking("echo ok".into(), PROBE_TIMEOUT, job, &|stream, bytes| {
                if stream == ExecOutputStream::Stdout {
                    lock(&collected).extend(bytes);
                }
            });
            let ok = matches!(outcome, Outcome::Exited(0)) && lock(&collected).as_slice() == b"ok\n";
            if !matches!(outcome, Outcome::Cancelled { stopped: false, .. }) {
                self.release_slot();
            }
            ok
        } else {
            false // every slot is held by a tree that did not stop
        };
        if !healthy {
            self.poisoned.store(true, Ordering::SeqCst);
        }
        healthy
    }
}

impl InProcessShell for Shell {
    fn spawn(
        &self,
        request: InProcessShellRequest,
        sink: Arc<dyn InProcessShellSink>,
    ) -> Result<Box<dyn InProcessShellJob>, String> {
        let shell = get().ok_or("shell not installed")?;
        if !shell.is_available() {
            return Err(UNAVAILABLE.into());
        }
        let job = Arc::new(Job { interrupted: AtomicBool::new(false), registration: AtomicUsize::new(0) });
        let script = wrap(&request);
        let supervised = job.clone();
        std::thread::Builder::new()
            .name("shell-supervisor".into())
            .spawn(move || {
                if !shell.take_slot(Duration::from_secs(30)) {
                    sink.output(ExecOutputStream::Stderr, b"shell busy: too many commands running\n".to_vec());
                    sink.exited(126);
                    return;
                }
                let emit = |stream, bytes| sink.output(stream, bytes);
                let outcome = shell.run_blocking(script, shell.max_run, supervised, &emit);
                match outcome {
                    Outcome::Exited(code) => {
                        shell.release_slot();
                        sink.exited(code);
                    }
                    Outcome::Cancelled { timed_out, stopped } => {
                        if stopped {
                            shell.release_slot();
                        }
                        let what = if timed_out { "timed out" } else { "interrupted" };
                        let mut note = format!("\n[command {what}");
                        if !stopped {
                            note.push_str("; it did not stop");
                            if !shell.health_check() {
                                note.push_str(". ");
                                note.push_str(UNAVAILABLE);
                            }
                        }
                        note.push_str("]\n");
                        sink.output(ExecOutputStream::Stderr, note.into_bytes());
                        sink.exited(if timed_out { 124 } else { 130 });
                    }
                }
            })
            .map_err(|e| format!("cannot start shell supervisor: {e}"))?;
        Ok(Box::new(JobHandle(job)))
    }
}

struct JobHandle(Arc<Job>);

impl InProcessShellJob for JobHandle {
    fn interrupt(&self) {
        self.0.interrupt();
    }
}

/// Follows a file another thread appends to.
struct Tail {
    path: PathBuf,
    file: Option<std::fs::File>,
    offset: u64,
}

impl Tail {
    fn new(path: PathBuf) -> Self {
        Self { path, file: None, offset: 0 }
    }

    fn read_new(&mut self) -> Vec<u8> {
        if self.file.is_none() {
            self.file = std::fs::File::open(&self.path).ok();
        }
        let mut buf = Vec::new();
        if let Some(f) = &mut self.file
            && f.seek(SeekFrom::Start(self.offset)).is_ok()
        {
            let _ = f.take(1024 * 1024).read_to_end(&mut buf);
            self.offset += buf.len() as u64;
        }
        buf
    }
}
