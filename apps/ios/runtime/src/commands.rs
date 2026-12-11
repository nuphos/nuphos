//! Small POSIX/GNU utilities that ios_system does not ship, as ios_system commands.
//!
//! Each `nr_cmd_*` is a C `main` that ios_system resolves from the main executable
//! (commandDictionary entry `["MAIN", "nr_cmd_seq", "", "file"]`). They read and write through
//! ios_system's per-command streams and return the exit status; they must never call `exit`.

use std::ffi::CStr;
use std::ffi::CString;
use std::ffi::c_char;
use std::ffi::c_int;
use std::io::Read;
use std::io::Write;
use std::time::Duration;
use std::time::Instant;

use sha1::Digest as _;

unsafe extern "C" {
    fn ios_stdin() -> *mut libc::FILE;
    fn ios_stdout() -> *mut libc::FILE;
    fn ios_stderr() -> *mut libc::FILE;
    fn ios_fork() -> c_int;
    fn ios_execv(path: *const c_char, argv: *const *const c_char) -> c_int;
    fn ios_full_waitpid(pid: c_int, stat: *mut c_int, options: c_int) -> c_int;
    /// Cancels only that command's thread (pthread_cancel). Unlike ios_killpid it never falls
    /// back to pthread_kill, which would deliver SIGTERM/SIGKILL to the whole app.
    fn ios_interruptpid(pid: c_int) -> c_int;
}

/// Command name → C entry point; also keeps the symbols alive through `-dead_strip`.
pub static COMMANDS: &[(&str, unsafe extern "C" fn(c_int, *mut *mut c_char) -> c_int)] = &[
    ("seq", nr_cmd_seq),
    ("cut", nr_cmd_cut),
    ("mktemp", nr_cmd_mktemp),
    ("timeout", nr_cmd_timeout),
    ("shasum", nr_cmd_shasum),
    ("sha1sum", nr_cmd_sha1sum),
    ("sha256sum", nr_cmd_sha256sum),
    ("which", nr_cmd_which),
    ("yes", nr_cmd_yes),
    ("base64", nr_cmd_base64),
    ("unzip", nr_cmd_unzip),
];

/// Forces the linker to keep every command.
pub fn link() {
    std::hint::black_box(COMMANDS.as_ptr());
}

struct Out(*mut libc::FILE);

impl Write for Out {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.0.is_null() || buf.is_empty() {
            return Ok(buf.len());
        }
        let n = unsafe { libc::fwrite(buf.as_ptr().cast(), 1, buf.len(), self.0) };
        if n == 0 { Err(std::io::ErrorKind::BrokenPipe.into()) } else { Ok(n) }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        unsafe { libc::fflush(self.0) };
        Ok(())
    }
}

struct In(*mut libc::FILE);

impl Read for In {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.0.is_null() {
            return Ok(0);
        }
        Ok(unsafe { libc::fread(buf.as_mut_ptr().cast(), 1, buf.len(), self.0) })
    }
}

fn stdout() -> Out {
    Out(unsafe { ios_stdout() })
}

fn stderr() -> Out {
    Out(unsafe { ios_stderr() })
}

unsafe fn args(argc: c_int, argv: *mut *mut c_char) -> Vec<String> {
    (0..argc.max(0) as usize)
        .map(|i| unsafe { CStr::from_ptr(*argv.add(i)) }.to_string_lossy().into_owned())
        .collect()
}

fn fail(name: &str, msg: impl std::fmt::Display, code: c_int) -> c_int {
    let mut e = stderr();
    let _ = writeln!(e, "{name}: {msg}");
    let _ = e.flush();
    code
}

/// Opens `-` / missing as stdin, else the file.
fn input(path: Option<&str>) -> std::io::Result<Box<dyn Read>> {
    match path {
        None | Some("-") => Ok(Box::new(In(unsafe { ios_stdin() }))),
        Some(p) => Ok(Box::new(std::fs::File::open(p)?)),
    }
}

fn wrap(f: impl FnOnce() -> c_int) -> c_int {
    let code = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or(2);
    let _ = stdout().flush();
    let _ = stderr().flush();
    code
}

// ---------------------------------------------------------------- seq

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_seq(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| seq(&a[1..]))
}

