# Nuphos CLI

`nuphos` is a terminal client for Nuphos agents. It talks to the
same API as the desktop and iOS apps (`POST /agent/chat` and its event stream),
and its layout follows the Codex CLI: it takes over the whole terminal, the
conversation scrolls above a composer pinned to the bottom, and a reply streams
in full rather than in a fixed-height box.

## Install

```sh
curl -fsSL https://nuphos.ai/install | sh
```

`nuphos.ai/install` redirects to `apps/cli/install.sh` at a release tag. It
installs the newest release for macOS or Linux (x86_64 and arm64) into
`~/.local/bin`, after checking its SHA-256. When that directory is not on
`PATH`, it adds one `export PATH=…` line to your login shell's profile
(`~/.zprofile` for zsh, `~/.bash_profile` or `~/.profile` for bash), once;
open a new shell afterwards. `NUPHOS_NO_MODIFY_PATH=1` skips that,
`NUPHOS_VERSION` pins a version and `NUPHOS_INSTALL_DIR` changes the directory.

The TUI checks for a newer release when it starts and says so; `nuphos update`
installs it in place. `NUPHOS_NO_UPDATE_CHECK=1` turns the check off.

## Usage

```sh
nuphos                    # TUI: new agent in the default team
nuphos resume [SESSION]   # TUI on a previous agent, or a picker
```

