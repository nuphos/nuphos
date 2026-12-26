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
    // Masking reads through invisible characters, so none of them is a place to cut.
    for (hidden, filler) in [
        "",
        "\u{AD}",
        "\u{200B}",
        "\u{FE0F}",
        "\u{FEFF}",
        "\u{110BD}",
        "\u{1D173}",
        "\u{E0100}",
    ]
    .into_iter()
    .flat_map(|hidden| ["line\n", "word ", "nobreak_"].map(|filler| (hidden, filler)))
    {
        let printed_key = format!("{}{hidden}{}", &key[..16], &key[16..]);
        // Every position at which the key can straddle either cut.
        for around in [HEAD_BYTES, total - TAIL_BYTES] {
            for at in around - printed_key.len() - 8..around + 8 {
                for around_key in [" ", "_"] {
                    let mut printed = filler.repeat(total / filler.len() + 1);
                    printed.truncate(total);
                    let held = format!("{around_key}{printed_key}{around_key}");
                    printed.replace_range(at - 1..at + printed_key.len() + 1, &held);
                    let terminal = run(&[&printed]);
                    let shown = output(&terminal).replace(hidden, "");
                    assert!(!pieces_of_it(&shown), "{hidden:?} {filler:?} at {at}");
                }
            }
        }
    }
}

/// Some secrets are masked only by the name in front of them.
#[test]
fn a_value_is_never_left_without_its_name_by_a_cut() {
    let value = "Fak3Secr3t".repeat(4);
    let total = LIMIT * 2;
    let cut = total - TAIL_BYTES;
    let aws = ["=", "=\n", ": ", "\": \"", " =\n ", "\n= ", " => "]
        .map(|sep| format!("aws_secret_access_key{sep}"));
    let others = [
        "aws_session_token ",
        "sessionToken:\n",
        "AWS_SECRET_ACCESS_KEY\n:\n'",
        "\\\"SecretAccessKey\\\": \\\"",
        "\"SecretAccessKey\": \"",
        "\"SecretAccessKey\" :\"",
        "{\"Version\":1,\"SecretAccessKey\" = ",
    ];
    for name in aws.into_iter().chain(others.map(String::from)) {
        let named = format!("{name}{value}");
        for filler in ["line\n", "word "] {
            // Every position around the cut, and around the end of the kept start.
            for around in [HEAD_BYTES, cut] {
                for at in around - named.len() - 8..around + 8 {
                    let mut printed = filler.repeat(total / filler.len() + 1);
                    printed.truncate(total);
                    printed.replace_range(at - 1..at + named.len() + 1, &format!(" {named} "));
                    let terminal = run(&[&printed]);
                    let text = output(&terminal);
                    assert!(
                        !text.contains(&value) || text.contains(&named),
                        "{name:?} {filler:?} at {at}: {:?}",
                        &text[text.find(&value).unwrap_or(0).saturating_sub(60)..][..80],
                    );
                    accounts_for(&terminal, &printed);
                }
            }
        }
    }
}

/// Just past the limit, what is left out can be the value alone or its name alone.
#[test]
fn a_value_just_past_the_limit_stays_with_its_name() {
    let value = "Fak3Secr3t".repeat(4);
    let name = "aws_secret_access_key=\n";
    for before in (HEAD_BYTES - 100..HEAD_BYTES + 8).step_by(1) {
        let mut printed = "line\n".repeat(before / 5 + 1);
        printed.truncate(before);
        printed.push_str(&format!("\n{name}{value}\n"));
        printed.push_str(&"line\n".repeat((LIMIT + 60 - printed.len()) / 5));
        let text = run(&[&printed]);
        let text = output(&text);
        assert!(
            !text.contains(&value) || text.contains(&format!("{name}{value}")),
            "at {before}"
        );
    }
}

#[test]
fn a_cut_is_kept_outside_a_key_block() {
    let body = "Qk9EWUJPRFlCT0RZ".repeat(4);
    let total = LIMIT * 2;
    for eol in ["\n", "\\n"] {
        let begin = "-----BEGIN RSA PRIVATE KEY-----";
        let end = "-----END RSA PRIVATE KEY-----";
        let block = format!("{begin}{eol}{body}{eol}{body}{eol}{end}");
        for around in [HEAD_BYTES, total - TAIL_BYTES] {
            for at in around - block.len() - 8..around + 8 {
                let mut printed = "word ".repeat(total / 5 + 1);
                printed.truncate(total);
                printed.replace_range(at - 1..at + block.len() + 1, &format!(" {block} "));
                // At once, and in two parts.
                let split = at + block.len() - 12;
                for parts in [
                    vec![&printed[..]],
                    vec![&printed[..split], &printed[split..]],
                ] {
                    let terminal = run(&parts);
                    let shown = output(&terminal);
                    assert!(
                        !shown.contains(&body[..16]) || shown.contains(&block),
                        "{eol:?} at {at}"
                    );
                    accounts_for(&terminal, &printed);
                }
            }
        }
    }
}

