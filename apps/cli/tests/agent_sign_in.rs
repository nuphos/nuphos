#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

/// A backend with one OpenCode agent whose sign-in goes through `steps`, one
/// per accepted answer. An answer of "refused" is not accepted.
fn serve(steps: Vec<Value>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let answers = Arc::new(Mutex::new(Vec::new()));
    let seen = answers.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            respond(stream.unwrap(), &steps, &mut seen.lock().unwrap());
        }
    });
    (address, answers)
}

fn respond(mut stream: TcpStream, steps: &[Value], answers: &mut Vec<String>) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let (mut request, mut length) = (String::new(), 0);
    reader.read_line(&mut request).unwrap();
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).unwrap();
        if header.trim().is_empty() {
            break;
        }
        if let Some(value) = header.to_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();

    let path = request.split(' ').nth(1).unwrap_or_default().split('?').next().unwrap_or_default();
    let mut status = "200 OK";
    let reply = match path {
        "/auth/me" => json!({ "user": { "id": "u1" }, "id": "u1" }),
        "/teams" => json!({ "teams": [{ "id": "t1", "name": "Acme" }] }),
        "/teams/t1/agent-runtimes" => json!({ "runtimes": [{ "id": "r1", "name": "OpenCode", "status": "active" }] }),
        "/teams/t1/agent-runtimes/r1/status" => json!({ "online": true }),
        "/teams/t1/agent-runtimes/r1/login/code" => {
            let sent: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(sent["attemptId"], "a1");
            match sent["code"].as_str().unwrap() {
                "refused" => {
                    status = "400 Bad Request";
                    json!({ "error": { "code": "runtime_login_invalid_code", "message": "That is not the address." } })
                }
                code => {
                    // The answered step stays until the agent has the next one.
                    let step = &steps[answers.len()];
                    answers.push(code.to_string());
                    json!({ "attemptId": "a1", "state": "awaiting_authorization", "step": step, "codeSubmitted": true })
                }
            }
        }
        "/teams/t1/agent-runtimes/r1/login" => match steps.get(answers.len()) {
            Some(step) => json!({ "attemptId": "a1", "state": "awaiting_authorization", "step": step }),
            None => json!({ "attemptId": "a1", "state": "connected" }),
        },
        _ => {
            status = "404 Not Found";
            json!({ "error": { "message": path } })
        }
    };
    let reply = reply.to_string();
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
        reply.len()
    );
}

fn sign_in(address: &str, typed: &str) -> Output {
    let dir = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_nuphos"))
        .args(["agents", "OpenCode", "--login"])
        .env_clear()
        // No PATH, so nothing opens a browser.
        .env("HOME", dir.path())
        .env("NUPHOS_CLI_CONFIG", dir.path().join("cli.yaml"))
        .env("NUPHOS_API_URL", address)
        .env("NUPHOS_CLI_TOKEN", "device-fixture")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(typed.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn a_sign_in_that_asks_first_is_answered_in_the_terminal() {
    let (address, answers) = serve(vec![
        json!({ "kind": "choose", "message": "Select provider", "options": [
            { "value": "opencode", "label": "OpenCode Zen", "hint": "recommended" },
            { "value": "openai", "label": "OpenAI" },
        ] }),
        json!({ "kind": "input", "message": "OpenAI API key", "secret": true }),
        json!({ "kind": "browser", "url": "https://example.com/approve", "paste": "address" }),
    ]);

    // "open" fits both, so it is asked again.
    let output = sign_in(&address, "open\n2\nkey-1\nrefused\nhttp://localhost:1/?code=x\n");

    let shown = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{shown}");
    assert_eq!(*answers.lock().unwrap(), ["openai", "key-1", "http://localhost:1/?code=x"]);
    for text in [
        "Select provider",
        "1. OpenCode Zen  (recommended)",
        "2. OpenAI",
        "OpenAI API key",
        "https://example.com/approve",
    ] {
        assert!(shown.contains(text), "{text:?} is missing from: {shown}");
    }
    assert!(shown.contains("That is not the address."), "{shown}");
    assert!(!shown.contains("with the code"), "{shown}");
    assert_eq!(String::from_utf8_lossy(&output.stdout), "OpenCode is signed in and ready.\n");
}

#[test]
fn a_question_nobody_can_answer_ends_the_command() {
    let (address, answers) = serve(vec![json!({ "kind": "input", "message": "AWS region" })]);

    let output = sign_in(&address, "");

    assert!(!output.status.success());
    let shown = String::from_utf8_lossy(&output.stderr);
    assert!(shown.contains("AWS region") && shown.contains("Run this in a terminal"), "{shown}");
    assert!(answers.lock().unwrap().is_empty());
}

#[test]
fn a_shortcut_adds_nothing_to_a_hidden_answer() {
    let (address, answers) = serve(vec![json!({ "kind": "input", "message": "API key", "secret": true })]);
    let dir = tempfile::tempdir().unwrap();
    // `script` gives the command a terminal, which hidden input needs.
    let mut child = Command::new("/usr/bin/script")
        .args(["-qec", &format!("{} agents OpenCode --login", env!("CARGO_BIN_EXE_nuphos")), "/dev/null"])
        .env_clear()
        .env("HOME", dir.path())
        .env("NUPHOS_CLI_CONFIG", dir.path().join("cli.yaml"))
        .env("NUPHOS_API_URL", &address)
        .env("NUPHOS_CLI_TOKEN", "device-fixture")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut screen = child.stdout.take().unwrap();
    let (mut shown, mut byte) = (Vec::new(), [0]);
    while !shown.ends_with(b"(hidden) > ") {
        screen.read_exact(&mut byte).unwrap();
        shown.push(byte[0]);
    }
    // The terminal turns raw just after the prompt.
    std::thread::sleep(std::time::Duration::from_millis(500));
    // Ctrl-W, Alt-B, then the key.
    let mut keyboard = child.stdin.take().unwrap();
    keyboard.write_all(b"\x17\x1bbkey-1\r").unwrap();
    screen.read_to_end(&mut shown).unwrap();

    assert!(child.wait().unwrap().success(), "{}", String::from_utf8_lossy(&shown));
    assert_eq!(*answers.lock().unwrap(), ["key-1"]);
}

#[test]
fn a_step_this_version_does_not_know_asks_for_an_update() {
    let (address, _) = serve(vec![json!({ "kind": "device" })]);

    let output = sign_in(&address, "");

    assert!(!output.status.success());
    let shown = String::from_utf8_lossy(&output.stderr);
    assert!(shown.contains("nuphos update"), "{shown}");
}