A new agent opens on a home screen with the shortcuts; typing anything
switches to the agent. `ctrl+\` (`ctrl+4` in terminals without the
kitty keyboard protocol) lists your agents as the desktop's sidebar does (Pinned, Shared, Agents;
`p` pins or unpins, in the same favorites), and
switching away from a reply leaves it running on the server.

It opens in the team used last (the first team the first time) and shows
which one; `/team` in the TUI, `nuphos team NAME` or `--team` switch it.

Over SSH, or on Linux without a display, `nuphos login` shows a code
instead of opening a browser: enter it at nuphos.ai/device on any device and
approve it as yourself, or as an agent with its own name in one team. An
agent's messages show as that agent, via you, and it cannot change your
account, tokens, team membership or billing. `nuphos login --device` picks
this flow anywhere; `nuphos login --token -` takes an agent token minted on
nuphos.ai, and `NUPHOS_CLI_TOKEN` uses one without saving it. Each device
sign-in and agent token is listed by `nuphos token list` and on nuphos.ai,
and can be revoked on its own. An agent signed in with its own token can
change the name and avatar its messages show, and nothing else, with
`nuphos agent-profile --name NAME --avatar FILE|URL`.

The first run
signs in through the browser and, if you are not in a team yet, asks for a
name and creates one. Rent a computer from Nuphos or connect your own in Nuphos, then sign in an existing runtime:

```sh
nuphos team "Acme" --create           # create a team and make it the default
nuphos agents "Claude Code" --login   # sign a Cloud runtime in again
```

Rent a computer from Nuphos or connect your own in Nuphos. Signing in
opens the provider's page; paste the code it shows back into the terminal.
An agent that asks questions first, such as OpenCode, asks them there too: pick
from the list by number or name, and type a key without it being shown.

Every TUI action is also a command that needs no terminal, for scripts and
other agents. `--json` prints machine-readable output.

```sh
nuphos exec "list the EKS clusters"          # send, print the reply, exit
echo "..." | nuphos exec --session ID        # continue an agent
nuphos exec --approve --agent Codex "..."    # allow commands needing approval
nuphos conversations [QUERY]                 # recent agents / find one by title
nuphos triggers [SESSION]                    # a task's Triggers (or yours) with last and next run
nuphos triggers usage TRIGGER                # what a trigger spent in the last 7 days
nuphos team [NAME] [--create]                # list teams / set the default / create
nuphos agents                                # list runtimes (Claude Code, Codex, …)
nuphos agents NAME --session ID              # move a task to runtime NAME
nuphos agents NAME --default                 # start every new task in the team on NAME
nuphos agents NAME --login                   # sign an existing runtime in
nuphos bots                                  # list your Bots in the team
nuphos bots NAME --create [--avatar A]       # create a Bot
nuphos bots NAME --create --agent RUNTIME    # ... on a chosen runtime
nuphos bots NAME --token                     # a token that is NAME in its channels and its Tasks over MCP, until NAME is archived
nuphos model                                 # list the runtime's models
nuphos model [VALUE] [--effort E] --session ID
nuphos stop --session ID
nuphos vault enroll [--name N]               # add this device to your end-to-end encrypted vault
nuphos vault devices | approve ID | remove-device ID
nuphos vault fingerprint [--user ID]         # on a computer added from Desktop: the fingerprint to compare when approving it
echo -n "..." | nuphos vault set NAME        # save an item; the value comes from stdin
nuphos vault get NAME | list | rm NAME
nuphos vault get NAME --computer [--user ID]  # on a computer added from Desktop's "Add to Vault", once approved
nuphos vault team status | join | approve ID [CODE]  # the team key of an end-to-end encrypted team on this device
nuphos vault team code --team ID [--user ID]  # on such a computer: the code an administrator approves it with
nuphos login | logout
nuphos login --device                        # sign in with a code approved on another device
nuphos login --token -                       # an agent token from nuphos.ai/settings/tokens, on stdin
nuphos token list | revoke ID                # your device sign-ins and agent tokens
nuphos agent                                 # run this computer's runtimes
nuphos agent --join -                        # join with a one-time token from stdin, then run them
```

`nuphos agent` runs this computer's local runtimes, as the desktop app does: the
Claude Code and Codex you already have installed show up in every team you
belong to while it runs. Only you can start an agent on them, but once
you move an agent onto this computer, anyone in that team can continue
it, and their messages run commands here, as you. It needs Node.js 22 or newer. On first
use it downloads the runtime for this release (openab and the ACP adapters)
into `~/.local/share/nuphos/runtime`. On macOS it reuses your terminal Claude
login; if none exists, it asks you to sign in to that shared login. Linux and
Windows use a separate Claude sign-in for Nuphos. Codex uses your `codex login`. It
runs as its own computer, so the desktop app on the same computer is unaffected;
`NUPHOS_LOCAL_RUNTIME_DIR` points it at a locally staged runtime instead.

On macOS, the Desktop app and the iPhone can open this Mac's screen as the
desktop of a conversation running here, as they can with the desktop app. The
bundled `mac-screen-host` serves it and holds the permissions itself, not your
terminal or `node`. The first time the screen is opened, macOS asks on this Mac
to allow `mac-screen-host` under **Screen Recording** (to show the screen) and
**Accessibility** (to control it); open it again after allowing. Someone must be
signed in to the Mac's desktop, since a locked Mac or the login window cannot be
shown. `nuphos agent` runs as a LaunchAgent in that desktop, also when started
over SSH while someone is signed in (see below). On a Mac
without a display, approve the two prompts once through the built-in Screen
Sharing.

On Linux, `nuphos agent` runs one desktop for the computer, shared by all of its
conversations, when `Xvnc`, `xfce4-session` and `open-computer-use` are on
`PATH`. Otherwise, on an X11 session with TigerVNC's `x0vncserver` on `PATH`, it
hands this computer's own screen over the same way; Wayland is not supported
yet. On Windows, only the desktop app hands the screen over, not `nuphos agent`.

### On a server

A machine nobody signs in on, such as a VM, a Mac mini or a container, joins
with a one-time token instead of a session. Create one while signed in
(`POST /agent/devices/join-tokens`, valid 15 minutes by default), or on a
self-hosted backend with `nuphos-admin join-token --team <id>` in its container
(and add `--api-url` with that backend's URL), then on the machine:

```sh
curl -fsSL https://nuphos.ai/install | sh -s -- --join <token>
```

Given `--join`, the installer starts `nuphos agent` by its path, so
it works before `~/.local/bin` is on `PATH`. From a script or cloud-init, write
the token to a file only the runtime's account can read and pipe it:
`nuphos agent --join - < /run/nuphos-join`.

The token works once. The machine keeps its own credential in
`~/.local/share/nuphos/agent/device-credential.json` (`NUPHOS_AGENT_HOME`
moves it); later runs need neither the token nor a sign-in. The credential
opens only this machine's tunnel. Revoking it
(`DELETE /agent/devices/<deviceId>/credential`) disconnects the machine, and
`nuphos agent` then exits with status 78, as it does for a used or expired
token, until it joins again with a new one.

On Linux with systemd, `nuphos agent` does not stay in the foreground: it
installs the user service `nuphos-agent` and starts it, so the runtime starts
again after a crash or a reboot. With `--join` it returns once the machine has
joined. The service runs `nuphos agent` with the `PATH` and `NUPHOS_*`
variables of the shell that installed it, plus any proxy and CA variables
(`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY`,
`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`) and
[model-provider variables](#your-own-model-provider) set there (kept in
`~/.config/nuphos/agent.env`, readable only by you);
run `nuphos agent` again to refresh them. A revoked computer or a refused token
exits with status 78, which the service does not restart. `nuphos update`
restarts the service on the new version. Its log is
`journalctl --user -u nuphos-agent -f`; `systemctl --user disable --now
nuphos-agent` stops it. Without linger, user services start at the user's first
sign-in rather than at boot: `nuphos agent` turns linger on when the system
allows it, and otherwise asks you to run `sudo loginctl enable-linger "$USER"`.
Use a dedicated non-root account: anyone who controls that account acts as this
machine in Nuphos, and agents' commands run as it. On Linux without a systemd
user manager (a container), or when a systemd unit runs it directly,
`nuphos agent` runs the runtime in the foreground.

On macOS, `nuphos agent` likewise installs the LaunchAgent `ai.nuphos.agent`
(`~/Library/LaunchAgents/ai.nuphos.agent.plist`) and loads it into your desktop
session, so the runtime keeps running after the terminal closes and starts
again after a crash and whenever you sign in. With `--join` it returns once the
machine has joined. A LaunchAgent starts at sign-in, so for a start at boot turn
on automatic login for that user. Over SSH with nobody signed in to the Mac's
desktop, it is written and starts at the next sign-in. A revoked computer exits
with status 0 under launchd, which restarts only a failed exit. Its log is
`~/Library/Logs/nuphos-agent.log`; `launchctl bootout gui/$(id -u)/ai.nuphos.agent`
stops it until the next sign-in, and removing the plist as well stops it for good.

### Your own model provider

Claude Code, Codex and Antigravity can bill your own provider instead of a
Claude, ChatGPT or Google sign-in: Amazon Bedrock, Google Vertex AI, Microsoft
Foundry, Azure OpenAI, the Gemini API, or any Anthropic-, OpenAI- or
Gemini-compatible gateway. Set the variables each CLI already reads where you
run `nuphos agent`; it passes on only the ones in the list below, and only when
set. The service keeps them with its other
variables (`~/.config/nuphos/agent.env` or the LaunchAgent plist, both readable
only by you), so run `nuphos agent` again from a shell with the new values to
change or remove them. A container or a hand-written unit just sets them in the
environment of `nuphos agent`.

| Agent       | Provider                         | Variables                                                                                                                                                                                       |
| ----------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | Amazon Bedrock                   | `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_REGION`, and `AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN` or `AWS_PROFILE` (an instance role needs none) |
| Claude Code | Google Vertex AI                 | `CLAUDE_CODE_USE_VERTEX=1`, `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION`, `GOOGLE_APPLICATION_CREDENTIALS`                                                                                  |
| Claude Code | Microsoft Foundry                | `CLAUDE_CODE_USE_FOUNDRY=1`, `ANTHROPIC_FOUNDRY_RESOURCE` or `ANTHROPIC_FOUNDRY_BASE_URL`, `ANTHROPIC_FOUNDRY_API_KEY`                                                                          |
| Claude Code | Gateway or API key               | `ANTHROPIC_BASE_URL`, and `ANTHROPIC_AUTH_TOKEN` (sent as a bearer token) or `ANTHROPIC_API_KEY`                                                                                                |
| Claude Code | Claude account token             | `CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token`; an API key or gateway token, set with it or in the agent's or the terminal's own settings, is used instead                                |
| Codex       | Azure OpenAI, gateway or API key | `OPENAI_API_KEY`, and `OPENAI_BASE_URL` (for Azure OpenAI `https://<resource>.openai.azure.com/openai/v1`)                                                                                      |
| Antigravity | Google Vertex AI                 | `AGY_ADC_AUTH=1`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, and `GOOGLE_APPLICATION_CREDENTIALS` (else gcloud's `application-default login` file); `GOOGLE_CLOUD_QUOTA_PROJECT`          |
| Antigravity | Gemini API or gateway            | `GEMINI_API_KEY`, and `GOOGLE_GEMINI_BASE_URL` for a gateway serving the Gemini API                                                                                                             |

Claude Code also takes `ANTHROPIC_MODEL` and `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`
for the model ids of your provider. Codex sends the model you pick in Nuphos, so
name an Azure OpenAI deployment after the model (`gpt-5.5`). Antigravity offers
its own Gemini models, so a gateway must serve them under the same names. Every
agent on the computer uses the provider, which counts as its sign-in: Nuphos lists the agent
as signed in, shows no plan usage for it, and `nuphos agent` does not ask you to
sign Claude Code in. A Claude Code with its own Anthropic API key saved in Nuphos
uses that key alone and gets none of these variables.
On start `nuphos agent` prints which variables it passes, by name; no value is
written to a log or to the runtime's own config. The values reach the agents'
processes, so the commands an agent runs can read them, as they can read a
key in any CLI's own environment. On a shared computer, everyone allowed to
use it already runs commands as its user: anyone you share it with, anyone in a
team who continues an agent moved onto it, and their Bots and Tasks. They can all
read these variables (see [Working on a shared computer](../../docs/shared-computers.md)),
so give the computer a dedicated key, scoped to what its agents need. The desktop app never reads these from your
shell; it has **Custom provider** under each local runtime instead.

**Custom provider** also sets one for a single Claude Code, Codex or OpenCode agent on this computer,
from the desktop app on another. That agent then uses it instead of the variables above. `nuphos agent`
keeps the keys in `provider-keys.json` in its data directory, which only its user can read.

`exec` writes the reply to stdout and tool activity to stderr, ending with
the agent id. New agents use the mode last picked in `/full-access`
(Full Access by default). In Full Access nothing asks for approval. In Auto Mode,
a command that needs approval is denied unless `--approve` is given; the exit status is 0, 1 on error, or 2 when an approval was denied.

The CLI keeps its own sign-in in `~/.config/nuphos/cli.yaml`
(`NUPHOS_CLI_CONFIG` overrides it), next to the desktop app's `desktop.yaml`.
`nuphos login` starts from the desktop app's sign-in when it has one, and opens
the browser otherwise; `nuphos logout` signs out of the CLI only. The API
endpoint saved on the desktop's sign-in screen (`cli.api-url`) applies here
too. On macOS the token itself is a login-keychain item that only the CLI
reads (service `ai.nuphos.cli.session`; the desktop app keeps its own), so
macOS asks for access just once, when `nuphos login` copies the desktop's
sign-in. On Windows the token is a Credential Manager item and on Linux a
Secret Service item (gnome-keyring, KWallet), under the same service name;
neither asks. A token an older version left in `cli.yaml` moves there on the
next run. A Linux without a Secret Service (a headless server), or a store
that refuses the write (locked, in an SSH session), keeps the token in the
file, readable only by you. `nuphos auth status` shows who is signed in
and where the token is. `NUPHOS_API_URL` and `NUPHOS_TEAM` override the endpoint and the team, and
`NUPHOS_DEBUG_FRAMES=<file>` appends every stream event to a file.

In the composer:

| Key                    | Action                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `enter`                | send                                                                                            |
| `alt+enter` / `ctrl+j` | new line                                                                                        |
| `esc`                  | stop the reply, or back to the latest                                                           |
| `↑` / `↓`, mouse wheel | scroll the conversation                                                                         |
| `pgup` / `pgdn`        | scroll a page                                                                                   |
| `ctrl+\`               | agents: switch to another agent                                                                 |
| `y` / `n`              | answer a command waiting for approval                                                           |
| `/model`               | model and reasoning effort                                                                      |
| `/full-access`         | switch Full Access: allow the agent's actions without asking; new agents start in the last pick |
| `/agents`              | the runtimes this team runs on: choose one, `l` to sign one in                                  |
| `/team`                | switch team                                                                                     |
| `/new`, `/resume`      | start or continue an agent                                                                      |
| `/archive`             | archive this agent, start a new one                                                             |
| `/logout`, `/quit`     | sign out, exit                                                                                  |

The wheel scrolls through the terminal's alternate scroll mode, so the mouse is
left alone and selecting text to copy works as usual. Scrolled up, the view
stays put while a reply streams in below it.

Before the first message, `/model` picks from the runtime's own models; the first
message carries the pick, as the desktop's new-agent picker does.

## Releasing

Bump `version` in `Cargo.toml`, merge, push a matching tag on main, then
dispatch the release from main (see `docs/releases.md`):

```sh
git tag cli-v0.2.0 && git push origin cli-v0.2.0
gh workflow run release-cli.yml --ref main -f tag=cli-v0.2.0
```

`.github/workflows/release-cli.yml` builds the four binaries, and the
`nuphos agent` runtime for each platform, and publishes them as the
`CLI v0.2.0` GitHub Release, which the installer and `nuphos update` pick up.

To try `nuphos agent` from a checkout, stage the runtime and point at it:

```sh
cd apps/desktop && node local-runtime/prepare.mjs --targets linux-x64 --require
bun build electron/main/local-runtime/cli-host.ts --target=node --format=esm \
  --outfile build/local-runtime/linux-x64/host.mjs
NUPHOS_LOCAL_RUNTIME_DIR=$PWD/build/local-runtime/linux-x64 nuphos agent
```

`nuphos.ai/install` is pinned to the tag of the `install.sh` it serves (the
`/install` redirect in the landing page's `next.config.ts`). Move it to the new
tag when a release changes `install.sh`.

## Development

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

### macOS release signing

The CLI release build uses the protected `desktop-release` environment and the
same Developer ID Application certificate and notarization credentials as Desktop.
The pinned `apple-actions/import-codesign-certs` action manages the temporary signing
keychain; the CLI script only signs, verifies, and submits the binary for notarization.
Both macOS architectures are signed with identifier `ai.nuphos.cli`, Team ID
`6T873K59LQ`, hardened runtime, and a secure timestamp before packaging and hashing.
Signing or notarization failure blocks publication. Linux binaries remain unsigned.
Only macOS builds use this environment; Linux builds do not.

The stable designated requirement lets Keychain recognize signed CLI updates.
An upgrade from an older unsigned CLI can still require a one-time authorization.
To verify a release on macOS, extract its archive and run:

```sh
codesign --verify --strict --verbose=2 ./nuphos
codesign --display --verbose=4 --requirements - ./nuphos
```

Check `Identifier=ai.nuphos.cli`, `TeamIdentifier=6T873K59LQ`, and a Developer ID
Application authority. For the end-to-end upgrade check, sign in with one signed
release, read the session, install a second signed release at the same path with
`nuphos update`, and read the session again. The second read must not prompt for
Keychain authorization. This requires two signed releases and a macOS login session;
a Linux CI run cannot establish that behavior. Raw binaries cannot carry a stapled
notarization ticket; macOS retrieves the ticket online.

### Automatic memory protection

Every computer running local runtimes monitors host memory every five seconds by default
(toggleable in **Computer settings** under **Protect against low memory**). In a container with
its own cgroup v2 memory limit, the percentages below are of that limit. In the Nuphos runtime
image, a container that joins with a token and has no such limit starts with it off, because it
would measure the whole machine's memory. The image has no Docker client, so the Docker switch
does nothing there:

- **Above 80% host memory**: suspends idle, resumable runtime workers (idle at least 60 seconds)
  across all providers until memory drops or no measurable memory is freed. Active turns,
  permission waits, relays, and running tools remain untouched; suspended conversations resume
  on the next message. The regular one-hour idle timeout still applies.
- **Above 90% host memory**: if memory stays above 90%, stops non-core child and orphaned
  processes spawned by runtimes largest RSS first (verifying PID identity before `SIGTERM` and
  `SIGKILL`, and keeping `openab`, agent cores, adapters, and MCP servers online). If the
  separate **Also stop all Docker containers above 90%** switch is enabled (off by default)
  and memory stays above 90%, runs
  `docker stop --time 5` on every running Docker container on the computer.
- **Above 95% host memory**: if memory still stays above 95%, sends `SIGTERM` (then `SIGKILL`
  after a 5-second grace) to all `openab` runtimes so they save session state and restart clean
  with exponential backoff.
