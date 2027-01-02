# Nuphos local stack (docker compose)

One `docker compose up` brings up a complete, minimal Nuphos:

| Service   | Image                                   | Purpose                                                   |
| --------- | --------------------------------------- | --------------------------------------------------------- |
| `mongo`   | `mongo:8.0.32`                          | Single-node replica set (`rs0`), required by transactions |
| `rustfs`  | `rustfs/rustfs:1.0.0`                   | S3-compatible storage; initializes buckets on boot        |
| `backend` | built from `apps/backend/Dockerfile`    | Nuphos backend, one replica                               |
| `runtime` | `ghcr.io/nuphos/runtime:${RUNTIME_TAG}` | Claude Code agent runtime, joined to a team as a computer |

All data lives in local volumes and **never touches production Mongo, Redis or S3**. There is no Redis: the backend runs in single-replica in-memory mode.

Mongo sits only on the internal `data` network, reachable by services on that network. The `runtime`, which executes agent code, is not on that network.

The runtime joins your team as a computer with a one-time token, like any server (see [Connect the runtime](#connect-the-runtime)). You sign it in to Claude once, from Settings → Computers; the login lives on its `runtime-home` volume. It publishes no port.

This page covers the full stack with no dev server. `bun run dev` at the repository root reuses the same service definitions through `docker-compose.dev.yml`: it starts only `mongo`, `rustfs` and `runtime` (compose project `nuphos-dev`, with volumes separate from this stack), publishes Mongo on `127.0.0.1`, runs the backend on the host with hot reload, and starts the runtime unjoined: create a token in Settings → Computers and run `bun run dev:join <token>` to join it to the team. Stop one stack before starting the other, since both bind RustFS to port 9000 (`bun run dev:stop` stops the dev one). See the root README.

## Prerequisites

- Docker Desktop (or Docker Engine with Compose v2.24+)
- `openssl`
- `127.0.0.1:3000` (backend) and `127.0.0.1:9000` (RustFS) free on the host; otherwise change `BACKEND_PORT` / `RUSTFS_PORT` in `.env` (changing `RUSTFS_PORT` breaks Desktop file transfers unless `RUSTFS_PUBLIC_URL` names the new port)

## Start

```sh
cd deploy/compose
./init-env.sh                 # writes .env with freshly generated secrets
docker compose up -d --build --wait --wait-timeout 600
docker compose ps             # wait until rustfs and backend are healthy
```

Without `init-env.sh`, copy `.env.example` to `.env` and fill each value with the `openssl` command noted on its line.

The runtime stays unjoined until you give it a token (see [Connect the runtime](#connect-the-runtime)).

To change the runtime version, edit `RUNTIME_TAG` in `.env` (for example `0.1.139-claude-code`), then run `docker compose up -d runtime`.

## First sign-in

There is no mail service locally. The backend runs with `NUPHOS_DEV_EMAIL_OTP_LOG=true`, so sign-in codes are written to its log instead of being emailed (the setting has no effect when `NODE_ENV=production`).

1. On the Nuphos Desktop sign-in screen, enter any email (for example `me@example.com`) and request a code.
2. Read the code from the log:

   ```sh
   docker compose logs backend | grep auth.email_otp.dev_code
   ```

3. Enter the 6-digit `sign_in_code`. The first sign-in creates the user; then create a team when prompted.

Or create the user and team from the backend container, which works the same on
a production stack with no mail service:

```sh
docker compose exec backend nuphos-admin bootstrap --email me@example.com --team Local
```

It prints the team id, a sign-in code valid for 10 minutes, and an
`ATLAS_ADMIN_TEAM_ID=<id>` line. Running it again reuses the same user and team.
Add the line to `.env` and run `docker compose up -d backend` to turn on `/admin`
for that team. `nuphos-admin sign-in-code --email <email>` prints a code for
anyone else: on a backend without Resend (`RESEND_API_KEY` and
`NUPHOS_EMAIL_FROM` unset) email sign-in is otherwise off, and **Continue with
email** goes through only while such a code is waiting.

## Join a server as a computer

A server nobody signs in on joins with a one-time token, without a browser or
`nuphos login --device`:

```sh
docker compose exec backend nuphos-admin join-token --team <team-id> --label build-vm
```

It joins as the team owner's computer. The compose runtime does this for you (see [Connect the runtime](#connect-the-runtime)). On another server, run the command it prints
(`NUPHOS_API_URL=<backend-url> nuphos agent --join -`) and paste the token; see
[the CLI README](../../apps/cli/README.md#on-a-server) for running it under systemd.

## Converting Dashboards

Run these from `deploy/compose`.

Boards replaced Dashboards. No page shows a Dashboard anymore, so one that was
never converted keeps its data but nobody can open it: its old link says the
Board was deleted or is no longer shared, its panels are gone from Home, and its
scheduled refreshes and alerts stop.

Convert them after upgrading, or before on 0.214. If you run a release older than
0.214, upgrade to 0.214 first. Run the script without `--apply` to see what it
would do, back up MongoDB, then run it with `--apply`:

```bash
docker compose exec backend bun run scripts/convert-dashboards-to-boards.ts
docker compose exec backend bun run scripts/convert-dashboards-to-boards.ts --apply
```

Empty Dashboards and ones with more than 25 panels are left as they are.

## Upgrading a console-paired runtime

The runtime no longer serves a console on `RUNTIME_PORT` or takes a pairing code, and `RUNTIME_PORT` is gone from `.env`. After upgrading, the old connection stops working: remove the runtime in Settings → Computers and join it as described in [Connect the runtime](#connect-the-runtime). Its volume and Claude login are kept.

## Point Nuphos Desktop at the stack

Desktop accepts plain http on localhost, so no TLS or self-signed CA is needed.

Desktop expects backend v0.145.5 or later, the first release that pushes conversation changes. With an older backend, Desktop keeps asking it for changes (at most every 30 seconds) and a Bot chat falls back to polling.

The simplest way is on the sign-in screen: click **Self-hosted? Set API endpoint**, enter `http://localhost:3000` and save; the app switches to the stack immediately and remembers it until you choose **Use Nuphos Cloud**. Alternatively, set the variable at launch:

Installed app (macOS):

```sh
NUPHOS_API_URL=http://localhost:3000 /Applications/Nuphos.app/Contents/MacOS/Nuphos
```

For development from source, run `bun run dev` from the repository root.
The development launcher starts its own complete local stack;
it does not attach Desktop to this separately started compose stack.

The desktop app's sign-in is stored in `~/.config/nuphos/desktop.yaml` (on macOS the token itself is in the login keychain), which the local stack shares with production. After signing in locally, you need to sign in again when switching back to production.

## Connect the runtime

The `runtime` service starts `nuphos agent --join`, so it appears under Settings → Computers like any server. It needs no port, password or console.

1. Print a join token for your team (the team id is in the `nuphos-admin bootstrap` output above):

   ```sh
   docker compose exec backend nuphos-admin join-token --team <team-id> --label compose-runtime
   ```

2. Put the `nbj_…` token in `.env` as `NUPHOS_JOIN_TOKEN=` and start the runtime:

   ```sh
   docker compose up -d runtime
   ```

   Leave the token in `.env`. The runtime saves its own credential on the `runtime-home` volume the first time and uses that on later starts; the token itself is single use. With no token set, the runtime discards that credential and starts unjoined (serving its setup console on port 8080, which is not published). `NUPHOS_API_URL` defaults to `http://backend:3000`, the address the runtime reaches inside the compose network (the URL `join-token` prints is for hosts outside it).

3. Add Claude Code and sign in. In Settings → Computers, choose **+** on the new computer's card, then **Claude Code**, and follow the sign-in.

   The login is stored on the `runtime-home` volume, so it survives restarts. Running `claude auth login` inside the container does not sign the runtime in: that login goes to a folder the runtime does not read.

Cloud and database CLIs are not baked into the image: the runtime installs each one the first time the agent needs it, into the `runtime-home` volume, so later uses and restarts skip the download.

To rejoin (for example after removing the runtime from Settings → Computers), clear `NUPHOS_JOIN_TOKEN` and run `docker compose up -d runtime` to discard the saved credential, then repeat step 2 with a new token.

## Verify

With Python 3 installed, run `python3 smoke.py` after the stack is healthy.
It creates a test user/team, checks Mongo readiness and confirms Redis and cron are disabled, signs in using
an email OTP, joins the runtime to the team as a computer, checks it is online,
and uploads/finalizes/downloads a file through RustFS. It does not require
model credentials or call a paid model. The Compose GitHub Actions workflow
runs this against fresh volumes, then the test restarts the services and verifies
the same sign-in, team, joined computer and stored file still work.
The test leaves its user/team and tiny file in this local database; use the
Reset procedure only when you want to erase all local data.

**Chat**: start a new conversation on the runtime you connected and send a message; a reply should arrive.

**Board runner**: ask the agent to build a Board with a runner, then run it; the runner runs inside the `runtime` container.

Checking with curl:

```sh
curl -s localhost:3000/health/ready
curl -s -X POST localhost:3000/auth/email/request-code \
  -H 'content-type: application/json' -d '{"email":"me@example.com"}'
CODE=$(docker compose logs backend | grep auth.email_otp.dev_code | tail -1 | sed -E 's/.*"sign_in_code":"([0-9]{6})".*/\1/')
TOKEN=$(curl -s -X POST localhost:3000/auth/email/verify-code \
  -H 'content-type: application/json' -d "{\"email\":\"me@example.com\",\"code\":\"$CODE\"}" | jq -r .token)
TEAM=$(curl -s -X POST localhost:3000/teams -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"name":"Local"}' | jq -r .team.id)
curl -s localhost:3000/teams/$TEAM/agent-runtimes -H "authorization: Bearer $TOKEN" | jq
```

After you join the runtime and add Claude Code, the last request lists it with `kind: "local"`.

## File transfers (optional)

File uploads and downloads use presigned URLs that Desktop and the runtime fetch directly. By default their host is `rustfs`, the Compose service name. When Desktop runs on the same machine as the stack, add a hosts entry:

```sh
echo '127.0.0.1 rustfs' | sudo tee -a /etc/hosts
```

When Desktop runs on another machine, set `RUSTFS_PUBLIC_URL` in `.env` to an origin it can reach, for example `http://nuphos-host.lan:9000`, and run `docker compose up -d backend`. Presigned URLs then use that origin. RustFS must be reachable there by Desktop and by the runtime container, so publish it beyond `127.0.0.1` (edit the `rustfs` port mapping or put a proxy in front of it). Presigned URLs carry their own short-lived signature, but the port is then open, so serve it over TLS or limit it to the networks Desktop and the runtime use.

To check, replace the example origin with yours and run both commands. Each should print `200`:

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://nuphos-host.lan:9000/health   # on the Desktop machine
docker compose exec runtime curl -s -o /dev/null -w '%{http_code}\n' http://nuphos-host.lan:9000/health   # on the stack's host
```

RustFS deletes files sent in chats, stored under `transfers/` in the `nuphos-file-transfers` bucket, once they are older than a day. After you upgrade a stack without this rule, files of that age that are already there are deleted too. Every start of the `rustfs` service replaces all lifecycle rules of that bucket, so rules you added to it yourself are lost.

## Live voice calls (optional)

Desktop, the iOS app and the Android app can hold a live voice call with a
conversation's agent. The call's audio goes from the app straight to the
[Gemini Live API](https://ai.google.dev/gemini-api/docs/live), on a short-lived
token your backend issues with your Gemini API key. The key itself never leaves
the backend. Calls are off until a key is set:

```sh
echo 'GEMINI_API_KEY=<key>' >> .env
echo 'VOICE_CALL_MONTHLY_MINUTES=600' >> .env   # optional: minutes per team per month; unset is unlimited
docker compose up -d backend
```

Google bills the key's project for every call. The backend also limits one call
to 30 minutes (`VOICE_CALL_MAX_MINUTES`) and uses the model `gemini-3.8-live`
(`GEMINI_LIVE_MODEL`). To change either, add it to the `backend` service's
`environment` in `docker-compose.yml`.

## Voice input (optional)

The iOS and Android apps can turn a recording into text. The backend sends the
recording to OpenAI's transcription API with your OpenAI API key, and OpenAI
bills the key's account. Voice input is off until a key is set:

```sh
echo 'OPENAI_API_KEY=<key>' >> .env
docker compose up -d backend
```

Every team may use it. To decide which teams may, run a service of your own and set
`NUPHOS_ENTITLEMENTS_URL` to it; see
[Limit who may use voice input](https://docs.nuphos.ai/developers/self-host#limit-who-may-use-voice-input).

## Remote desktops over WebRTC (optional)

A computer's desktop reaches its viewers over the backend's WebSocket stream. With
STUN or TURN servers set, a viewer and a computer that both support it connect
peer to peer instead: STUN finds a direct path, and a TURN relay carries the
stream when a firewall blocks one. Media stays encrypted end to end (DTLS-SRTP),
also through the relay. If WebRTC cannot connect, the viewer stays on the
WebSocket stream on its own.

To run the bundled relay ([coturn](https://github.com/coturn/coturn)) on this
host, copy the example, set its public address and host name (`REPLACE_PUBLIC_IP`,
`REPLACE_TURN_HOSTNAME`), and give it and the backend one shared secret:

```sh
cp turnserver.conf.example turnserver.conf
secret=$(openssl rand -hex 32)
sed -i "s/REPLACE_WEBRTC_TURN_SECRET/$secret/" turnserver.conf
cat >> .env <<EOF
WEBRTC_STUN_URLS=stun:turn.example.com:3478
WEBRTC_TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp
WEBRTC_TURN_SECRET=$secret
EOF
docker compose --profile turn up -d turn
docker compose up -d backend
```

Open 3478 (UDP and TCP) and the relay ports 49160-49209 (UDP) to the internet.
The backend mints each stream a TURN credential that expires after 10 minutes
(`WEBRTC_TURN_TTL_SECONDS`), so the secret itself never leaves the backend. The
example relays only to public addresses, never to this host or its private
networks. Without any of these variables desktops use the WebSocket stream only.

The example also caps each allocation at 20 Mbit/s and the whole relay at
1 Gbit/s (`max-bps`, `bps-capacity`), so nobody can use it as a free bulk relay.
Set `bps-capacity` to this host's uplink, and scale `total-quota` and the relay
ports with it.

Networks that allow only HTTPS can still reach the relay over TLS on 443. Put a
certificate and key for the relay's host name in `turn-tls/fullchain.pem` and
`turn-tls/privkey.pem`, readable by the container (it runs as `nobody`), and
uncomment the three TLS lines in `turnserver.conf`. Mount the directory with a
`docker-compose.override.yml` (or add the volume to the one you have), add the
`turns:` URL, and open 443 (TCP):

```sh
cat > docker-compose.override.yml <<'EOF'
services:
  turn:
    volumes:
      - ./turn-tls:/etc/coturn/tls:ro
EOF
sed -i 's|^WEBRTC_TURN_URLS=.*|&,turns:turn.example.com:443?transport=tcp|' .env
docker compose --profile turn up -d turn
docker compose up -d backend
```

## Health telemetry (optional, off by default)

An instance can send Nuphos a small health report every 5 minutes, so we learn
when a self-hosted install breaks. Nothing is collected or sent unless
`NUPHOS_TELEMETRY_KEY` is set; leave it unset and the instance never contacts
`telemetry.nuphos.ai`.

**What is sent** (numbers only; the full allowlist is `REPORT_FIELDS` in
[`apps/backend/src/lib/telemetry/report.ts`](../../apps/backend/src/lib/telemetry/report.ts)):

- a random instance id generated on first use (flagged when Mongo is unreachable and a stand-in is sent), a random id per backend process, and the backend version
- whether Mongo answers (and its ping time), whether S3, email and KMS are configured, and how many computers are connected
- Mongo data and storage size, and the used and total size of its disk
- API request count, 4xx and 5xx counts, and p50/p95/p99 latency
- the number of distinct signed-in users who made a request in the window
- how many times each [allowlisted](../../apps/backend/src/lib/telemetry/events.json) log event fired

**Never sent:** user or team ids, emails, conversation or memory content,
prompts or error messages. The payload contains no hostnames or IP addresses,
but like any HTTPS request, the receiver sees the source IP of the connection.

**Enable:** add the key Nuphos issued for your instance to `.env` and restart
the backend:

```sh
echo 'NUPHOS_TELEMETRY_KEY=<key>' >> .env
docker compose up -d backend
```

With the Helm chart, add it to `backend.extraEnv`.

**See the last report and switch it off or on** without a restart:

```sh
docker compose exec backend nuphos-admin telemetry       # status and the exact last payload
docker compose exec backend nuphos-admin telemetry off   # stop sending
docker compose exec backend nuphos-admin telemetry on    # resume
```

Admins can do the same over HTTP with `GET /admin/telemetry` and
`PUT /admin/telemetry` (`{"enabled": false}`); switching it on without
`NUPHOS_TELEMETRY_KEY` set is refused. To stop for good, remove
`NUPHOS_TELEMETRY_KEY`; Nuphos can also revoke a key. A report that cannot be
delivered is retried twice, then dropped with one `backend.telemetry.send_failed`
log line; it never blocks a request.

The Desktop and iOS apps send usage analytics only while they are connected to
Nuphos Cloud. Connected to your instance they send none. Desktop crash reports
are off until a user turns them on, go to your own backend, and are deleted
from storage 7 days after they arrive. Reports stored before you upgraded to a
backend with this cleanup are not deleted automatically; remove the objects
under the `crash-reports/` prefix of the file-transfer bucket yourself.

## Reset

```sh
docker compose down -v        # remove the containers and every volume (Mongo, RustFS, runtime data)
rm .env                       # start over with new secrets too
```

## Known limitations

- No Redis: cron scheduling, background thread queues and audit journal sealing are disabled. Both Compose and `bun run dev` use single-replica in-memory mode.
- No Bedrock keys: the backend's own model calls (conversation titles, starter suggestions) are unavailable. Chat on the runtime is unaffected.
- `/admin` is off until `ATLAS_ADMIN_TEAM_ID` is set in `.env` (see First sign-in).
- Per-IP rate limits (sign-in, email codes, feedback, crash reports) key on the connection's peer, not on `CF-Connecting-IP` or `X-Forwarded-For` — `CLIENT_IP_SOURCE` is `socket`, so a caller cannot forge an address and a fresh bucket for itself. Put a proxy in front and you must say so, or every request looks like it came from that proxy and all users share one bucket: set `CLIENT_IP_SOURCE=forwarded:<N>` in `.env` for N proxies of your own (one per proxy), or `cloudflare` behind Cloudflare. An unrecognised value stops the backend at startup. See [docs/client-ip.md](../../docs/client-ip.md).
- This is a development stack: `NODE_ENV=development`, secrets in a local `.env`, and every port bound to `127.0.0.1` only. Do not expose it publicly.
- The backend reads its secrets only from environment variables. On a server, fill `.env` from your secrets manager before `docker compose up` (for example a boot script that calls a VPC-private endpoint and writes the file with mode 600); the backend never calls a secrets manager itself.
