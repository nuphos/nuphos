//! Bounds a running command's output as `runtime_state` carries it: the whole snapshot is sent
//! again on each change, so only the start and the end are kept. The update itself, and the
//! agent's own tool result, are not touched.
//!
//! A cut falls only at a line break, or else at whitespace or a wide character, so a key is kept
//! whole or left out, and the value after a name that is left out goes with it: masking downstream
//! still recognises what is kept.
use serde_json::{json, Map, Value};
use std::borrow::Cow;

const HEAD_BYTES: usize = 16 * 1024;
const TAIL_BYTES: usize = 48 * 1024;
/// How far a cut moves to reach a line break before it settles for another break.
const LINE_SEARCH_BYTES: usize = 4 * 1024;

/// `text` with every non-ASCII character that is not a break skipped, so a delimiter line is found
/// however masking reads it, with the way back to a place in `text`.
struct Seen<'a> {
    text: Cow<'a, str>,
    /// Where in the view something was skipped, and how many bytes were skipped up to there.
    gaps: Vec<(usize, usize)>,
}

impl<'a> Seen<'a> {
    fn new(text: &'a str) -> Self {
        let skipped = |c: char| !c.is_ascii() && !is_break(c);
        let mut gaps = Vec::new();
        let mut removed = 0;
        if !text.is_ascii() {
            for (i, c) in text.char_indices().filter(|(_, c)| skipped(*c)) {
                let at = i - removed;
                removed += c.len_utf8();
                gaps.push((at, removed));
            }
        }
        let text = if gaps.is_empty() {
            Cow::Borrowed(text)
        } else {
            Cow::Owned(text.chars().filter(|c| !skipped(*c)).collect())
        };
        Seen { text, gaps }
    }

    /// The place in the original text of the byte at `at` in the view.
    fn original(&self, at: usize) -> usize {
        let before = self.gaps.partition_point(|gap| gap.0 <= at);
        at + before.checked_sub(1).map_or(0, |i| self.gaps[i].1)
    }
}

fn marker(chars: u64) -> String {
    format!("\n[… {chars} characters truncated …]\n")
}

/// Never part of a key: whitespace, or a wide character. Masking reads through format and
/// variation selector characters, and none of these ranges holds one.
fn is_break(c: char) -> bool {
    c.is_whitespace()
        || matches!(c,
            '\u{2600}'..='\u{27BF}'
            | '\u{3000}'..='\u{9FFF}'
            | '\u{AC00}'..='\u{D7A3}'
            | '\u{F900}'..='\u{FAFF}'
            | '\u{FF01}'..='\u{FF60}'
            | '\u{1F300}'..='\u{1FAFF}'
            | '\u{20000}'..='\u{3FFFF}')
}

/// The names masking knows a value by when it has no shape of its own: `aws-secret` in the
/// backend's nuphos-rule.ts.
const VALUE_NAMES: [&str; 4] = [
    "aws_secret_access_key",
    "secretaccesskey",
    "aws_session_token",
    "sessiontoken",
];
/// What may stand between such a name and its value, besides whitespace.
const BETWEEN: [char; 6] = ['=', ':', '"', '\'', '\\', '>'];

/// Updates `left`, how far the text left out so far ends into one of `VALUE_NAMES`. It only ever
/// holds a start of one of those names, never the text read, and a space after a whole name that
/// something may stand between and its value.
fn note_left_out(left: &mut String, text: &str) {
    for c in text.chars().filter(|c| c.is_ascii() || is_break(*c)) {
        if c.is_whitespace() || BETWEEN.contains(&c) {
            if VALUE_NAMES.contains(&left.as_str()) {
                left.push(' ');
            } else if !left.ends_with(' ') {
                left.clear();
            }
            continue;
        }
        if left.ends_with(' ') {
            left.clear();
        }
        left.push(c.to_ascii_lowercase());
        while !VALUE_NAMES
            .iter()
            .any(|name| name.starts_with(left.as_str()))
        {
            left.remove(0);
        }
    }
}

fn owes_a_value(left: &str) -> bool {
    let word = left.trim_end();
    VALUE_NAMES.iter().any(|name| word.ends_with(name))
}

/// Leaves out of the start of `tail` the value of a name left out ahead of it. Returns how much,
/// and whether the last word left out may still be arriving.
fn value_len(tail: &str, left: &mut String) -> (usize, bool) {
    let mut at = 0;
    while owes_a_value(left) {
        let rest = tail[at..].trim_start();
        let start = tail.len() - rest.len();
        let end = rest.find(char::is_whitespace);
        let next = end.map_or(tail.len(), |end| start + end);
        note_left_out(left, &tail[at..next]);
        at = next;
        if end.is_none() {
            return (at, !rest.is_empty());
        }
    }
    (at, false)
}