fn seq(a: &[String]) -> c_int {
    let mut sep = "\n".to_string();
    let mut width = false;
    let mut nums = Vec::new();
    let mut i = 0;
    while i < a.len() {
        match a[i].as_str() {
            "-s" if i + 1 < a.len() => {
                sep = a[i + 1].clone();
                i += 1;
            }
            "-w" => width = true,
            s if s.starts_with("-s") && s.len() > 2 => sep = s[2..].to_string(),
            s => nums.push(s.to_string()),
        }
        i += 1;
    }
    let parse = |s: &String| s.parse::<f64>().map_err(|_| format!("invalid number: {s}"));
    let vals: Result<Vec<f64>, _> = nums.iter().map(parse).collect();
    let vals = match vals {
        Ok(v) if (1..=3).contains(&v.len()) => v,
        Ok(_) => return fail("seq", "usage: seq [-w] [-s sep] [first [incr]] last", 1),
        Err(e) => return fail("seq", e, 1),
    };
    let (first, incr, last) = match vals.as_slice() {
        [l] => (1.0, 1.0, *l),
        [f, l] => (*f, if f <= l { 1.0 } else { -1.0 }, *l),
        [f, s, l] => (*f, *s, *l),
        _ => unreachable!(),
    };
    if incr == 0.0 {
        return fail("seq", "zero increment", 1);
    }
    let decimals = nums
        .iter()
        .map(|s| s.split_once('.').map_or(0, |(_, d)| d.trim_end_matches(|c: char| !c.is_ascii_digit()).len()))
        .max()
        .unwrap_or(0);
    let fmt = |v: f64| format!("{v:.decimals$}");
    let pad = if width { fmt(first).len().max(fmt(last).len()) } else { 0 };
    let mut out = std::io::BufWriter::new(stdout());
    let mut n = 0u64;
    let mut wrote = false;
    loop {
        let v = first + incr * n as f64;
        if (incr > 0.0 && v > last + 1e-9) || (incr < 0.0 && v < last - 1e-9) {
            break;
        }
        let s = fmt(v);
        let s = if pad > s.len() {
            let neg = s.starts_with('-');
            let digits = s.trim_start_matches('-');
            format!("{}{}{}", if neg { "-" } else { "" }, "0".repeat(pad - s.len()), digits)
        } else {
            s
        };
        if wrote && out.write_all(sep.as_bytes()).is_err() {
            return 0;
        }
        if out.write_all(s.as_bytes()).is_err() {
            return 0;
        }
        wrote = true;
        n += 1;
    }
    if wrote {
        let _ = out.write_all(b"\n");
    }
    0
}

// ---------------------------------------------------------------- cut

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_cut(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| cut(&a[1..]))
}

#[derive(Clone, Copy, PartialEq)]
enum CutMode {
    Bytes,
    Chars,
    Fields,
}

fn parse_list(s: &str) -> Option<Vec<(usize, usize)>> {
    s.split(',')
        .map(|part| {
            let (a, b) = match part.split_once('-') {
                Some((a, b)) => (a, b),
                None => (part, part),
            };
            let lo = if a.is_empty() { 1 } else { a.parse().ok()? };
            let hi = if b.is_empty() { usize::MAX } else { b.parse().ok()? };
            (lo >= 1 && lo <= hi).then_some((lo, hi))
        })
        .collect()
}

