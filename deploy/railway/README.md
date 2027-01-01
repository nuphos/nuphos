# Railway deployment templates

Railway [Infrastructure as Code](https://docs.railway.com/infrastructure-as-code)
replaces the deprecated `railway.json` format. This directory contains two project
specifications, with no Redis:

- `.railway/railway.ts`: backend, authenticated single-node MongoDB replica set,
  and RustFS, with persistent data volumes.
- `.railway/runtime.ts`: one Claude Code runtime in a **different project**.
  It joins your team as a computer with `nuphos agent --join` and exposes no
  port or domain. Its single home volume also stores `/workspace`; initialization
  drops root privileges before starting the agent.

These are source templates.

## Deploy the data project

Prerequisites: Node 22.18+, the current Railway CLI with `railway config` support,
a Railway account with volume capacity, two custom domains whose DNS you control,
and optionally a Resend API key with a verified sender. Without one, email
sign-in is off: create the first user and team with
`railway ssh --service backend -- nuphos-admin bootstrap --email <email> --team <name>`,
which also prints their sign-in code (see the
[Helm README](../helm/README.md#first-user-and-team) for the other commands). To make
that team the admin team, put the `ATLAS_ADMIN_TEAM_ID` it prints in `.env` and plan and
apply again, so the template declares it. The default data volumes are
10 GiB each in `us-west2`; services are explicitly placed in the same region.
Keep service and volume regions aligned when customizing; changing an existing
volume region can require a destructive replacement. Review capacity and pricing before applying.

```sh
cd deploy/railway
npm ci
cp .env.example .env
chmod 600 .env
```

Edit `.env` with your domains (hostnames only), email settings, and three independent
random secrets. `openssl rand -hex 32` generates a suitable secret. Keep this file
private and stable across subsequent plans and redeploys; replacing Mongo's root
password in the environment does not rotate the password in an existing database.
The backend JWT secret must also remain stable.

Voice is optional and off by default. `GEMINI_API_KEY` turns on live voice calls
in Desktop, the iOS app and the Android app (Google bills the key's project),
with `VOICE_CALL_MONTHLY_MINUTES` capping each team's minutes a month (unset is
unlimited). `OPENAI_API_KEY` turns on voice input in the mobile apps (OpenAI
bills the key's account). Uncomment the ones you want in `.env` before planning.

Remote desktops over WebRTC are optional too. A computer's desktop reaches its
viewers over the backend's WebSocket stream; with STUN or TURN servers set, a
viewer and a computer that both support it connect peer to peer instead, through
a TURN relay when a firewall blocks a direct path. This template does not run a
relay: run one on any host your viewers and computers can reach (the
[Docker Compose README](../compose/README.md#remote-desktops-over-webrtc-optional)
sets up coturn), then uncomment `WEBRTC_STUN_URLS`, `WEBRTC_TURN_URLS` and
`WEBRTC_TURN_SECRET` (the relay's `static-auth-secret`) in `.env`. Each stream's
TURN credential expires after 10 minutes (`WEBRTC_TURN_TTL_SECONDS`). Without any
of these variables desktops use the WebSocket stream only.

In this shell, load the data inputs, authenticate, and link an **empty data project**:

```sh
set -a
. ./.env
set +a
railway login
railway link
railway config plan --file .railway/railway.ts
railway config apply --file .railway/railway.ts
```

Review the plan before approving it. Configure the DNS records Railway provides
for both custom domains. MongoDB has no public TCP proxy. The backend uses the
private Mongo hostname, while presigned S3 URLs use the public HTTPS storage
domain so Desktop and external agents can reach them. Mongo announces `localhost`
as its single-node replica identity, with `directConnection=true` on the private
client connection, so replacing a container does not invalidate replica membership.
RustFS uses `RAILWAY_RUN_UID=0` to write Railway's root-owned volume; the isolated
agent still drops to UID 1000.

Wait for `https://<API_DOMAIN>/health/ready` to return 200. Services restart automatically if backend startup races Mongo initialization. Confirm
`/health/redis` reports disabled. In Nuphos Desktop select **Self-hosted? Set API
endpoint**, enter the backend HTTPS origin, sign in by email, and create a team.

## File storage

The storage service deletes files sent in chats, stored under `transfers/` in the
`nuphos-file-transfers` bucket, once they are older than a day. After you redeploy
a project without this rule, files of that age that are already there are deleted
too. Every start of the service replaces all lifecycle rules of that bucket, so
rules you added to it yourself are lost.

## Client IP

Per-IP rate limits key on `CLIENT_IP_SOURCE`, which the template sets to
`forwarded:1`: requests arrive at the container from Railway's edge proxy, and
one appended hop is the assumption. **That assumption still needs confirming
against this deployment** — Railway's edge behaviour is not documented to that
level of certainty here. To check it, make two requests from different clients
to a rate-limited endpoint and confirm they do not share a bucket, then make one
with a made-up left-hand entry in `X-Forwarded-For` and confirm it lands in the
same bucket as that client's real request. If one hop is wrong, set
`CLIENT_IP_SOURCE` in `.env` before planning (`forwarded:2`, `cloudflare`, or
`socket`) — [docs/client-ip.md](../../docs/client-ip.md) explains the counting.

## Deploy the runtime project

Use a **separate shell and Railway project**, with no shared database, storage,
email or backend administrative credentials. Project separation also keeps the
agent out of the data project's private network.

```sh
cd deploy/railway
cp runtime.env.example runtime.env
chmod 600 runtime.env
# Edit runtime.env: supply the backend's HTTPS origin and a join token (see below).
set -a
. ./runtime.env
set +a
railway link
railway config plan --file .railway/runtime.ts
railway config apply --file .railway/runtime.ts
```

Verify that the CLI names the **runtime project**, not the data project, before
applying. The Dockerfile source defaults to `nuphos/nuphos` on `main`. To test an
unmerged branch or deploy a fork, set `NUPHOS_GITHUB_REPO` and
`NUPHOS_GITHUB_BRANCH` in this shell before planning. The source must contain
`deploy/railway/runtime/Dockerfile`. The spec explicitly selects the Dockerfile
builder. Verify the deployed commit before joining the runtime.

Create the join token in the **data project** before applying, and put it in `runtime.env`
as `NUPHOS_JOIN_TOKEN`, with the backend's HTTPS origin as `NUPHOS_API_URL`:

```sh
railway ssh --service backend -- nuphos-admin join-token --team <team-id> --label railway-runtime
```

The runtime appears under Settings → Computers once it starts; sign in to your own
Claude account from there. Keep `NUPHOS_JOIN_TOKEN` set: the token is single use and the
runtime keeps its own credential on the home volume, but without a token it discards that
credential and starts unjoined. Keep the home volume when redeploying: it contains the
credential, the Claude login and workspaces.

### Upgrading a console-paired runtime

The runtime no longer has a domain, password or console, so `RUNTIME_DOMAIN` and `RUNTIME_PASSWORD` are replaced by `NUPHOS_API_URL` and `NUPHOS_JOIN_TOKEN`. After redeploying, the old connection stops working: remove the runtime in Settings → Computers and join it as above. Its home volume and Claude login are kept.

## Validation and scope

```sh
npm ci
npm run check
npm test
# Docker required: tests the Mongo bootstrap across a restart, and verifies the
# runtime wrapper starts as uid 1000 and preserves home/workspace.
# Joining a team needs a backend and is not covered.
python3 smoke.py
```

CI evaluates both specs with the official SDK, checks service/credential
separation and shell syntax, tests Mongo authentication and transactions
across a restart, and tests the runtime wrapper across container replacement.
Railway routing, DNS, email delivery and model inference require a real deployment
and are not exercised by these offline checks.

A live Railway deployment on 2026-10-08 verified backend readiness, Redis disabled,
Mongo transactions, public HTTPS S3 upload/download, and runtime UID 1000. Mongo,
S3 objects and runtime home/workspace files survived service restarts. This used
two isolated projects, generated Railway domains and 1 GiB test volumes. Email
sign-in, model inference and custom-domain DNS were not tested.

Keep one backend replica. Redis-backed cron, background thread queues and journal
sealing are disabled. Backend model features need separate configuration. Volume snapshots/backups are the operator's responsibility.
