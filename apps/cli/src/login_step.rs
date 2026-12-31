//! The questions a sign-in asks before it authorizes, as OpenCode's and
//! DeepSeek Harness's do: a list to pick from, a field to type, or a page to
//! open that may hand something back. Prompts go to stderr, so stdout keeps
//! only the result.

use std::io::{BufRead, IsTerminal};

use anyhow::{bail, Result};
use crossterm::event::{Event, KeyCode, KeyEventKind, KeyModifiers};
use serde_json::Value;

use crate::render::clean;

/// Prints what the step asks; returns the page to open, if it has one.
pub fn show<'a>(agent: &str, step: &'a Value) -> Result<Option<&'a str>> {
    Ok(match step["kind"].as_str().unwrap_or_default() {
        "choose" => {
            eprintln!("\n{}\n", text(&step["message"]));
            let options = options(step);
            let numbered: Vec<(usize, &Value)> = options.iter().enumerate().collect();
            print_options(&numbered);
            None
        }
        "input" => {
            eprintln!("\n{}", text(&step["message"]));
            None
        }
        "browser" => {
            let page = step["url"].as_str().filter(|url| !url.is_empty());
            match page {
                Some(url) => eprintln!("\nSign {agent} in at:\n\n  {}\n", clean(url)),
                None => eprintln!("\nSign {agent} in:\n"),
            }
            if step["paste"] == "address" {
                eprintln!("Your browser then ends on a page that does not load. Copy its full address.");
            } else {
                for line in step["instructions"].as_str().unwrap_or_default().lines() {
                    eprintln!("{}", clean(line));
                }
            }
            if step["paste"].is_null() {
                eprintln!("Waiting for approval…");
            }
            page
        }
        _ => bail!("This CLI version does not support this sign-in step. Run `nuphos update` and try again."),
    })
}

/// Whether the step waits for an answer; a page without one is only approved.
pub fn takes_answer(step: &Value) -> bool {
    step["kind"] != "browser" || !step["paste"].is_null()
}

/// Asks for the answer. `None` is an empty line for a page, which may have
/// finished the sign-in on its own.
pub fn answer(step: &Value) -> Result<Option<String>> {
    let kind = step["kind"].as_str().unwrap_or_default();
    let prompt = match (kind, step["placeholder"].as_str()) {
        ("choose", _) => "Number or name: ".to_string(),
        ("input", Some(example)) => format!("({}) > ", clean(example)),
        ("input", None) => "> ".to_string(),
        _ if step["paste"] == "address" => "Paste the address (Enter if already signed in): ".to_string(),
        _ => "Paste the code the page shows (Enter if already signed in): ".to_string(),
    };
    loop {
        let typed = if step["secret"] == true { read_secret(&prompt)? } else { read_line(&prompt)? };
        let typed = typed.trim();
        if kind == "browser" {
            return Ok((!typed.is_empty()).then(|| typed.to_string()));
        }
        if typed.is_empty() {
            continue;
        }
        if kind != "choose" {
            return Ok(Some(typed.to_string()));
        }
        let options = options(step);
        let matches = pick(options, typed);
        match matches[..] {
            [(_, option)] => return Ok(option["value"].as_str().map(String::from)),
            [] => eprintln!("Nothing in the list matches '{}'.", clean(typed)),
            _ => print_options(&matches),
        }
    }
}

/// A line from stdin, for a prompt printed to stderr. A closed stdin is an
/// error: nobody is there to answer.
pub fn read_line(prompt: &str) -> Result<String> {
    eprint!("{prompt}");
    let mut line = String::new();
    if std::io::stdin().lock().read_line(&mut line)? == 0 {
        eprintln!();
        bail!("The sign-in is waiting for an answer. Run this in a terminal.");
    }
    Ok(line)
}

/// A line the terminal does not show, for an API key.
fn read_secret(prompt: &str) -> Result<String> {
    if !std::io::stdin().is_terminal() {
        return read_line(prompt);
    }
    eprint!("(hidden) {prompt}");
    crossterm::terminal::enable_raw_mode()?;
    let typed = read_hidden();
    let _ = crossterm::terminal::disable_raw_mode();
    eprintln!();
    typed
}