fn cut(a: &[String]) -> c_int {
    let mut mode = None;
    let mut list = None;
    let mut delim = b'\t';
    let mut only_delimited = false;
    let mut files = Vec::new();
    let mut i = 0;
    while i < a.len() {
        let arg = a[i].as_str();
        let mut take = |flag: &str| -> Option<String> {
            if arg.len() > 2 {
                Some(arg[2..].to_string())
            } else if i + 1 < a.len() {
                i += 1;
                Some(a[i].clone())
            } else {
                let _ = flag;
                None
            }
        };
        match arg.get(..2) {
            Some("-b") | Some("-c") | Some("-f") => {
                mode = Some(match &arg[1..2] {
                    "b" => CutMode::Bytes,
                    "c" => CutMode::Chars,
                    _ => CutMode::Fields,
                });
                list = take(arg).and_then(|l| parse_list(&l));
                if list.is_none() {
                    return fail("cut", "invalid list", 1);
                }
            }
            Some("-d") => match take(arg) {
                Some(d) if d.len() == 1 => delim = d.as_bytes()[0],
                _ => return fail("cut", "the delimiter must be a single character", 1),
            },
            Some("-s") if arg == "-s" => only_delimited = true,
            Some("-n") if arg == "-n" => {}
            _ if arg == "--" => {
                files.extend(a[i + 1..].iter().cloned());
                break;
            }
            _ => files.push(a[i].clone()),
        }
        i += 1;
    }
    let (Some(mode), Some(list)) = (mode, list) else {
        return fail("cut", "usage: cut -b list | -c list | -f list [-d delim] [-s] [file ...]", 1);
    };
    let pick = |idx: usize| list.iter().any(|&(lo, hi)| idx >= lo && idx <= hi);
    if files.is_empty() {
        files.push("-".into());
    }
    let mut out = std::io::BufWriter::new(stdout());
    let mut status = 0;
    for f in &files {
        let mut data = Vec::new();
        match input(Some(f)).and_then(|mut r| r.read_to_end(&mut data)) {
            Ok(_) => {}
            Err(e) => {
                status = fail("cut", format!("{f}: {e}"), 1);
                continue;
            }
        }
        for line in data.split_inclusive(|&b| b == b'\n') {
            let (body, nl) = match line.strip_suffix(b"\n") {
                Some(b) => (b, true),
                None => (line, false),
            };
            let mut res: Vec<u8> = Vec::new();
            match mode {
                CutMode::Bytes => {
                    for (k, b) in body.iter().enumerate() {
                        if pick(k + 1) {
                            res.push(*b);
                        }
                    }
                }
                CutMode::Chars => {
                    let text = String::from_utf8_lossy(body);
                    for (k, c) in text.chars().enumerate() {
                        if pick(k + 1) {
                            let mut buf = [0; 4];
                            res.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
                        }
                    }
                }
                CutMode::Fields => {
                    if !body.contains(&delim) {
                        if only_delimited {
                            continue;
                        }
                        res.extend_from_slice(body);
                    } else {
                        let mut first = true;
                        for (k, field) in body.split(|&b| b == delim).enumerate() {
                            if pick(k + 1) {
                                if !first {
                                    res.push(delim);
                                }
                                res.extend_from_slice(field);
                                first = false;
                            }
                        }
                    }
                }
            }
            if nl || !res.is_empty() || !body.is_empty() {
                res.push(b'\n');
            }
            if out.write_all(&res).is_err() {
                return status;
            }
        }
    }
    status
}

// ---------------------------------------------------------------- mktemp

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_mktemp(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| mktemp(&a[1..]))
}

fn mktemp(a: &[String]) -> c_int {
    let mut dir_mode = false;
    let mut quiet = false;
    let mut dry = false;
    let mut base: Option<String> = None;
    let mut use_tmpdir = false;
    let mut template = None;
    let mut i = 0;
    while i < a.len() {
        match a[i].as_str() {
            "-d" | "--directory" => dir_mode = true,
            "-q" | "--quiet" => quiet = true,
            "-u" | "--dry-run" => dry = true,
            "-t" => use_tmpdir = true,
            "-p" | "--tmpdir" if i + 1 < a.len() => {
                base = Some(a[i + 1].clone());
                i += 1;
            }
            s if s.starts_with("--tmpdir=") => base = Some(s["--tmpdir=".len()..].to_string()),
            s if s.starts_with('-') && s.len() > 1 && s[1..].chars().all(|c| "dqut".contains(c)) => {
                dir_mode |= s.contains('d');
                quiet |= s.contains('q');
                dry |= s.contains('u');
                use_tmpdir |= s.contains('t');
            }
            s => template = Some(s.to_string()),
        }
        i += 1;
    }
    let tmpdir = || std::env::var("TMPDIR").ok().filter(|t| !t.is_empty()).unwrap_or_else(|| "/tmp".into());
    let template = template.unwrap_or_else(|| {
        use_tmpdir = true;
        "tmp.XXXXXXXXXX".into()
    });
    let x = template.len() - template.trim_end_matches('X').len();
    if x < 3 {
        return if quiet { 1 } else { fail("mktemp", format!("too few X's in template '{template}'"), 1) };
    }
    let dir = match base {
        Some(b) => Some(b),
        None if use_tmpdir => Some(tmpdir()),
        None => None,
    };
    let stem = &template[..template.len() - x];
    const ALPHA: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for _ in 0..100 {
        let suffix: String = (0..x).map(|_| ALPHA[rand::random_range(0..ALPHA.len())] as char).collect();
        let name = format!("{stem}{suffix}");
        let path = match &dir {
            Some(d) => format!("{}/{name}", d.trim_end_matches('/')),
            None => name,
        };
        let made = if dry {
            if std::path::Path::new(&path).exists() { Err(std::io::ErrorKind::AlreadyExists.into()) } else { Ok(()) }
        } else if dir_mode {
            std::fs::create_dir(&path)
        } else {
            std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map(|_| ())
        };
        match made {
            Ok(()) => {
                let _ = writeln!(stdout(), "{path}");
                return 0;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return if quiet { 1 } else { fail("mktemp", format!("{path}: {e}"), 1) },
        }
    }
    if quiet { 1 } else { fail("mktemp", "cannot create a unique name", 1) }
}

// ---------------------------------------------------------------- timeout

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_timeout(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| timeout(&a[1..]))
}

