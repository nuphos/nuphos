# Helm chart

[`nuphos/`](nuphos) deploys Nuphos onto any Kubernetes cluster: authenticated single-node MongoDB, RustFS, the
released backend, and an optional Claude Code runtime. There is no Redis, so
the backend runs as one replica in in-memory mode.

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
helm upgrade nuphos deploy/helm/nuphos -n nuphos --reuse-values \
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

## Secrets

The chart generates the JWT secret, Mongo password, storage secret key
and runtime token encryption key on first install, keeps them on
upgrade, and leaves the Secret behind on uninstall. Renderers without cluster
access (`helm template`, Argo CD, Flux with `--dry-run`) regenerate them on every
render. For those, set `secrets.existingSecret` to a Secret you manage with the
keys `NUPHOS_JWT_SECRET`, `MONGO_PASSWORD`, `STORAGE_SECRET_KEY`,
`RUNTIME_TOKEN_ENCRYPTION_KEY` and, optionally, `RUNTIME_JOIN_TOKEN`, `RESEND_API_KEY` and `GOOGLE_OAUTH_CLIENT_SECRET`. Keep the Mongo password
alphanumeric: it is placed in the connection URI as is.
`RUNTIME_TOKEN_ENCRYPTION_KEY` is base64 of 32 random bytes
(`openssl rand -base64 32`). It seals the runtime credentials the backend
stores, so changing it disconnects every runtime. `extraObjects` renders any manifest with the release, such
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
reads only its join token from the Secret, and a NetworkPolicy admits only
the backend to MongoDB. The policy needs a CNI that enforces NetworkPolicy. For
stronger separation, set `runtime.enabled=false` and run the runtime on other
infrastructure, for example with the
[Railway runtime project](../railway/README.md#deploy-the-runtime-project).

The Mongo container runs as root so it can own its keyfile, the same as the
official image's entrypoint. The release's namespace therefore cannot enforce
the `restricted` Pod Security Standard.

## Not included

Redis (cron, background thread queues, journal sealing) and backend model
credentials.

## Validation

```sh
helm lint deploy/helm/nuphos -f deploy/helm/ci-values.yaml --strict
helm template nuphos deploy/helm/nuphos -f deploy/helm/ci-values.yaml | kubeconform -strict -summary
```

CI runs both. It does not install the chart on a cluster.
