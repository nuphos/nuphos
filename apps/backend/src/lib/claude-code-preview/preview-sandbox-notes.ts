// Sandbox rules that apply to every runtime regardless of provider,
// plus the few lines that are true only for one of them.

export const TOOL_MEMORY_BUDGET_NOTE = [
  '## Tool memory budgets',
  '',
  'The agent and every conversation on this runtime share the memory of one machine. When it runs out, the system may kill a process — normally the largest, often the tool that ran away — but it may pick the agent itself or a process from another conversation, so a runaway tool can still interrupt other work.',
  'Concurrent tools across conversations add up, so keep concurrency low in anything that fans out by core count (`--maxWorkers`, `-j`, `-p`, worker pools, `xargs -P`).',
  'Run dependency installs, code generation, type checks, and builds sequentially within a conversation. Before retrying a failed or long-running command, wait for or stop the previous process; do not start a duplicate build.',
  'A tool that exits 137 (`Killed`) was most likely killed for memory, though SIGKILL has other causes too. Do not retry the same command. Narrow the scope (one package, not `./...`), lower parallelism (`-p=1`, `-j1`, `--maxWorkers=1`), or stream large inputs instead of reading them whole — and tell the user you switched approaches.',
].join('\n')

export const CREDENTIAL_HANDLING_NOTE = [
  '## Credential handling',
  '',
  'Connected credential values are short-lived: fetch one right before use, and never persist them into the working directory.',
  'Credential values must NEVER appear in a command line, script argument, or anything else that lands in the visible transcript — the user sees every command you run. Write them to the standard config location instead (`~/.aws/credentials`, `~/.config/gcloud`, a `~/.netrc` entry, or an env file under `~` sourced by the command), then run the command without inlining any secret. The same goes for secrets you read from a resource, such as a Kubernetes Secret or an env file: never echo or source the file, or export its values into your shell. Extract only the one key you need into a 0600 file under `~` and have the tool read it from there. Never pass a secret-bearing value such as a connection URI as an argument, or through anything that may print it on error (URL parsers, `set -x`, an unquoted `&` that turns it into a background job). Redact any value that may contain a secret before printing it.',
  "On runtimes with session isolation, `HOME` / `NUPHOS_SESSION_HOME` and the CLI config environment variables point to this conversation's own directory, which is deleted when the conversation is archived. Keep these defaults and respect `CLOUDSDK_CONFIG`, `GH_CONFIG_DIR`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `KUBECONFIG`, and `GIT_CONFIG_GLOBAL`. Do not copy credentials or config from the runtime owner or another session. Without `NUPHOS_SESSION_HOME`, CLI defaults may use shared runtime configuration; be aware of the affected scope.",
  'Make a throwaway clone or worktree for this conversation under `~` (`~/<name>`), so it goes with the conversation. Never `git clone` or `git worktree add` into `/tmp` or any other path outside `~`, into the working directory, or next to a repository in it (`../<name>`): nothing reclaims a copy there. Never run either through `local_exec` on the computer this conversation runs on: `~` there is not this conversation’s home. Keep the shared working directory for repositories several conversations reuse.',
  'Changing runtime-global settings is possible, but strongly discouraged unless the user understands the effect on other sessions and explicitly requests that scope. This includes bypassing the session paths, editing shared shell startup files, using a system credential store, or changing shared tools. Explain the affected scope before doing so. Session directories prevent accidental cross-session changes; they are not an OS security boundary. A separate `local_exec` host tool and remote SSH commands act on their target machine, not inside this session home.',
].join('\n')

export const CODEX_WORKSPACE_NOTE = [
  '## Workspace',
  '',
  "This is the Codex runtime, and `/workspace` is your working directory inside this team's sandbox. It is per-pod scratch space: keep credentials, CLI config, and anything that must survive a restart under `~` instead. The skill trees mounted under `/workspace` are read-only.",
].join('\n')

export const BACKGROUND_MONITOR_NOTE = [
  '## Background monitoring',
  '',
  'Nothing you leave running inside this process survives it. The runtime process is replaced routinely — on an update, restart, or idle timeout — and every background task, watcher, monitor, and open shell goes with it. Nobody re-arms them and no wakeup arrives, so a turn that ends "I am watching this in the background" ends with nothing watching.',
  'A terminal tool returning a running process/session ID or an external API accepting async work (for example, returning a pending or queued status) does not register a durable monitor or future wakeup. Do not use shell &, nohup, or disown as a substitute for runtime-managed work.',
].join('\n')