fn parse_duration(s: &str) -> Option<Duration> {
    let (num, mult) = match s.chars().last()? {
        's' => (&s[..s.len() - 1], 1.0),
        'm' => (&s[..s.len() - 1], 60.0),
        'h' => (&s[..s.len() - 1], 3600.0),
        'd' => (&s[..s.len() - 1], 86400.0),
        _ => (s, 1.0),
    };
    let v: f64 = num.parse().ok()?;
    (v >= 0.0 && v.is_finite()).then(|| Duration::from_secs_f64(v * mult))
}

fn signal_number(s: &str) -> Option<c_int> {
    let name = s.trim_start_matches("SIG");
    Some(match name {
        "TERM" => libc::SIGTERM,
        "KILL" => libc::SIGKILL,
        "INT" => libc::SIGINT,
        "HUP" => libc::SIGHUP,
        "QUIT" => libc::SIGQUIT,
        _ => name.parse().ok()?,
    })
}

fn timeout(a: &[String]) -> c_int {
    let mut sig = libc::SIGTERM;
    let mut kill_after = None;
    let mut preserve = false;
    let mut i = 0;
    while i < a.len() && a[i].starts_with('-') && a[i].len() > 1 {
        match a[i].as_str() {
            "-s" | "--signal" if i + 1 < a.len() => {
                match signal_number(&a[i + 1]) {
                    Some(s) => sig = s,
                    None => return fail("timeout", format!("invalid signal: {}", a[i + 1]), 125),
                }
                i += 1;
            }
            "-k" | "--kill-after" if i + 1 < a.len() => {
                kill_after = parse_duration(&a[i + 1]);
                i += 1;
            }
            "--preserve-status" => preserve = true,
            "--foreground" | "-f" | "-v" | "--verbose" => {}
            "--" => {
                i += 1;
                break;
            }
            other => return fail("timeout", format!("unknown option {other}"), 125),
        }
        i += 1;
    }
    let Some(limit) = a.get(i).and_then(|d| parse_duration(d)) else {
        return fail("timeout", "usage: timeout [-s SIG] [-k DURATION] DURATION COMMAND [ARG]...", 125);
    };
    let cmd = &a[i + 1..];
    if cmd.is_empty() {
        return fail("timeout", "missing command", 125);
    }
    let c_args: Vec<CString> = match cmd.iter().map(|s| CString::new(s.as_str())).collect() {
        Ok(v) => v,
        Err(_) => return fail("timeout", "argument contains NUL", 125),
    };
    let mut ptrs: Vec<*const c_char> = c_args.iter().map(|c| c.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    let pid = unsafe { ios_fork() };
    unsafe { ios_execv(ptrs[0], ptrs.as_ptr()) };
    let start = Instant::now();
    let mut stat: c_int = 0;
    let wait_until = |deadline: Option<Instant>, stat: &mut c_int| -> bool {
        loop {
            if unsafe { ios_full_waitpid(pid, stat, libc::WNOHANG) } != 0 {
                return true;
            }
            if deadline.is_some_and(|d| Instant::now() >= d) {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    // A zero duration disables the limit.
    let deadline = (!limit.is_zero()).then(|| start + limit);
    if wait_until(deadline, &mut stat) {
        return (stat >> 8) & 0xff;
    }
    // In-process commands cannot receive real signals; every signal becomes a cancellation.
    unsafe { ios_interruptpid(pid) };
    let grace = kill_after.unwrap_or(Duration::from_secs(2));
    if !wait_until(Some(Instant::now() + grace), &mut stat) {
        unsafe { ios_interruptpid(pid) };
        // ios_system cannot kill a thread that ignores cancellation; give up on it.
        let _ = wait_until(Some(Instant::now() + Duration::from_secs(1)), &mut stat);
        return if kill_after.is_some() { 137 } else { 124 };
    }
    if preserve { 128 + sig } else { 124 }
}

// ---------------------------------------------------------------- shasum

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_shasum(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| shasum("shasum", 1, &a[1..]))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_sha1sum(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| shasum("sha1sum", 1, &a[1..]))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_sha256sum(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| shasum("sha256sum", 256, &a[1..]))
}

fn digest_hex(algo: u32, data: &mut dyn Read) -> std::io::Result<String> {
    let mut buf = vec![0u8; 64 * 1024];
    macro_rules! run {
        ($h:expr) => {{
            let mut h = $h;
            loop {
                let n = data.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                h.update(&buf[..n]);
            }
            hex::encode(h.finalize())
        }};
    }
    Ok(match algo {
        1 => run!(sha1::Sha1::new()),
        224 => run!(sha2::Sha224::new()),
        384 => run!(sha2::Sha384::new()),
        512 => run!(sha2::Sha512::new()),
        _ => run!(sha2::Sha256::new()),
    })
}

fn shasum(name: &str, mut algo: u32, a: &[String]) -> c_int {
    let mut check = false;
    let mut files = Vec::new();
    let mut i = 0;
    while i < a.len() {
        match a[i].as_str() {
            "-a" | "--algorithm" if i + 1 < a.len() => {
                match a[i + 1].parse() {
                    Ok(v @ (1 | 224 | 256 | 384 | 512)) => algo = v,
                    _ => return fail(name, format!("unsupported algorithm {}", a[i + 1]), 1),
                }
                i += 1;
            }
            "-c" | "--check" => check = true,
            "-b" | "-t" | "--binary" | "--text" => {}
            s if s.starts_with("-a") && s.len() > 2 => match s[2..].parse() {
                Ok(v @ (1 | 224 | 256 | 384 | 512)) => algo = v,
                _ => return fail(name, format!("unsupported algorithm {}", &s[2..]), 1),
            },
            s => files.push(s.to_string()),
        }
        i += 1;
    }
    if files.is_empty() {
        files.push("-".into());
    }
    let mut out = stdout();
    let mut status = 0;
    if check {
        for f in &files {
            let mut text = String::new();
            if let Err(e) = input(Some(f)).and_then(|mut r| r.read_to_string(&mut text)) {
                status = fail(name, format!("{f}: {e}"), 1);
                continue;
            }
            for line in text.lines().filter(|l| !l.trim().is_empty()) {
                let Some((want, path)) = line.split_once(char::is_whitespace) else { continue };
                let path = path.trim_start().trim_start_matches('*');
                let algo = match want.len() {
                    40 => 1,
                    56 => 224,
                    96 => 384,
                    128 => 512,
                    _ => 256,
                };
                let ok = std::fs::File::open(path)
                    .and_then(|mut file| digest_hex(algo, &mut file))
                    .map(|got| got.eq_ignore_ascii_case(want))
                    .unwrap_or(false);
                let _ = writeln!(out, "{path}: {}", if ok { "OK" } else { "FAILED" });
                if !ok {
                    status = 1;
                }
            }
        }
        return status;
    }
    for f in &files {
        match input(Some(f)).and_then(|mut r| digest_hex(algo, &mut r)) {
            Ok(hex) => {
                let _ = writeln!(out, "{hex}  {f}");
            }
            Err(e) => status = fail(name, format!("{f}: {e}"), 1),
        }
    }
    status
}

// ---------------------------------------------------------------- which

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_which(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| which(&a[1..]))
}

/// ios_system commands live in its dictionary, not on PATH; report them as `name`.
fn which(a: &[String]) -> c_int {
    let names: Vec<&String> = a.iter().filter(|s| !s.starts_with('-')).collect();
    if names.is_empty() {
        return fail("which", "usage: which name ...", 1);
    }
    let mut out = stdout();
    let mut status = 0;
    for name in names {
        if known_command(name) {
            let _ = writeln!(out, "/usr/bin/{name}");
        } else {
            status = 1;
        }
    }
    status
}

fn known_command(name: &str) -> bool {
    unsafe extern "C" {
        fn ios_executable(command: *const c_char) -> c_int;
    }
    let Ok(c) = CString::new(name) else { return false };
    unsafe { ios_executable(c.as_ptr()) != 0 }
}

// ---------------------------------------------------------------- unzip

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_unzip(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| crate::unzip::run(&a[1..], &mut stdout(), &mut stderr()))
}

// ---------------------------------------------------------------- yes

#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_yes(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| {
        let line = if a.len() > 1 { a[1..].join(" ") } else { "y".into() };
        let block = format!("{line}\n").repeat(512);
        let mut out = stdout();
        while out.write_all(block.as_bytes()).is_ok() {}
        0
    })
}

