//! `unzip`: the common subset of Info-ZIP's unzip, on the `zip` crate.
//!
//! `unzip [-l|-p] [-o|-n] [-q] [-j] [-d DIR] FILE[.zip] [NAME ...] [-x NAME ...]`. Options may
//! also follow the archive (`unzip a.zip -d out`), NAMEs may use `*` and `?`, and exit codes
//! follow Info-ZIP: 0 ok, 1 warnings (an entry was skipped), 9 the archive cannot be read,
//! 10 bad options, 11 no entry matched. There is no terminal to prompt on, so an existing file
//! is left alone and reported unless `-o` (overwrite) or `-n` (keep, silently) is given.
//! Entries are only ever written under DIR: names that would leave it, symlinks that would
//! point out of it, and entries whose path goes through a symlink already under DIR are skipped.

use std::io::Read;
use std::io::Write;
use std::os::raw::c_int;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

const USAGE: &str = "usage: unzip [-l|-p] [-o|-n] [-q] [-j] [-d dir] file[.zip] [name ...] [-x name ...]";

#[derive(Default)]
struct Opts {
    list: bool,
    pipe: bool,
    overwrite: bool,
    never: bool,
    quiet: bool,
    junk_paths: bool,
    dir: Option<String>,
    archive: Option<String>,
    include: Vec<String>,
    exclude: Vec<String>,
}

fn parse(args: &[String]) -> Result<Opts, String> {
    let mut o = Opts::default();
    let mut excluding = false;
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        i += 1;
        if arg.len() > 1 && arg.starts_with('-') {
            excluding = false;
            let flags = &arg[1..];
            for (n, c) in flags.char_indices() {
                match c {
                    'l' => o.list = true,
                    'p' => o.pipe = true,
                    'o' => o.overwrite = true,
                    'n' => o.never = true,
                    'q' => o.quiet = true,
                    'j' => o.junk_paths = true,
                    'x' => excluding = true,
                    'd' => {
                        let rest = &flags[n + 1..];
                        if !rest.is_empty() {
                            o.dir = Some(rest.to_string());
                        } else if i < args.len() {
                            o.dir = Some(args[i].clone());
                            i += 1;
                        } else {
                            return Err("-d needs a directory".into());
                        }
                        break;
                    }
                    _ => return Err(format!("unknown option -{c}")),
                }
            }
        } else if o.archive.is_none() {
            o.archive = Some(arg.clone());
        } else if excluding {
            o.exclude.push(arg.clone());
        } else {
            o.include.push(arg.clone());
        }
    }
    if o.archive.is_none() {
        return Err(USAGE.into());
    }
    if o.list && o.pipe {
        return Err("-l and -p cannot be combined".into());
    }
    Ok(o)
}

/// `*` matches any run of characters (including `/`), `?` one character.
fn glob(pat: &[u8], name: &[u8]) -> bool {
    let (mut p, mut n) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while n < name.len() {
        if p < pat.len() && (pat[p] == b'?' || pat[p] == name[n]) {
            p += 1;
            n += 1;
        } else if p < pat.len() && pat[p] == b'*' {
            star = Some(p);
            mark = n;
            p += 1;
        } else if let Some(s) = star {
            p = s + 1;
            mark += 1;
            n = mark;
        } else {
            return false;
        }
    }
    pat[p..].iter().all(|&c| c == b'*')
}

fn selected(o: &Opts, name: &str) -> bool {
    let hit = |pats: &[String]| pats.iter().any(|p| glob(p.as_bytes(), name.as_bytes()));
    (o.include.is_empty() || hit(&o.include)) && !hit(&o.exclude)
}

/// The DOS timestamp of an entry as local time, like Info-ZIP.
fn mtime(dt: zip::DateTime) -> Option<std::time::SystemTime> {
    // SAFETY: mktime only reads and normalises the tm it is given.
    let secs = unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        tm.tm_year = c_int::from(dt.year()) - 1900;
        tm.tm_mon = c_int::from(dt.month()) - 1;
        tm.tm_mday = c_int::from(dt.day());
        tm.tm_hour = c_int::from(dt.hour());
        tm.tm_min = c_int::from(dt.minute());
        tm.tm_sec = c_int::from(dt.second());
        tm.tm_isdst = -1;
        libc::mktime(&mut tm)
    };
    let secs = u64::try_from(secs).ok()?;
    Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs))
}

/// Whether `target`, a symlink stored at `link` (relative to the extraction root), stays inside
/// the root.
fn link_stays_inside(link: &Path, target: &str) -> bool {
    let target = Path::new(target);
    if target.is_absolute() {
        return false;
    }
    let mut depth: usize = link.components().count().saturating_sub(1);
    for c in target.components() {
        match c {
            Component::Normal(_) => depth += 1,
            Component::CurDir => {}
            Component::ParentDir if depth > 0 => depth -= 1,
            _ => return false,
        }
    }
    true
}