#[test]
fn a_value_arriving_after_its_name_was_cut_away_is_left_out() {
    let value = "Fak3Secr3t".repeat(4);
    for (name, sep) in [
        ("aws_secret_access_key=", ""),
        ("aws_secret_access_key=\n", ""),
        ("aws_secret_access_key: ", ""),
        ("aws_secret_access_key\n", "= "),
    ] {
        let first = format!("start {}{name}", "x".repeat(LIMIT));
        let second = format!("{sep}{value} done\n");
        let terminal = run(&[&first, &second]);
        assert!(!output(&terminal).contains(&value), "{name:?}");
        assert!(output(&terminal).ends_with("done\n"));
        accounts_for(&terminal, &format!("{first}{second}"));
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

#[test]
fn a_label_before_wide_text_does_not_drop_the_end() {
    for line in ["⚠️ warning: 長い出力 🚀\n", "錯誤: 找不到 token: 已過期\n"] {
        let chunk = line.repeat(4096 / line.len());
        let whole = chunk.repeat(40);
        for parts in [vec![&whole[..]], vec![&chunk[..]; 40]] {
            let shown = output(&run(&parts)).len();
            assert!(
                shown > 60 * 1024,
                "{line:?}: expected over 61440 bytes, received {shown}"
            );
            assert!(output(&run(&parts)).ends_with(line), "{line:?}");
        }
    }
}

#[test]
fn a_cut_is_kept_outside_a_key_block_with_invisible_characters() {
    let body = "Qk9EWUJPRFlCT0RZ".repeat(4);
    let total = LIMIT * 2;
    for hidden in ["\u{200B}", "\u{AD}", "\u{FE0F}", "\u{E0100}"] {
        let begin = format!("--{hidden}---BE{hidden}GIN RSA PRIVATE KEY-----");
        let end = format!("-----E{hidden}ND RSA PRIVATE KEY---{hidden}--");
        let block = format!("{begin}\n{body}\n{body}\n{end}");
        for around in [HEAD_BYTES, total - TAIL_BYTES] {
            for at in around - block.len() - 8..around + 8 {
                let mut printed = "word ".repeat(total / 5 + 1);
                printed.truncate(total);
                printed.replace_range(at - 1..at + block.len() + 1, &format!(" {block} "));
                // In one piece, between the lines, and inside each delimiter line.
                for inside in [0, 7, block.find("\nQ").unwrap(), block.len() - 9] {
                    let mut split = at + inside;
                    while !printed.is_char_boundary(split) {
                        split += 1;
                    }
                    let parts = if inside == 0 {
                        vec![&printed[..]]
                    } else {
                        vec![&printed[..split], &printed[split..]]
                    };
                    let terminal = run(&parts);
                    let shown = output(&terminal);
                    assert!(
                        !shown.contains(&body[..16]) || shown.contains(&block),
                        "part of the block is shown: {hidden:?} at {at}"
                    );
                    accounts_for(&terminal, &printed);
                }
            }
        }
    }
}

#[test]
fn the_kept_end_stays_full_whatever_the_text_and_the_size_of_the_updates() {
    let mut short = Vec::new();
    for line in [
        "  \"id\": 12345,\n",
        "⚠️ warning: 長い出力 🚀\n",
        "錯誤: 找不到 token: 已過期\n",
        "🚀✨🎉 ",
        "漢字かな交じり文。\n",
        "password: the key is 長い and auth: basic\n",
        "src/auth/key.ts\n",
        "a: ",
    ] {
        let primed = line.repeat(LIMIT / line.len() + 100);
        let more = line.repeat(4 * 1024 / line.len());
        let big = line.repeat(2 * 104 * 1024 / line.len());
        for size in [0, 1, 8, 64, 4096] {
            let (terminal, printed) = if size == 0 {
                (run(&[&big]), big.clone())
            } else {
                let updates = pieces(&more, size);
                let mut parts = vec![primed.as_str()];
                parts.extend(updates.iter().map(String::as_str));
                (run(&parts), format!("{primed}{more}"))
            };
            let shown = output(&terminal).len();
            if shown <= LIMIT - 512 {
                short.push(format!("{line:?} size {size}: {shown}"));
            }
            accounts_for(&terminal, &printed);
        }
    }
    assert!(
        short.is_empty(),
        "expected over {} bytes, received:\n{}",
        LIMIT - 512,
        short.join("\n")
    );
}

#[test]
fn a_name_arriving_in_pieces_still_takes_its_value() {
    let value = "Fak3Secr3t".repeat(4);
    let first = format!("{}aws_secret_acc", "x".repeat(LIMIT + 1024));
    let last = format!(" {value} done\n");
    let terminal = run(&[&first, "ess_key=", &last]);
    assert!(!output(&terminal).contains(&value));
    assert!(output(&terminal).ends_with("done\n"));
}

/// The state carries what the next update needs about a cut, and none of the text left out.
#[test]
fn the_state_holds_no_output_text() {
    const VALUE: &str = "Fk9Qz3LmTr7Wb2NxVc5Hd8Jp4Ys6Ga1EuKo0BtRi";
    fn strings(value: &Value, into: &mut Vec<String>) {
        match value {
            Value::String(text) => into.push(text.clone()),
            Value::Array(items) => items.iter().for_each(|item| strings(item, into)),
            Value::Object(map) => map.values().for_each(|item| strings(item, into)),
            _ => {}
        }
    }
    let lower = VALUE.to_ascii_lowercase();
    let parts: Vec<&str> = (0..lower.len() - 7).map(|i| &lower[i..i + 8]).collect();
    let name = "aws_secret_access_key=\n";
    // `before` is how much of the output past the value starts falls ahead of the kept end.
    for before in [0, 1, VALUE.len() / 2, VALUE.len(), VALUE.len() + 1] {
        for size in [0, 1, 8, 64, 4096] {
            let kept = TAIL_BYTES + before - VALUE.len() - 1;
            let after = "z\n".repeat(kept / 2);
            let pad = " ".repeat(kept - after.len());
            let printed = format!("{}{name}{VALUE}\n{pad}{after}", "x\n".repeat(HEAD_BYTES));
            // Whole, or with the part around the value arriving in updates of `size` bytes.
            let from = printed.find(VALUE).unwrap() - name.len();
            let updates = match size {
                0 => vec![printed.clone()],
                size => {
                    let walked = VALUE.len() + name.len() + 32;
                    let fed = from + TAIL_BYTES - 16;
                    let fed = fed.min(printed.len() - walked);
                    let mut updates = vec![printed[..fed].to_string()];
                    updates.extend(pieces(&printed[fed..], size));
                    updates
                }
            };
            let state = SessionState::default();
            let mut arrived = String::new();
            for (i, update) in updates.iter().enumerate() {
                arrived.push_str(update);
                state.observe(Some(
                    &json!({"update":{"sessionUpdate":"tool_call","toolCallId":"t",
                    "status":"in_progress","content":[{"type":"terminal","terminalId":"term"}],
                    "_meta":{"terminal_output_delta":update}}}),
                ));
                let snapshot = state.snapshot();
                let cut = &snapshot["tools"]["t"]["terminal"]["truncated"];
                let Some(chars) = cut["chars"].as_u64() else {
                    continue;
                };
                if let Some(left) = cut["left"].as_str() {
                    let left = left.trim_end_matches(' ');
                    assert!(
                        VALUE_NAMES.iter().any(|name| name.starts_with(left)),
                        "expected the start of a name, received {left:?} ({before} {size} {i})"
                    );
                }
                // Once the name is left out, no part of its value is anywhere in the state.
                let output = snapshot["tools"]["t"]["terminal"]["output"]
                    .as_str()
                    .unwrap();
                if output.contains(&name[..name.len() - 2]) || chars == 0 {
                    continue;
                }
                let mut held = Vec::new();
                strings(&snapshot, &mut held);
                let found: Vec<&String> = held
                    .iter()
                    .filter(|text| {
                        let text = text.to_ascii_lowercase();
                        parts.iter().any(|part| text.contains(part))
                    })
                    .collect();
                assert_eq!(
                    found,
                    Vec::<&String>::new(),
                    "{before} bytes, updates of {size}, update {i}"
                );
            }
        }
    }
}