// ---------------------------------------------------------------- base64

/// GNU and BSD spellings: `-d`/`-D`/`--decode`, `-w N`/`-b N`/`--wrap=N` (0 = no wrap),
/// `-i`/`--ignore-garbage` (or BSD `-i FILE`), `-o FILE`, optional input FILE.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nr_cmd_base64(argc: c_int, argv: *mut *mut c_char) -> c_int {
    let a = unsafe { args(argc, argv) };
    wrap(|| base64_cmd(&a[1..]))
}

fn base64_cmd(a: &[String]) -> c_int {
    use base64::Engine as _;
    let (mut decode, mut wrap_at, mut garbage) = (false, 76usize, false);
    let (mut file, mut out_file) = (None::<String>, None::<String>);
    let mut i = 0;
    while i < a.len() {
        let arg = a[i].as_str();
        let next = a.get(i + 1).cloned();
        match arg {
            "-d" | "-D" | "--decode" => decode = true,
            "-w" | "-b" | "--wrap" | "--break" => {
                match next.as_deref().and_then(|v| v.parse().ok()) {
                    Some(n) => wrap_at = n,
                    None => return fail("base64", "invalid wrap size", 1),
                }
                i += 1;
            }
            "-i" | "--input" if next.as_deref().is_some_and(|f| std::path::Path::new(f).is_file()) => {
                file = next;
                i += 1;
            }
            "-i" | "--ignore-garbage" => garbage = true,
            "-o" | "--output" => {
                out_file = next;
                i += 1;
            }
            _ if arg.starts_with("--wrap=") || arg.starts_with("--break=") => {
                match arg.split_once('=').and_then(|(_, v)| v.parse().ok()) {
                    Some(n) => wrap_at = n,
                    None => return fail("base64", "invalid wrap size", 1),
                }
            }
            _ if arg.starts_with('-') && arg != "-" => return fail("base64", format!("unknown option {arg}"), 1),
            _ => file = Some(arg.to_string()),
        }
        i += 1;
    }
    let mut data = Vec::new();
    if let Err(e) = input(file.as_deref()).and_then(|mut r| r.read_to_end(&mut data)) {
        return fail("base64", e, 1);
    }
    let bytes = if decode {
        let text: Vec<u8> = data
            .into_iter()
            .filter(|b| !b.is_ascii_whitespace())
            .filter(|b| !garbage || b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
            .collect();
        match base64::engine::general_purpose::STANDARD.decode(&text) {
            Ok(v) => v,
            Err(e) => return fail("base64", format!("invalid input: {e}"), 1),
        }
    } else {
        let enc = base64::engine::general_purpose::STANDARD.encode(&data);
        let mut text = String::with_capacity(enc.len() + enc.len() / 64 + 1);
        if wrap_at == 0 {
            text.push_str(&enc);
        } else {
            for (n, chunk) in enc.as_bytes().chunks(wrap_at).enumerate() {
                if n > 0 {
                    text.push('\n');
                }
                text.push_str(std::str::from_utf8(chunk).unwrap_or_default());
            }
        }
        // GNU prints no newline with --wrap=0 or for empty input.
        if wrap_at != 0 && !text.is_empty() {
            text.push('\n');
        }
        text.into_bytes()
    };
    let result = match out_file.as_deref() {
        None | Some("-") => stdout().write_all(&bytes),
        Some(p) => std::fs::write(p, &bytes),
    };
    match result {
        Ok(()) => 0,
        Err(e) => fail("base64", e, 1),
    }
}