/// The first path under `root` on the way to `rel` that is a symlink, if any: its ancestors, and
/// `rel` itself when `whole` is set. Entries are never created through such a path, so an entry's
/// real location is always its archive path and `link_stays_inside` holds for links extracted
/// earlier in the same run.
fn through_symlink(root: &Path, rel: &Path, whole: bool) -> Option<PathBuf> {
    let parts: Vec<_> = rel.components().collect();
    let n = if whole { parts.len() } else { parts.len().saturating_sub(1) };
    let mut p = root.to_path_buf();
    for c in &parts[..n] {
        p.push(c);
        match std::fs::symlink_metadata(&p) {
            Ok(m) if m.file_type().is_symlink() => return Some(p),
            Ok(_) => {}
            Err(_) => return None,
        }
    }
    None
}

/// Runs `unzip` with `args` (without the program name). Messages go to `out` like Info-ZIP's;
/// errors to `err`.
pub fn run(args: &[String], out: &mut dyn Write, err: &mut dyn Write) -> c_int {
    let o = match parse(args) {
        Ok(o) => o,
        Err(e) => {
            let _ = writeln!(err, "unzip: {e}");
            return 10;
        }
    };
    let mut path = o.archive.clone().unwrap_or_default();
    if !Path::new(&path).exists() && !path.ends_with(".zip") && Path::new(&format!("{path}.zip")).exists() {
        path.push_str(".zip");
    }
    let file = match std::fs::File::open(&path) {
        Ok(f) => f,
        Err(e) => {
            let _ = writeln!(err, "unzip: cannot find or open {path}: {e}");
            return 9;
        }
    };
    let mut zip = match zip::ZipArchive::new(std::io::BufReader::new(file)) {
        Ok(z) => z,
        Err(e) => {
            let _ = writeln!(err, "unzip: {path}: not a readable zip archive: {e}");
            return 9;
        }
    };
    if !o.pipe && !(o.quiet && !o.list) {
        let _ = writeln!(out, "Archive:  {path}");
    }
    let root = PathBuf::from(o.dir.as_deref().unwrap_or("."));
    if !o.list
        && !o.pipe
        && let Err(e) = std::fs::create_dir_all(&root)
    {
        let _ = writeln!(err, "unzip: cannot create {}: {e}", root.display());
        return 1;
    }
    let mut status = 0;
    let mut matched = 0usize;
    let (mut total, mut listed) = (0u64, 0usize);
    if o.list {
        let _ = writeln!(out, "  Length      Date    Time    Name");
        let _ = writeln!(out, "---------  ---------- -----   ----");
    }
    let mut warn = |err: &mut dyn Write, msg: String| {
        let _ = writeln!(err, "unzip: {msg}");
        status = 1;
    };
    for i in 0..zip.len() {
        let name = match zip.name_for_index(i) {
            Some(Ok(n)) => n.into_owned(),
            _ => {
                warn(err, format!("entry {i}: unreadable name, skipped"));
                continue;
            }
        };
        if !selected(&o, &name) {
            continue;
        }
        matched += 1;
        if o.list {
            let Ok(entry) = zip.by_index_raw(i) else {
                warn(err, format!("{name}: unreadable entry, skipped"));
                continue;
            };
            let size = entry.size();
            let dt = entry.last_modified().unwrap_or_default();
            total += size;
            listed += 1;
            let _ = writeln!(
                out,
                "{size:>9}  {:02}-{:02}-{:04} {:02}:{:02}   {name}",
                dt.month(),
                dt.day(),
                dt.year(),
                dt.hour(),
                dt.minute()
            );
            continue;
        }
        let mut entry = match zip.by_index(i) {
            Ok(e) => e,
            Err(zip::result::ZipError::UnsupportedArchive(m)) if m == zip::result::ZipError::PASSWORD_REQUIRED => {
                warn(err, format!("{name}: encrypted entries are not supported, skipped"));
                continue;
            }
            Err(e) => {
                warn(err, format!("{name}: {e}, skipped"));
                continue;
            }
        };
        if o.pipe {
            if entry.is_file() {
                match std::io::copy(&mut entry, out) {
                    Ok(_) => {}
                    // The reader went away (`unzip -p a.zip | head`): stop quietly, as Info-ZIP
                    // does when SIGPIPE ends it.
                    Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => break,
                    Err(e) => warn(err, format!("{name}: {e}")),
                }
            }
            continue;
        }
        let Some(rel) = entry.enclosed_name() else {
            warn(err, format!("{name}: path leaves the extraction directory, skipped"));
            continue;
        };
        let rel = if o.junk_paths {
            if entry.is_dir() {
                continue;
            }
            match rel.file_name() {
                Some(f) => PathBuf::from(f),
                None => continue,
            }
        } else {
            rel
        };
        let dest = root.join(&rel);
        if let Some(link) = through_symlink(&root, &rel, entry.is_dir()) {
            warn(err, format!("{name}: path goes through the symlink {}, skipped", link.display()));
            continue;
        }
        if entry.is_dir() {
            if let Err(e) = std::fs::create_dir_all(&dest) {
                warn(err, format!("{name}: {e}"));
            } else if !o.quiet {
                let _ = writeln!(out, "   creating: {}", dest.display());
            }
            continue;
        }
        if let Some(parent) = dest.parent()
            && let Err(e) = std::fs::create_dir_all(parent)
        {
            warn(err, format!("{name}: {e}"));
            continue;
        }
        if let Ok(meta) = std::fs::symlink_metadata(&dest) {
            if o.never {
                continue;
            }
            if !o.overwrite {
                warn(err, format!("{}: already exists, not overwritten (use -o to overwrite, -n to keep)", dest.display()));
                continue;
            }
            // Replace rather than write through: an existing symlink would redirect the write.
            let removed = if meta.is_dir() { std::fs::remove_dir(&dest) } else { std::fs::remove_file(&dest) };
            if let Err(e) = removed {
                warn(err, format!("{}: cannot replace: {e}", dest.display()));
                continue;
            }
        }
        if entry.is_symlink() {
            let mut target = String::new();
            if let Err(e) = entry.read_to_string(&mut target) {
                warn(err, format!("{name}: {e}"));
                continue;
            }
            if !link_stays_inside(&rel, &target) {
                warn(err, format!("{name}: symlink to {target} leaves the extraction directory, skipped"));
                continue;
            }
            match std::os::unix::fs::symlink(&target, &dest) {
                Ok(()) if !o.quiet => {
                    let _ = writeln!(out, "    linking: {} -> {target}", dest.display());
                }
                Ok(()) => {}
                Err(e) => warn(err, format!("{name}: {e}")),
            }
            continue;
        }
        let stored = entry.compression() == zip::CompressionMethod::Stored;
        let written = std::fs::File::create(&dest).and_then(|mut f| {
            std::io::copy(&mut entry, &mut f)?;
            if let Some(t) = entry.last_modified().and_then(mtime) {
                let _ = f.set_modified(t);
            }
            Ok(())
        });
        if let Err(e) = written {
            warn(err, format!("{name}: {e}"));
            continue;
        }
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(mode & 0o777));
        }
        if !o.quiet {
            let verb = if stored { " extracting" } else { "  inflating" };
            let _ = writeln!(out, "{verb}: {}", dest.display());
        }
    }
    if o.list {
        let _ = writeln!(out, "---------                     -------");
        let _ = writeln!(out, "{total:>9}                     {listed} file{}", if listed == 1 { "" } else { "s" });
    }
    if matched == 0 && !(o.include.is_empty() && o.exclude.is_empty()) {
        let _ = writeln!(err, "unzip: no entries in {path} match the given names");
        return 11;
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nr-unzip-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn archive(dir: &Path, entries: &[(&str, Option<&[u8]>)], links: &[(&str, &str)]) -> String {
        let path = dir.join("a.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        let opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
        for (name, body) in entries {
            match body {
                Some(b) => {
                    w.start_file(*name, opts).unwrap();
                    w.write_all(b).unwrap();
                }
                None => w.add_directory(*name, opts).unwrap(),
            }
        }
        for (name, target) in links {
            w.add_symlink(*name, *target, opts).unwrap();
        }
        w.finish().unwrap();
        path.to_string_lossy().into_owned()
    }

    fn unzip(args: &[&str]) -> (c_int, String, String) {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = run(&args, &mut out, &mut err);
        (code, String::from_utf8_lossy(&out).into_owned(), String::from_utf8_lossy(&err).into_owned())
    }

    #[test]
    fn extracts_into_a_directory_given_after_the_archive() {
        let d = tmp("extract");
        let a = archive(&d, &[("d/", None), ("d/a.txt", Some(b"hi\n")), ("d/sub/b.sh", Some(b"yo\n"))], &[]);
        let out = d.join("out");
        let (code, stdout, stderr) = unzip(&[&a, "-d", out.to_str().unwrap()]);
        assert_eq!((code, stderr.as_str()), (0, ""), "{stdout}");
        assert_eq!(std::fs::read(out.join("d/a.txt")).unwrap(), b"hi\n");
        assert_eq!(std::fs::read(out.join("d/sub/b.sh")).unwrap(), b"yo\n");
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(std::fs::metadata(out.join("d/sub/b.sh")).unwrap().permissions().mode() & 0o777, 0o755);
        assert!(stdout.contains("inflating:") || stdout.contains("extracting:"), "{stdout}");
    }

    #[test]
    fn keeps_existing_files_unless_told_otherwise() {
        let d = tmp("existing");
        let a = archive(&d, &[("f.txt", Some(b"new"))], &[]);
        let out = d.join("out");
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("f.txt"), b"old").unwrap();
        let dir = out.to_str().unwrap();
        assert_eq!(unzip(&["-q", &a, "-d", dir]).0, 1);
        assert_eq!(std::fs::read(out.join("f.txt")).unwrap(), b"old");
        assert_eq!(unzip(&["-nq", &a, "-d", dir]).0, 0);
        assert_eq!(std::fs::read(out.join("f.txt")).unwrap(), b"old");
        assert_eq!(unzip(&["-oq", &a, "-d", dir]).0, 0);
        assert_eq!(std::fs::read(out.join("f.txt")).unwrap(), b"new");
    }

    #[test]
    fn lists_pipes_and_filters() {
        let d = tmp("list");
        let a = archive(&d, &[("x/a.txt", Some(b"aa")), ("x/b.md", Some(b"bbb"))], &[]);
        let (code, stdout, _) = unzip(&["-l", &a]);
        assert_eq!(code, 0);
        assert!(stdout.contains("x/a.txt") && stdout.contains("x/b.md") && stdout.contains("        5                     2 files"), "{stdout}");
        assert_eq!(unzip(&["-p", &a, "*.md"]), (0, "bbb".into(), String::new()));
        assert_eq!(unzip(&["-p", &a, "-x", "*.md"]).1, "aa");
        assert_eq!(unzip(&["-p", &a, "nothing"]).0, 11);
    }

    #[test]
    fn never_writes_outside_the_directory() {
        let d = tmp("escape");
        let a = archive(&d, &[("../evil.txt", Some(b"x")), ("ok.txt", Some(b"ok"))], &[("link", "../../etc"), ("inner", "ok.txt")]);
        let out = d.join("out");
        let (code, _, stderr) = unzip(&["-q", &a, "-d", out.to_str().unwrap()]);
        assert_eq!(code, 1, "{stderr}");
        assert!(!d.join("evil.txt").exists());
        assert!(std::fs::symlink_metadata(out.join("link")).is_err());
        assert_eq!(std::fs::read_link(out.join("inner")).unwrap(), Path::new("ok.txt"));
        assert_eq!(std::fs::read(out.join("ok.txt")).unwrap(), b"ok");

        // A chain of links that each look inside on their own: a -> ., then a/b -> .. (really
        // out/b -> out/..), then a file written through b.
        let chain = d.join("chain.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&chain).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        w.add_symlink("a", ".", opts).unwrap();
        w.add_symlink("a/b", "..", opts).unwrap();
        w.start_file("b/pwned.txt", opts).unwrap();
        w.write_all(b"escaped").unwrap();
        w.add_directory("a/c", opts).unwrap();
        w.finish().unwrap();
        let out = d.join("chain");
        let (code, _, stderr) = unzip(&["-q", chain.to_str().unwrap(), "-d", out.to_str().unwrap()]);
        assert_eq!(code, 1, "{stderr}");
        assert!(!d.join("pwned.txt").exists(), "{stderr}");
        assert!(!out.join("../pwned.txt").exists(), "{stderr}");
        // a/b is refused, so b/pwned.txt lands in a real directory inside out.
        assert!(std::fs::symlink_metadata(out.join("b")).unwrap().is_dir(), "{stderr}");
        assert_eq!(std::fs::read(out.join("b/pwned.txt")).unwrap(), b"escaped");
        assert!(!out.join("c").exists(), "{stderr}");
        assert_eq!(std::fs::read_link(out.join("a")).unwrap(), Path::new("."));
    }

    #[test]
    fn reports_a_missing_or_bad_archive_and_bad_options() {
        let d = tmp("bad");
        let missing = d.join("none.zip");
        assert_eq!(unzip(&[missing.to_str().unwrap()]).0, 9);
        let junk = d.join("junk.zip");
        std::fs::write(&junk, b"not a zip").unwrap();
        assert_eq!(unzip(&[junk.to_str().unwrap()]).0, 9);
        assert_eq!(unzip(&["-Z", "a.zip"]).0, 10);
        assert_eq!(unzip(&[]).0, 10);
    }

    #[test]
    fn globs() {
        assert!(glob(b"*.txt", b"a/b.txt"));
        assert!(glob(b"a/?.txt", b"a/b.txt"));
        assert!(!glob(b"*.md", b"a/b.txt"));
        assert!(glob(b"*", b""));
    }
}
