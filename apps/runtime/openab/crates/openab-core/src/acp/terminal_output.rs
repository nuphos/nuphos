//! Bounds a running command's output as `runtime_state` carries it: the whole snapshot is sent
//! again on each change, so only the start and the end are kept. The update itself, and the
//! agent's own tool result, are not touched.
//!
//! A cut falls only at a line break, or else at whitespace or a wide character, so a key is kept
//! whole or left out, and masking downstream still recognises it.
use serde_json::{json, Map, Value};

const HEAD_BYTES: usize = 16 * 1024;
const TAIL_BYTES: usize = 48 * 1024;
/// How far a cut moves to reach a line break before it settles for another break.
const LINE_SEARCH_BYTES: usize = 4 * 1024;

fn marker(chars: u64) -> String {
    format!("\n[… {chars} characters truncated …]\n")
}

/// Never part of a key. Invisible characters are not breaks: masking reads through them.
fn is_break(c: char) -> bool {
    c.is_whitespace() || (c >= '\u{2600}' && !matches!(c, '\u{FE00}'..='\u{FEFF}' | '\u{E0000}'..))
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
        Some(begin) if !window[begin..end].contains("-----END ") => begin,
        _ => end,
    }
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
        )
    });
    let (head, mut tail, mut chars, mid_word) = match cut {
        Some((at, chars, mid_word)) => (
            &output[..at],
            &output[at + marker(chars).len()..],
            chars,
            mid_word,
        ),
        None if output.len() <= HEAD_BYTES + TAIL_BYTES => {
            terminal.insert("output".into(), Value::String(output));
            return;
        }
        None => {
            let end = head_end(&output);
            (&output[..end], &output[end..], 0, false)
        }
    };
    let mut still_mid_word = false;
    if mid_word {
        let skipped = after_first_break(tail);
        still_mid_word = skipped.is_none();
        let skipped = skipped.unwrap_or(tail.len());
        chars += tail[..skipped].chars().count() as u64;
        tail = &tail[skipped..];
    }
    if tail.len() > TAIL_BYTES {
        let (start, mid) = tail_start(tail);
        chars += tail[..start].chars().count() as u64;
        tail = &tail[start..];
        still_mid_word = mid;
    }
    // Checked on every change: the block's last line can arrive long after the cut.
    let orphaned = orphaned_key_len(tail);
    chars += tail[..orphaned].chars().count() as u64;
    tail = &tail[orphaned..];
    let capped = format!("{head}{}{tail}", marker(chars));
    terminal.insert(
        "truncated".into(),
        json!({"at": head.len(), "chars": chars, "midWord": still_mid_word}),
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