fn floor_boundary(text: &str, mut at: usize) -> usize {
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn after_first_break(text: &str) -> Option<usize> {
    text.char_indices()
        .find(|(_, c)| is_break(*c))
        .map(|(i, c)| i + c.len_utf8())
}

/// Where the kept start ends.
fn head_end(text: &str) -> usize {
    let window = &text[..floor_boundary(text, HEAD_BYTES)];
    let end = match window.rfind('\n') {
        Some(i) if i + LINE_SEARCH_BYTES >= window.len() => i + 1,
        _ => window
            .char_indices()
            .rfind(|(_, c)| is_break(*c))
            .map_or(0, |(i, c)| i + c.len_utf8()),
    };
    // A private key block the cut would leave open is left out whole.
    let seen = Seen::new(&window[..end]);
    match seen.text.rfind("-----BEGIN ") {
        Some(begin) if !has_end_line(&seen.text[begin..]) => seen.original(begin),
        _ => end,
    }
}

/// Whether `block` holds a whole `-----END <label>-----` line.
fn has_end_line(block: &str) -> bool {
    block
        .split_once("-----END ")
        .is_some_and(|(_, label)| label.contains("-----"))
}

/// Where the kept end starts, and whether everything before it ran to the end of `text` in the
/// middle of a word, whose rest is still to come.
fn tail_start(text: &str) -> (usize, bool) {
    let mut from = text.len().saturating_sub(TAIL_BYTES);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    let rest = &text[from..];
    let start = if text[..from].ends_with('\n') {
        Some(from)
    } else {
        rest.find('\n')
            .filter(|i| *i < LINE_SEARCH_BYTES)
            .map(|i| from + i + 1)
            .or_else(|| {
                text[..from]
                    .ends_with(is_break)
                    .then_some(from)
                    .or_else(|| after_first_break(rest).map(|i| from + i))
            })
    };
    start.map_or((text.len(), true), |start| (start, false))
}

/// How much of the kept end closes a private key block whose start is left out.
fn orphaned_key_len(tail: &str) -> usize {
    let seen = Seen::new(tail);
    let Some(end) = seen.text.find("-----END ") else {
        return 0;
    };
    if seen.text[..end].contains("-----BEGIN ") {
        return 0;
    }
    let after = end + "-----END ".len();
    seen.text[after..]
        .find("-----")
        .map_or(tail.len(), |i| seen.original(after + i + "-----".len()))
}

/// Stores `output` on a tool's `terminal`, cut once it passes the limit. `terminal.truncated`
/// records where the marker is, so later output only ever moves the kept end.
pub(super) fn store(terminal: &mut Map<String, Value>, output: String) {
    let cut = terminal.get("truncated").map(|cut| {
        (
            cut["at"].as_u64().unwrap_or(0) as usize,
            cut["chars"].as_u64().unwrap_or(0),
            cut["midWord"] == true,
            cut["left"].as_str().unwrap_or("").to_string(),
        )
    });
    let (head, mut tail, mut chars, mid_word, mut left) = match cut {
        Some((at, chars, mid_word, left)) => (
            &output[..at],
            &output[at + marker(chars).len()..],
            chars,
            mid_word,
            left,
        ),
        None if output.len() <= HEAD_BYTES + TAIL_BYTES => {
            terminal.insert("output".into(), Value::String(output));
            return;
        }
        None => {
            let end = head_end(&output);
            let mut left = String::new();
            note_left_out(&mut left, &output[..end]);
            (&output[..end], &output[end..], 0, false, left)
        }
    };
    let mut still_mid_word = false;
    if mid_word {
        let skipped = after_first_break(tail);
        still_mid_word = skipped.is_none();
        let skipped = skipped.unwrap_or(tail.len());
        chars += tail[..skipped].chars().count() as u64;
        note_left_out(&mut left, &tail[..skipped]);
        tail = &tail[skipped..];
    }
    if tail.len() > TAIL_BYTES {
        let (start, mid) = tail_start(tail);
        chars += tail[..start].chars().count() as u64;
        note_left_out(&mut left, &tail[..start]);
        tail = &tail[start..];
        still_mid_word = mid;
    }
    // A kept value would lose the name that masking knows it by.
    let (skipped, arriving) = value_len(tail, &mut left);
    chars += tail[..skipped].chars().count() as u64;
    tail = &tail[skipped..];
    still_mid_word |= arriving;
    // Checked on every change: the block's last line can arrive long after the cut.
    let orphaned = orphaned_key_len(tail);
    chars += tail[..orphaned].chars().count() as u64;
    note_left_out(&mut left, &tail[..orphaned]);
    tail = &tail[orphaned..];
    let capped = format!("{head}{}{tail}", marker(chars));
    terminal.insert(
        "truncated".into(),
        json!({"at": head.len(), "chars": chars, "midWord": still_mid_word, "left": left}),
    );
    terminal.insert("output".into(), Value::String(capped));
}

/// Replaces the output outright, as a full `terminal_output` does.
pub(super) fn replace(terminal: &mut Map<String, Value>, output: &str) {
    terminal.remove("truncated");
    store(terminal, output.to_string());
}

#[cfg(test)]
#[path = "terminal_output_tests.rs"]
mod tests;
