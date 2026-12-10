# Floo deployment

[Floo](https://getfloo.com/docs/guides/mcp) lets you create secure internal applications with your agent, and runs them in production: hosting, Postgres, auth, scheduled jobs and storage, all managed through its MCP server and API. Floo offers a 7-day free trial.

This variant runs the Nuphos **backend** as one app on Floo. It is narrower than the Railway and Compose variants, and the difference matters:

- Floo does not provide MongoDB or S3-compatible storage. Nuphos needs a single-node-or-larger MongoDB replica set (transactions require `rs0`-style replica behaviour) and two S3 buckets, so you bring those from elsewhere (for example MongoDB Atlas and any S3-compatible store) and pass them in as environment variables below.
- There is no Redis, same as Railway: keep one backend replica, and Redis-backed cron, background thread queues and journal sealing stay disabled.

## Prerequisites

- A Floo account and a Floo API key, set as `FLOO_KEY` for your agent. Connect Floo to your agent through its remote MCP server, `https://api.getfloo.com/mcp` (Streamable HTTP, OAuth or `Authorization: Bearer $FLOO_KEY`).
- A MongoDB replica set reachable from the public internet over TLS, and its connection string.
- An S3-compatible endpoint with two buckets, `nuphos-file-transfers` and `nuphos-skills`, plus an access key pair for them.
- One hostname for the backend API, pointed at the Floo app once Floo gives you its origin.
- Optionally a Resend API key with a verified sender. Without one, email sign-in is off: create the first user and team with `nuphos-admin bootstrap` (see the [Helm README](../helm/README.md#first-user-and-team)).

## Deploy the backend

Copy the example env file and fill it in. `openssl rand -hex 32` generates a suitable JWT secret. Keep the filled file private and stable across redeploys; the JWT secret must not change.

```sh
cd deploy/floo
cp .env.example .env
chmod 600 .env
# Edit .env: API_DOMAIN, MONGODB_URI, the S3 settings, and JWT_SECRET.
```

Then ask your agent, with the Floo MCP server connected, to create and deploy the app using the published backend image and the variables in `.env`:

```text
Create a Floo app named nuphos-backend from the image
ghcr.io/nuphos/backend:v0.181.0, listening on port 3000, with the
environment variables in deploy/floo/.env set as secrets. Deploy it
and give me its public HTTPS origin.
```

Set the same variables the Railway backend service sets (see `deploy/railway/.railway/railway.ts`): `NODE_ENV=production`, `PORT=3000`, `MONGODB_URI`, `MONGODB_DB=nuphos`, `NUPHOS_JWT_SECRET`, `NUPHOS_AUTH_BASE_URL`, `NUPHOS_BACKEND_URL` and `NUPHOS_PUBLIC_BACKEND_URL` (all three `https://<API_DOMAIN>`), `ATLAS_REDIS_ENABLED=false`, and the `NUPHOS_FILE_TRANSFER_S3_*` and `ATLAS_SKILLS_S3_*` settings from `.env.example`.

Wait for `https://<API_DOMAIN>/health/ready` to return 200 and confirm `/health/redis` reports disabled. In Nuphos Desktop select **Self-hosted? Set API endpoint**, enter the backend HTTPS origin, sign in by email, and create a team.

## Deploy the runtime

Run the runtime separately, as in the other variants: it joins your team as a computer, exposes no port, and should not share the backend's administrative credentials. On any server:

```sh
cd deploy/floo
cp runtime.env.example runtime.env
chmod 600 runtime.env
# Edit runtime.env: supply the backend's HTTPS origin and a join token.
```

Create the join token against the backend first, and put it in `runtime.env` as `NUPHOS_JOIN_TOKEN`, with the backend's HTTPS origin as `NUPHOS_API_URL`:

```sh
nuphos-admin join-token --team <team-id> --label floo-runtime
```

Then run the runtime image (`ghcr.io/nuphos/runtime`, see `deploy/compose/README.md`) with those two variables, or join an existing server with the command the token output prints. The runtime appears under Settings → Computers once it starts; sign in to your own Claude account from there. Keep its home volume when redeploying: it contains the credential, the Claude login and workspaces.

## Validation and scope

```sh
curl -fsS https://<API_DOMAIN>/health/ready
curl -fsS https://<API_DOMAIN>/health/redis
```

No live Floo deployment has been verified for this variant yet. The env list above is copied from the verified Railway backend service, so the backend configuration matches a known-good deployment; what a live check still has to prove is the Floo deploy itself, custom-domain DNS, email delivery, public S3 upload/download through presigned URLs, and that Mongo transactions work against the external replica set you chose.

Keep one backend replica. Volume snapshots and backups for Mongo and S3 are the operator's responsibility, as are their credentials.