fn read_hidden() -> Result<String> {
    let mut typed = String::new();
    loop {
        let Event::Key(key) = crossterm::event::read()? else { continue };
        if key.kind == KeyEventKind::Release {
            continue;
        }
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let alt = key.modifiers.contains(KeyModifiers::ALT);
        // Windows reports AltGr, which types characters such as `@`, as both.
        let shortcut = (ctrl || alt) && !(cfg!(windows) && ctrl && alt);
        match key.code {
            KeyCode::Enter => return Ok(typed),
            KeyCode::Char('c' | 'd') if ctrl => bail!("Cancelled."),
            KeyCode::Char('u') if ctrl => typed.clear(),
            KeyCode::Char(c) if !shortcut => typed.push(c),
            KeyCode::Backspace => {
                typed.pop();
            }
            _ => {}
        }
    }
}

fn options(step: &Value) -> &[Value] {
    step["options"].as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text(value: &Value) -> String {
    clean(value.as_str().unwrap_or_default())
}

/// The options `typed` means, with their place in the list: the one with that
/// number, else every one with that value or label, else every one whose label
/// contains it.
fn pick<'a>(options: &'a [Value], typed: &str) -> Vec<(usize, &'a Value)> {
    let all = || options.iter().enumerate();
    let typed = typed.to_lowercase();
    let is = |field: &Value| field.as_str().is_some_and(|s| s.to_lowercase() == typed);
    if let Some(option) = typed.parse::<usize>().ok().and_then(|n| all().nth(n.checked_sub(1)?)) {
        return vec![option];
    }
    let exact: Vec<_> = all().filter(|(_, o)| is(&o["value"]) || is(&o["label"])).collect();
    if !exact.is_empty() {
        return exact;
    }
    // A number not in the list only fits a name that starts with it.
    let number = typed.chars().all(|c| c.is_ascii_digit());
    let fits = |label: String| if number { label.starts_with(&typed) } else { label.contains(&typed) };
    all().filter(|(_, o)| fits(text(&o["label"]).to_lowercase())).collect()
}

fn print_options(options: &[(usize, &Value)]) {
    for (index, option) in options {
        let hint = option["hint"].as_str().map(|hint| format!("  ({})", clean(hint))).unwrap_or_default();
        eprintln!("{:>4}. {}{hint}", index + 1, text(&option["label"]));
    }
    eprintln!();
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{pick, takes_answer};

    #[test]
    fn an_option_is_picked_by_number_value_label_or_part_of_it() {
        let options = [
            json!({ "value": "opencode", "label": "OpenCode Zen" }),
            json!({ "value": "openai", "label": "OpenAI" }),
            json!({ "value": "302ai", "label": "302.AI" }),
        ];
        let places = |typed| pick(&options, typed).into_iter().map(|(index, _)| index).collect::<Vec<_>>();
        assert_eq!(places("2"), [1]);
        assert_eq!(places("OPENAI"), [1]);
        assert_eq!(places("opencode zen"), [0]);
        assert_eq!(places("zen"), [0]);
        assert_eq!(places("open"), [0, 1]);
        // No such number, but part of a name.
        assert_eq!(places("302"), [2]);
        for nothing in ["0", "4", "claude"] {
            assert!(places(nothing).is_empty(), "{nothing}");
        }
    }

    #[test]
    fn two_options_with_the_same_name_are_both_listed() {
        let options =
            [json!({ "value": "a", "label": "Coding Plan" }), json!({ "value": "b", "label": "Coding Plan" })];
        assert_eq!(pick(&options, "coding plan").len(), 2);
        assert_eq!(pick(&options, "2")[0].0, 1);
    }

    #[test]
    fn a_page_without_a_paste_field_takes_no_answer() {
        assert!(!takes_answer(&json!({ "kind": "browser", "url": "https://example.com" })));
        assert!(takes_answer(&json!({ "kind": "browser", "url": "", "paste": "code" })));
        assert!(takes_answer(&json!({ "kind": "input", "message": "Key" })));
    }
}
