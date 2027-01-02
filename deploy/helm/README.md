# Helm chart

[`nuphos/`](nuphos) deploys Nuphos onto any Kubernetes cluster: authenticated single-node MongoDB, RustFS,
Valkey, the released backend, and an optional Claude Code runtime.

## Prerequisites

- Kubernetes 1.27+ with a default StorageClass and an Ingress controller.
- Two DNS names with TLS: backend and storage. Presigned file URLs
  name the storage host, so Desktop and the runtime must reach it directly.
- Optional: a Resend API key and a sender on a domain verified in Resend, to
  email sign-in codes. Without them email sign-in is off and an operator issues
  codes with `nuphos-admin` (see [First user and team](#first-user-and-team)).
- Backend image v0.119.0 or newer, which ships `nuphos-admin`.

## Install

```sh
cat > values.local.yaml <<'EOF'
backend:
  url: https://api.nuphos.example.com
storage:
  url: https://storage.nuphos.example.com
ingress:
  className: nginx
  annotations:
    nginx.ingress.kubernetes.io/proxy-read-timeout: '3600'
    nginx.ingress.kubernetes.io/proxy-send-timeout: '3600'
    nginx.ingress.kubernetes.io/proxy-body-size: 100m
  tls:
    - secretName: nuphos-tls
      hosts:
        - api.nuphos.example.com
        - storage.nuphos.example.com
EOF
helm install nuphos deploy/helm/nuphos -n nuphos --create-namespace -f values.local.yaml
```

The install notes print the next steps: sign in from Desktop with
**Self-hosted? Set API endpoint**, then join the runtime to your team (below).

## Join the runtime

The runtime pod starts `nuphos agent --join` and appears under Settings →
Computers like any server. It listens on no port, so it has no ingress, host name
or password; it reaches the backend at its in-cluster address. It stays unjoined until you
give it a join token, created after the first team exists:

```sh
kubectl -n nuphos exec deploy/nuphos-backend -- \
  nuphos-admin join-token --team <team-id> --label k8s-runtime
helm upgrade nuphos deploy/helm/nuphos -n nuphos --reset-then-reuse-values \
  --set secrets.runtimeJoinToken=<nbj_...>
```

Keep the value set. The token is single use and the runtime then keeps its own
credential on its home volume, but without a token it discards that credential
and starts unjoined. Sign in to Claude from Settings → Computers.

## First user and team

`nuphos-admin` in the backend image creates them, with no email involved:

```sh
kubectl -n nuphos exec deploy/nuphos-backend -- \
  nuphos-admin bootstrap --email you@example.com --team Ops
```

It prints the team id, an `ATLAS_ADMIN_TEAM_ID=<id>` line and a sign-in code
valid for 10 minutes. Running it again reuses the same user and team. In Desktop,
choose **Self-hosted? Set API endpoint**, enter the backend URL, then **Continue
with email** with that address and the printed code. To turn on `/admin` for the
team, add the line to `backend.extraEnv` and upgrade:

```yaml
backend:
  extraEnv:
    - name: ATLAS_ADMIN_TEAM_ID
      value: '<id>'
```

Other commands:

- `nuphos-admin sign-in-code --email <email>` prints a code for anyone else.
  Without Resend, this is how people sign in. Run it just before they press
  **Continue with email**; the backend accepts the request because a code is
  already waiting, and sends nothing. After five wrong tries a code is locked;
  issue a new one.
- `nuphos-admin join-token --team <id> [--label <name>]` prints a one-time token
  that joins a server as the team owner's computer, with
  `NUPHOS_API_URL=<backend-url> nuphos agent --join -` on that server. It is the
  same token `POST /agent/devices/join-tokens` issues, so no browser or
  `nuphos login --device` is needed.

To email codes instead, set `email.resendApiKey` and `email.from` (a sender on a
domain verified in Resend), or add `RESEND_API_KEY` to `secrets.existingSecret`.

To offer **Continue with Google**, create a Google OAuth client of type Web
application with the redirect URI `<backend.url>/auth/social/google/callback`,
then set `google.clientId` and `google.clientSecret` (or add
`GOOGLE_OAUTH_CLIENT_SECRET` to `secrets.existingSecret`). Desktop and the mobile
apps show the button only when the server offers it.

To offer single sign-on through an OpenID Connect provider such as Logto, create
a Traditional Web application in Logto with the redirect URI
`<backend.url>/auth/social/oidc/callback`, then set `oidc.issuer` (the app's
issuer endpoint, e.g. `https://<tenant>.logto.app/oidc`), `oidc.clientId`,
`oidc.clientSecret` (or add `OIDC_CLIENT_SECRET` to `secrets.existingSecret`)
and `oidc.name`, the label on the "Continue with" button. A verified email
signs in to the existing account with that email, so the user `nuphos-admin
bootstrap` created can switch to SSO. Desktop and iOS show the button; Android
does not offer OIDC yet.

## Voice (optional)

Both voice features are off until their key is set:

```yaml
voice:
  geminiApiKey: <key>   # live voice calls in Desktop, iOS and Android; Google bills the key's project
  monthlyMinutes: 600   # optional: call minutes per team per month; empty is unlimited
  openaiApiKey: <key>   # voice input in the mobile apps; OpenAI bills the key's account
```

With `secrets.existingSecret`, put `GEMINI_API_KEY` and `OPENAI_API_KEY` in that
Secret instead. A call lasts at most 30 minutes and uses `gemini-3.8-live`; add
`VOICE_CALL_MAX_MINUTES` or `GEMINI_LIVE_MODEL` to `backend.extraEnv` to change
either.

## Remote desktops over WebRTC (optional)

A computer's desktop reaches its viewers over the backend's WebSocket stream.
With STUN or TURN servers set, a viewer and a computer that both support it
connect peer to peer instead, through a TURN relay when a firewall blocks a
direct path. Media stays encrypted end to end (DTLS-SRTP), also through the
relay, and a viewer that cannot connect stays on the WebSocket stream.

The chart runs no relay, because one needs a public address and a range of UDP
ports. Run [coturn](https://github.com/coturn/coturn) on a host the viewers and
computers can reach, with
[`deploy/compose/turnserver.conf.example`](../compose/turnserver.conf.example)
as its configuration, and give the chart the same shared secret:

```yaml
webrtc:
  stunUrls: [stun:turn.example.com:3478]
  turnUrls:
    - turn:turn.example.com:3478?transport=udp
    - turn:turn.example.com:3478?transport=tcp
  turnSecret: <static-auth-secret from turnserver.conf>
```

With `secrets.existingSecret`, put `WEBRTC_TURN_SECRET` in that Secret instead.
The backend mints each stream a TURN credential that expires after
`webrtc.turnTtlSeconds` (600), so the secret never leaves the backend.

## Secrets

The chart generates the JWT secret, Mongo password and storage secret key
on first install, keeps them on upgrade, and leaves the Secret behind on uninstall. Renderers without cluster
access (`helm template`, Argo CD, Flux with `--dry-run`) regenerate them on every
render. For those, set `secrets.existingSecret` to a Secret you manage with the
keys `NUPHOS_JWT_SECRET`, `MONGO_PASSWORD`, `STORAGE_SECRET_KEY`, `REDIS_PASSWORD` (with the bundled Valkey) and, optionally, `RUNTIME_JOIN_TOKEN`, `RESEND_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GEMINI_API_KEY`, `OPENAI_API_KEY` and `WEBRTC_TURN_SECRET`. Keep the Mongo and Redis
passwords alphanumeric: they are placed in connection URIs as is. `extraObjects` renders any manifest with the release, such
as an `ExternalSecret` that fills that Secret from a secrets manager, including
one reachable only inside your VPC: the backend reads plain environment
variables and never calls a secrets manager itself.

## Client IP

Every per-IP rate limit (sign-in, device sign-in, email codes, password
attempts, feedback, crash reports) keys on the address `CLIENT_IP_SOURCE` says a
request came from. The chart sets it to `forwarded:1`, which is right for
ingress-nginx with its default settings:

```yaml
backend:
  clientIpSource: forwarded:1
```

| Setup                                                 | Value                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| ingress-nginx with its default settings               | `forwarded:1` (the chart default)                                         |
| another cloud load balancer in front of ingress-nginx | one per hop: commonly `forwarded:2`                                       |
| a Google Cloud HTTP(S) load balancer in front         | `forwarded:2`                                                             |
| Cloudflare in front                                   | `cloudflare`                                                              |
| reached directly, no proxy                            | `socket`                                                                  |
| Compose (published directly, no proxy)                | `socket` — its own default; `forwarded:<N>` once you add one              |
| Railway                                               | `forwarded:1` — the template's assumption, **unverified**; see its README |

`forwarded:<N>` counts from the right of `X-Forwarded-For`: each proxy appends
the address of the connection it accepted, so N is the number of proxies between
the client and the backend, and anything a caller prepended sits to the left of
the entry that is read. Too few hops and every user shares one bucket — 20
sign-ins an hour for the whole installation; too many and a caller picks its own
address. [docs/client-ip.md](../docs/client-ip.md) has how to count them for
your setup. Whatever the value, admit only the ingress controller to the backend
Service — a `NetworkPolicy` that selects it — since anything that can reach it
directly can write its own `X-Forwarded-For` and pick its bucket.

**Upgrading an existing release.** Before this chart version the backend
preferred `CF-Connecting-IP` and then the right-most `X-Forwarded-For`, both of
which a caller could forge. It now reads what it is told to. The chart's default
is correct for ingress-nginx with default settings; if a load balancer sits in
front of the ingress, or the ingress is configured with
`use-forwarded-headers: true`, set `backend.clientIpSource` in the same upgrade.
Leaving it wrong raises no error — the limits simply apply to everyone at once.

`backend.extraEnv` still works, and a `CLIENT_IP_SOURCE` entry there wins over
`backend.clientIpSource` (the chart then does not render its own). An
unrecognised value stops the backend at startup rather than falling back.

## Redis and replicas

The backend keeps cron triggers, background thread queues, journal sealing and
the state its replicas share in a Redis-compatible server. The chart runs a
single Valkey (`valkey.enabled`, the default, from the official `valkey/valkey`
image) with an append-only file on its own volume, and passes its address to
the backend as `ATLAS_REDIS_URL`. The backend reaches the bundled RustFS at its
in-cluster address and signs URLs for `storage.url`, and stores sealed journal
segments in the `nuphos-journal` bucket.

To use your own Valkey, Redis or Dragonfly instead, set `valkey.enabled: false`
and give the backend its URL, `redis://[user:password@]host:port/db` or
`rediss://` for TLS, through a Secret you manage, such as
`secrets.existingSecret`. Credentials go in the URL:

```yaml
valkey:
  enabled: false
redis:
  urlSecret:
    name: nuphos-redis
    key: ATLAS_REDIS_URL
```

The chart refuses `redis.urlSecret` while `valkey.enabled` is on.

With Redis the backend rolls out a new pod before it stops an old one, and
`backend.replicas` can be above 1. Without it (`valkey.enabled: false` and no
`redis.urlSecret`) cron and the queues are off, the backend runs one replica and
is recreated on upgrade; the chart refuses more replicas.

A stopping backend drains its agent runs for up to
`backend.terminationGracePeriodSeconds` (120 by default), which the chart also
passes to the backend as `TERMINATION_GRACE_SECONDS`.

An entry in `backend.extraEnv` replaces the chart's variable of the same name,
so any setting the chart renders can be overridden there.

## Existing MongoDB, storage and Secrets

Every stateful service the chart bundles can be replaced by one you already
run, so the chart can deploy only the backend:

```yaml
mongo:
  enabled: false
  database: nuphos
  external:
    uriSecret:
      name: nuphos-mongo     # a Secret you manage, with the full connection string
      key: MONGODB_URI
storage:
  enabled: false
  url: https://storage.nuphos.example.com   # what clients and presigned URLs use
  endpoint: http://minio.storage.svc:9000   # what the backend uses; defaults to url
  region: us-east-1
  buckets:
    fileTransfers: nuphos-file-transfers
    skills: nuphos-skills
    journal: nuphos-journal
valkey:
  enabled: false
redis:
  urlSecret:
    name: nuphos-backend     # ATLAS_REDIS_URL, e.g. rediss://:password@redis.example.com:6380/0
    key: ATLAS_REDIS_URL
runtime:
  enabled: false
secrets:
  existingSecret: nuphos-backend
```

Your own MongoDB must be a replica set, because the backend uses transactions. A
single-member replica set is enough.

With `storage.enabled: false` the chart renders no RustFS and no storage
Ingress; create the buckets yourself, the journal bucket with Object Lock enabled. On the
file transfers bucket, add a lifecycle rule that deletes objects under `transfers/`
after 1 day. Put the secret key in `STORAGE_SECRET_KEY` of the Secret, next to
`storage.accessKey`. The NetworkPolicies
cover only the services the chart runs; label the backend with
`backend.podLabels` if your own policies admit clients by label.

When you already keep the backend's settings in a Secret or ConfigMap, load it
with `backend.envFrom`. A variable the chart sets under `env` wins over the
same one from `envFrom`; to change one, set it in `backend.extraEnv`, which
replaces it by name. The chart sets no variable whose value is empty, so unset
optional values such as `google.clientId` never hide yours, and turning off
`mongo.enabled`, `storage.enabled` or `valkey.enabled` drops the variables of that
service.

```yaml
backend:
  envFrom:
    - secretRef:
        name: nuphos-backend-env
```

The backend also takes:

- `backend.image.digest`, which pins the image by digest instead of tag.
- `backend.serviceAccount`, to create or name a service account (for example
  one bound to cloud workload identity) and to mount its token
  (`automountToken`, off by default).
- `backend.podDisruptionBudget`, which keeps all but `maxUnavailable` replicas
  up during node drains.
- `backend.podAnnotations`, `backend.extraVolumes` and
  `backend.extraVolumeMounts`, for example to mount a database CA bundle.

The chart renders one Ingress per host, so each can carry its own annotations:
`ingress.annotations` apply to all of them, and `ingress.backend.annotations`
and `ingress.storage.annotations` add to or override them for one.

## Upgrading the chart

Upgrade with the values file you installed with, or with
`--reset-then-reuse-values` (Helm 3.14+). Plain `--reuse-values` keeps the
previous chart's defaults, so settings added in a newer chart are missing and the
upgrade fails to render.

The bundled RustFS deletes files sent in chats, stored under `transfers/` in the
file transfers bucket, once they are older than a day. After an upgrade from a
chart without this rule, files of that age that are already there are deleted
too. Every start of RustFS replaces all lifecycle rules of that bucket, so rules
you added to it yourself are lost.

## Converting Dashboards

Boards replaced Dashboards. No page shows a Dashboard anymore, so one that was
never converted keeps its data but nobody can open it: its old link says the
Board was deleted or is no longer shared, its panels are gone from Home, and its
scheduled refreshes and alerts stop.

Convert them after upgrading, or before on 0.214. If you run a release older than
0.214, upgrade to 0.214 first. Run the script without `--apply` to see what it
would do, back up MongoDB, then run it with `--apply`:

```bash
kubectl -n nuphos exec deploy/nuphos-backend -- bun run scripts/convert-dashboards-to-boards.ts
kubectl -n nuphos exec deploy/nuphos-backend -- bun run scripts/convert-dashboards-to-boards.ts --apply
```

Empty Dashboards and ones with more than 25 panels are left as they are.

## Upgrading to 0.6.0

Redis has one way in per setup: the bundled Valkey, or `redis.urlSecret`.

- `redis.url` is gone. Put the URL in a Secret, for example
  `secrets.existingSecret` under `ATLAS_REDIS_URL`, and point
  `redis.urlSecret` at it. While `redis.url` is set, the chart fails with
  `redis.url was removed in chart 0.6.0`.
- `secrets.redisPassword` now sets only the bundled Valkey's password and must
  be URL-safe, as must the password an earlier install kept in the generated
  Secret. The chart refuses to upgrade otherwise; set a new
  `secrets.redisPassword` and restart the `<release>-valkey` StatefulSet. With
  your own Redis, put the password in its URL (`redis://:password@host:6379/0`);
  `REDIS_PASSWORD` no longer fills it in.
- The chart passes the bundled Valkey's password in `ATLAS_REDIS_URL`, so a
  `REDIS_PASSWORD` in `secrets.existingSecret` must be URL-safe too.
- The chart no longer sets `ATLAS_REDIS_ENABLED`: the backend turns Redis on
  when `ATLAS_REDIS_URL` or `ATLAS_REDIS_SENTINELS` is set.
- `backend.omitEnv` is gone. Set a variable in `backend.extraEnv` to replace the
  chart's. While `backend.omitEnv` is set, the chart fails with
  `backend.omitEnv was removed in chart 0.6.0`.

## Upgrading to 0.5.0

The storage host moves from the release's Ingress to its own, named
`<release>-storage`; hosts, paths and TLS are unchanged. The chart no longer sets
`GOOGLE_OAUTH_CLIENT_ID`, `OIDC_ISSUER` or `OIDC_CLIENT_ID` when they are empty,
which the backend already treated as unset.

## Upgrading to 0.4.0

The release gains a Valkey StatefulSet with a 2Gi volume, and the upgrade adds
`REDIS_PASSWORD` to the generated Secret. With `secrets.existingSecret`, add
`REDIS_PASSWORD` to that Secret before you upgrade, or set `valkey.enabled:
false` to keep running without Redis. The backend then switches from `Recreate`
to rolling updates. Cron triggers start firing on upgrade.

The backend reads the Valkey address from `ATLAS_REDIS_URL`, which needs backend
0.190.1 or later. That is the chart's default image. If you pin
`backend.image.tag` or `backend.image.digest`, move it to 0.190.1 or later first.

## Upgrading a console-paired runtime

The runtime no longer serves a console or takes a pairing code, and
`runtime.url`, its ingress host and `RUNTIME_AUTH_KEY` are gone (remove `runtime.url`
from your values and the runtime host from `ingress.tls`). After upgrading, the old
connection stops working: remove the runtime from Settings → Computers and join it
as described in [Join the runtime](#join-the-runtime). Its home volume and Claude
login are kept.

## Upgrading to 0.3.0

`email.resendApiKey` and `email.from` are optional. Existing values keep
emailing codes; nothing changes on upgrade.

## Upgrading to 0.2.0

Chart 0.2.0 removes ZSend (Zeabur Email); sign-in codes are sent only through
Resend. Before you upgrade, create a Resend API key and verify the domain of
`email.from` in Resend, then:

- set `email.resendApiKey`, and remove `email.provider` and `email.zsendApiKey`; or
- with `secrets.existingSecret`, add `RESEND_API_KEY` to that Secret.

With an unverified sender, sign-in codes are not delivered.

## Isolation

The runtime executes agent code. Its pod gets no service account token and
reads only its join token from the Secret, and NetworkPolicies admit only
the backend to MongoDB and Valkey. The policy needs a CNI that enforces NetworkPolicy. For
stronger separation, set `runtime.enabled=false` and run the runtime on other
infrastructure, for example with the
[Railway runtime project](../railway/README.md#deploy-the-runtime-project).

The Mongo container runs as root so it can own its keyfile, the same as the
official image's entrypoint. The release's namespace therefore cannot enforce
the `restricted` Pod Security Standard.

## Not included

Backend model credentials, and a highly available MongoDB or Redis: for those,
point the backend at your own (see
[Existing MongoDB, storage and Secrets](#existing-mongodb-storage-and-secrets)).

## Validation

```sh
helm lint deploy/helm/nuphos -f deploy/helm/ci-values.yaml --strict
helm template nuphos deploy/helm/nuphos -f deploy/helm/ci-values.yaml | kubeconform -strict -summary
```

To exercise an installed release (sign-in, cron, runtime join, a presigned
file round trip, and data surviving a restart of every workload):

```sh
NAMESPACE=nuphos RELEASE=nuphos python3 deploy/helm/smoke.py
```

It creates a disposable user and team, and stores a runtime join token in the
release; once that is set, later runs skip the join, because the runtime keeps
the computer it first joined as. When `backend.url` and `storage.url` name `127.0.0.1`, it reaches them
through `kubectl port-forward`. CI runs the lint, the schema check, and this
test against an install on a kind cluster.
