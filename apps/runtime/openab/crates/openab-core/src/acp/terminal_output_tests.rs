use super::*;
use crate::acp::session_state::SessionState;

const LIMIT: usize = HEAD_BYTES + TAIL_BYTES;

/// Feeds `chunks` as a running command reports them and returns the tool's `terminal`.
fn run(chunks: &[&str]) -> Map<String, Value> {
    let mut terminal = Map::new();
    for chunk in chunks {
        let mut output = terminal
            .get("output")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        output.push_str(chunk);
        store(&mut terminal, output);
    }
    terminal
}

fn output(terminal: &Map<String, Value>) -> &str {
    terminal["output"].as_str().unwrap()
}

/// The kept text plus the count the marker states add up to everything that was printed.
fn accounts_for(terminal: &Map<String, Value>, printed: &str) {
    let chars = terminal["truncated"]["chars"].as_u64().unwrap();
    let kept = output(terminal).replacen(&marker(chars), "", 1);
    assert_eq!(
        kept.chars().count() as u64 + chars,
        printed.chars().count() as u64
    );
    assert!(kept.len() <= LIMIT, "kept {} bytes", kept.len());
}

fn pieces(text: &str, size: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    chars.chunks(size).map(|c| c.iter().collect()).collect()
}

fn lines(line: &str, bytes: usize) -> String {
    (0..)
        .map(|i| format!("{i} {line}\n"))
        .scan(0, |len, next| {
            (*len < bytes).then(|| {
                *len += next.len();
                next
            })
        })
        .collect()
}

#[test]
fn output_within_the_limit_is_kept_as_it_is() {
    for text in ["", "hello\n", &"a".repeat(LIMIT)] {
        let terminal = run(&[text]);
        assert_eq!(output(&terminal), text);
        assert!(!terminal.contains_key("truncated"));
    }
}

#[test]
fn output_just_over_the_limit_loses_its_middle() {
    let printed = "a b\n".repeat(LIMIT / 4) + "z";
    let terminal = run(&[&printed]);
    assert!(output(&terminal).contains(" characters truncated …]"));
    accounts_for(&terminal, &printed);
}

#[test]
fn long_ascii_emoji_and_cjk_keep_the_start_and_the_end() {
    for line in [
        "plain output line",
        "⚠️ 🚀 warning ⚠️",
        "長い出力の行です、終端を保つ",
    ] {
        let printed = lines(line, 2_000_000);
        let terminal = run(&[&printed]);
        assert!(output(&terminal).starts_with(&format!("0 {line}\n")));
        let last = printed.lines().last().unwrap();
        assert!(output(&terminal).ends_with(&format!("{last}\n")));
        accounts_for(&terminal, &printed);
    }
}

#[test]
fn text_without_spaces_or_line_breaks_is_cut_between_characters() {
    for text in ["界", "🚀"] {
        let printed = text.repeat(LIMIT);
        let terminal = run(&[&printed]);
        assert!(output(&terminal).starts_with(text));
        assert!(output(&terminal).ends_with(text));
        accounts_for(&terminal, &printed);
    }
}

#[test]
fn many_small_chunks_stay_bounded_and_counted() {
    let printed = lines("chunked ⚠️ output", 300_000);
    let chunks = pieces(&printed, 37);
    let terminal = run(&chunks.iter().map(String::as_str).collect::<Vec<_>>());
    assert!(output(&terminal).starts_with("0 chunked"));
    assert!(output(&terminal).ends_with("output\n"));
    accounts_for(&terminal, &printed);
}

/// A made-up key shaped like a GitHub token. It reaches the reader whole or not at all.
#[test]
fn a_key_is_never_left_in_pieces_by_a_cut() {
    let key = format!("ghp_{}", "Fak3Exampl3x".repeat(3));
    let pieces_of_it = |text: &str| {
        !text.contains(&key)
            && key
                .as_bytes()
                .windows(8)
                .any(|w| text.contains(std::str::from_utf8(w).unwrap()))
    };
    let total = LIMIT * 2;
    for filler in ["line\n", "word ", "nobreak_"] {
        // Every position at which the key can straddle either cut.
        for around in [HEAD_BYTES, total - TAIL_BYTES] {
            for at in (around - key.len() - 8..around + 8).step_by(1) {
                for around_key in [" ", "_"] {
                    let mut printed = filler.repeat(total / filler.len() + 1);
                    printed.truncate(total);
                    let held = format!("{around_key}{key}{around_key}");
                    printed.replace_range(at - 1..at + key.len() + 1, &held);
                    let terminal = run(&[&printed]);
                    assert!(!pieces_of_it(output(&terminal)), "{filler:?} at {at}");
                }
            }
        }
    }
}

