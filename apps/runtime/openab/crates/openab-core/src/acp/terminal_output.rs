//! Bounds a running command's output as `runtime_state` carries it: the whole snapshot is sent
//! again on each change, so only the start and the end are kept. The update itself, and the
//! agent's own tool result, are not touched.
//!
//! A cut falls only at a line break, or else at whitespace or a wide character, so a key is kept
//! whole or left out, and the value after a name that is left out goes with it: masking downstream
//! still recognises what is kept.
use serde_json::{json, Map, Value};

const HEAD_BYTES: usize = 16 * 1024;
const TAIL_BYTES: usize = 48 * 1024;
/// How far a cut moves to reach a line break before it settles for another break.
const LINE_SEARCH_BYTES: usize = 4 * 1024;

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

/// Whether what follows `word` may be its value: it ends in a separator, or it names a secret
/// and holds no value of its own. None for quotes and the like, which change nothing.
fn names_a_value(word: &str) -> Option<bool> {
    const NAMES: [&str; 10] = [
        "secret",
        "token",
        "password",
        "passwd",
        "pwd",
        "key",
        "credential",
        "auth",
        "bearer",
        "basic",
    ];
    let word: String = word
        .chars()
        .filter(|c| c.is_ascii_graphic() && !matches!(c, '"' | '\'' | '\\'))
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if word.is_empty() {
        return None;
    }
    // What the word ends on, so `{"a":1,"token"` names a value and `token=abc` holds its own.
    let last = word.rsplit(['=', ':', ',']).next().unwrap_or_default();
    Some(
        word.ends_with(['=', ':'])
            || word.ends_with("=>")
            || NAMES.iter().any(|name| last.contains(name)),
    )
}

/// Updates `owed`, whether a value is still to be left out, for `text` having been left out.
fn note_left_out(owed: &mut bool, text: &str) {
    if let Some(names) = text.split_whitespace().rev().find_map(names_a_value) {
        *owed = names;
    }
}

/// Leaves out of the start of `tail` the words that follow a name left out ahead of it. Returns
/// how much, and whether the last of them may still be arriving.
fn value_len(tail: &str, owed: &mut bool) -> (usize, bool) {
    let mut at = 0;
    while *owed {
        let rest = tail[at..].trim_start();
        let start = tail.len() - rest.len();
        let end = rest.find(char::is_whitespace);
        note_left_out(owed, &rest[..end.unwrap_or(rest.len())]);
        match end {
            Some(end) => at = start + end,
            None => return (tail.len(), !rest.is_empty()),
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
    match window[..end].rfind("-----BEGIN ") {
        Some(begin) if !has_end_line(&window[begin..end]) => begin,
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
    let Some(end) = tail.find("-----END ") else {
        return 0;
    };
    if tail[..end].contains("-----BEGIN ") {
        return 0;
    }
    let after = end + "-----END ".len();
    tail[after..]
        .find("-----")
        .map_or(tail.len(), |i| after + i + "-----".len())
}

/// Stores `output` on a tool's `terminal`, cut once it passes the limit. `terminal.truncated`
/// records where the marker is, so later output only ever moves the kept end.
pub(super) fn store(terminal: &mut Map<String, Value>, output: String) {
    let cut = terminal.get("truncated").map(|cut| {
        (
            cut["at"].as_u64().unwrap_or(0) as usize,
            cut["chars"].as_u64().unwrap_or(0),
            cut["midWord"] == true,
            cut["owed"] == true,
        )
    });
    let (head, mut tail, mut chars, mid_word, mut owed) = match cut {
        Some((at, chars, mid_word, owed)) => (
            &output[..at],
            &output[at + marker(chars).len()..],
            chars,
            mid_word,
            owed,
        ),
        None if output.len() <= HEAD_BYTES + TAIL_BYTES => {
            terminal.insert("output".into(), Value::String(output));
            return;
        }
        None => {
            let end = head_end(&output);
            let mut owed = false;
            note_left_out(&mut owed, &output[..end]);
            (&output[..end], &output[end..], 0, false, owed)
        }
    };
    let mut still_mid_word = false;
    if mid_word {
        let skipped = after_first_break(tail);
        still_mid_word = skipped.is_none();
        let skipped = skipped.unwrap_or(tail.len());
        chars += tail[..skipped].chars().count() as u64;
        note_left_out(&mut owed, &tail[..skipped]);
        tail = &tail[skipped..];
    }
    if tail.len() > TAIL_BYTES {
        let (start, mid) = tail_start(tail);
        chars += tail[..start].chars().count() as u64;
        note_left_out(&mut owed, &tail[..start]);
        tail = &tail[start..];
        still_mid_word = mid;
    }
    // The first kept word may be the second of a two-word name, such as `api key`.
    let first = tail
        .split_whitespace()
        .next()
        .filter(|word| word.len() <= 16);
    owed |= first.and_then(names_a_value) == Some(true);
    // A kept value would lose the name that masking knows it by.
    let (skipped, arriving) = value_len(tail, &mut owed);
    chars += tail[..skipped].chars().count() as u64;
    tail = &tail[skipped..];
    still_mid_word |= arriving;
    // Checked on every change: the block's last line can arrive long after the cut.
    let orphaned = orphaned_key_len(tail);
    chars += tail[..orphaned].chars().count() as u64;
    tail = &tail[orphaned..];
    let capped = format!("{head}{}{tail}", marker(chars));
    terminal.insert(
        "truncated".into(),
        json!({"at": head.len(), "chars": chars, "midWord": still_mid_word, "owed": owed}),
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