#[test]
fn a_key_split_between_chunks_after_a_cut_is_left_out_whole() {
    let key = format!("ghp_{}", "Fak3Exampl3x".repeat(3));
    // One unbroken word, so the cut runs into the middle of the key.
    let long = format!("start {}{}", "x".repeat(LIMIT), &key[..20]);
    let terminal = run(&[&long, &key[20..], " done\n"]);
    assert!(!output(&terminal).contains(&key[20..28]));
    assert!(output(&terminal).ends_with("done\n"));
    accounts_for(&terminal, &format!("{long}{} done\n", &key[20..]));
}

#[test]
fn a_private_key_block_is_never_left_without_its_first_or_last_line() {
    let body = "FAKEKEYBODYFAKEKEYBODYFAKEKEYBODYFAKEKEYBODY\n".repeat(40);
    let begin = "-----BEGIN RSA PRIVATE KEY-----\n";
    let end = "-----END RSA PRIVATE KEY-----\n";
    let block = format!("{begin}{body}{end}");
    let safe = |text: &str| !text.contains("FAKEKEYBODY") || text.contains(&block);
    let filler = |bytes: usize| lines("filler", bytes);
    // Across the first cut.
    let printed = filler(HEAD_BYTES - 500) + &block + &filler(LIMIT * 2);
    assert!(safe(output(&run(&[&printed]))));
    // Across the second.
    let printed = filler(LIMIT) + &block + &filler(TAIL_BYTES - 1000);
    assert!(safe(output(&run(&[&printed]))));
    // Its last line arriving after its first was cut away.
    let started = filler(LIMIT) + begin + &body + &filler(TAIL_BYTES - 1000);
    let later = body.clone() + end;
    let cut_away = run(&[&started, &later]);
    let text = output(&cut_away);
    assert!(
        safe(text) || text.contains(begin),
        "{}",
        &text[text.len() - 200..]
    );
    let started = filler(LIMIT) + begin + &body.repeat(30);
    assert!(safe(output(&run(&[&started, end]))));
}

#[test]
fn a_running_command_is_capped_in_the_snapshot_and_its_update_is_not() {
    let state = SessionState::default();
    let printed = lines("output", 200_000);
    let mut params = json!({"update":{"sessionUpdate":"tool_call","toolCallId":"t","status":"in_progress",
        "content":[{"type":"terminal","terminalId":"term"}],"_meta":{"terminal_output":printed}}});
    state.observe_and_stamp(Some(&mut params));
    assert_eq!(params["update"]["_meta"]["terminal_output"], json!(printed));
    let held = |state: &SessionState| {
        state.snapshot()["tools"]["t"]["terminal"]["output"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert!(held(&state).len() < LIMIT + 100);
    state.observe(Some(
        &json!({"update":{"sessionUpdate":"tool_call_update","toolCallId":"t",
        "_meta":{"terminal_output_delta":printed}}}),
    ));
    assert!(held(&state).len() < LIMIT + 100);
    // A full output replaces what was held, marker and all.
    state.observe(Some(
        &json!({"update":{"sessionUpdate":"tool_call_update","toolCallId":"t",
        "_meta":{"terminal_output":"short\n"}}}),
    ));
    assert_eq!(held(&state), "short\n");
    // The final output leaves with its tool.
    state.observe(Some(
        &json!({"update":{"sessionUpdate":"tool_call_update","toolCallId":"t",
        "_meta":{"terminal_output":printed,"terminal_exit":{"exitCode":0}}}}),
    ));
    assert_eq!(state.snapshot()["tools"], json!({}));
}
