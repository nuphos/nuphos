---
name: firebase
description: "Inspect and manage Firebase projects, Hosting, Firestore, Auth and Remote Config via GCP SA."
---

# Firebase

Use the existing selected **gcp** credential and its exact `projectId` and
`serviceAccountId`. Firebase does not have a separate credential or selection.
Access is governed by the selected service account's IAM roles and the
short-lived `cloud-platform` OAuth access token minted by Nuphos.

## Guardrails

- **Never print or request private keys.** Do not print access tokens, do not ask
  for or write a service account JSON private key file, do not run
  `firebase login:ci`, and do not create background token-refresh daemons.
- **Never change IAM or auto-enable APIs.** Do not grant IAM roles, call
  `:setIamPolicy`, or enable Google Cloud APIs automatically as a side effect.
- **Stay strictly inside the selected project.** Never call global
  `projects.list`, never query an unselected project, and stop on any `403`
  without switching accounts or retrying in a loop. The bound service account's
  IAM is the actual boundary; `firebase-api.py` checks URL host and path
  scoping (not request body or query values), so keeping bodies and queries
  inside `PROJECT_ID` is a rule for the agent to follow.
- **Confirm before writes or deletions.** Before any mutating call (`POST`,
  `PATCH`, `PUT`, `DELETE`) — including Hosting releases, Firestore writes or
  deletes, Auth config/user changes, Remote Config publishes/rollbacks, or rules
  releases — summarize the project, target resource, and exact changes, and get
  explicit user confirmation first.

## Connect

Reuse a connected Google Cloud project, or connect an ordinary service account
through the existing Google Cloud WIF flow. Finish new connections with
`create_connector` provider `gcp`, passing the non-secret `projectId` and
`serviceAccountEmail`. Select that binding before requesting credentials. A GCP
connection does not prove Firebase is enabled; inspect the project first.

## Quick metadata inspection

```bash
python3 skills/firebase/scripts/firebase-inspect.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID project
python3 skills/firebase/scripts/firebase-inspect.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID apps
# For the next page, pass only the returned page token:
python3 skills/firebase/scripts/firebase-inspect.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID apps --page-token PAGE_TOKEN
```

The backend metadata endpoints are
`/teams/:teamId/gcp-projects/:projectId/firebase/project` and
`/teams/:teamId/gcp-projects/:projectId/firebase/apps` (both accept
`serviceAccountId`; apps also accepts `pageToken`).

## Firebase REST API operations

Use `scripts/firebase-api.py` for read and write operations across Firebase
services. Each invocation mints a fresh short-lived `cloud-platform` token via
the same ordinary GCP credentials endpoint (`permission-admin` bindings are
blocked by the backend), keeps the token strictly in memory, enforces an
allowlist of official Firebase API hosts, scopes every path to `PROJECT_ID`,
blocks `:setIamPolicy`, disables redirects, and runs mutating methods as a
dry-run preview until `--confirm` is passed.

```bash
# General usage
python3 skills/firebase/scripts/firebase-api.py \
  TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID HOST PATH \
  [--method GET|POST|PATCH|PUT|DELETE] [--query KEY=VALUE] [--header NAME:VALUE] \
  [--data JSON | --data-file PATH] [--confirm]

# Hosting: list sites, channels, or releases
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebasehosting.googleapis.com /v1beta1/projects/PROJECT_ID/sites
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebasehosting.googleapis.com /v1beta1/projects/PROJECT_ID/sites/SITE_ID/releases

# Firestore: list databases or read/write documents
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firestore.googleapis.com /v1/projects/PROJECT_ID/databases
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firestore.googleapis.com /v1/projects/PROJECT_ID/databases/'(default)'/documents/COLLECTION
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firestore.googleapis.com /v1/projects/PROJECT_ID/databases/'(default)'/documents/COLLECTION/DOC_ID \
  --method PATCH --data '{"fields":{"status":{"stringValue":"active"}}}' --confirm

# Authentication / Identity Platform: read or update project config
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  identitytoolkit.googleapis.com /admin/v2/projects/PROJECT_ID/config

# Remote Config: get current template (ETag is printed to stderr) and publish with If-Match
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebaseremoteconfig.googleapis.com /v1/projects/PROJECT_ID/remoteConfig
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebaseremoteconfig.googleapis.com /v1/projects/PROJECT_ID/remoteConfig \
  --method PUT --header 'If-Match: ETAG_VALUE' --data-file /path/to/template.json --confirm

# Firebase Rules, Realtime Database Management, Storage, App Check, FCM
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebaserules.googleapis.com /v1/projects/PROJECT_ID/releases
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebasedatabase.googleapis.com /v1beta/projects/PROJECT_ID/locations/-/instances
python3 skills/firebase/scripts/firebase-api.py TEAM_ID PROJECT_ID SERVICE_ACCOUNT_ID \
  firebasestorage.googleapis.com /v1beta/projects/PROJECT_ID/buckets
```

## Service capabilities and boundaries

| Service | Host (`firebase-api.py`) | Notes |
| --- | --- | --- |
| Management & Apps | `firebase.googleapis.com` | Project metadata, web/iOS/Android apps, app configs (`firebase.projects.get`, `firebase.clients.*`) |
| Hosting | `firebasehosting.googleapis.com` | Sites, channels, versions, releases, custom domains (`firebasehosting.*`) |
| Firestore | `firestore.googleapis.com` | Databases, documents, queries, indexes (`datastore.*`); also reachable via `gcloud firestore` |
| Authentication | `identitytoolkit.googleapis.com` | Project config, tenants, accounts (`firebaseauth.*`); do not enumerate users unless requested |
| Remote Config | `firebaseremoteconfig.googleapis.com` | Get, list versions, publish (`If-Match` ETag), rollback (`cloudconfig.*`) |
| Realtime Database | `firebasedatabase.googleapis.com` | Instance management (`firebasedatabase.*`); RTDB data REST requires `firebase.database` + `userinfo.email` scopes not present in `cloud-platform` |
| Rules | `firebaserules.googleapis.com` | Firestore / Storage rulesets and releases (`firebaserules.*`) |
| Storage | `firebasestorage.googleapis.com` | Firebase-linked buckets; object operations use the `gcloud` skill |
| App Check / FCM | `firebaseappcheck.googleapis.com`, `fcm.googleapis.com` | Governed by the service account's granted IAM roles (use the `gcloud` skill for Cloud Functions) |

Disabled APIs, IAM `403` denials, missing projects, and empty lists are distinct
outcomes — report the actual error rather than treating a failure as empty.

## CLI notes

- `gcloud`'s `access_token_file` (configured by `skills/gcloud/scripts/setup-credentials.sh`)
  is not Application Default Credentials (ADC), so `firebase-tools` does not read it
  directly. Use `scripts/firebase-api.py` (or `gcloud` for Cloud Functions / Firestore
  admin) when acting with a Nuphos-bound GCP service account.
- If a task runs on a user's own computer (`local_exec`) where the user is already
  signed in to `firebase` CLI for their project, verify the active project first and
  confirm before any deploy or destructive command; never run `firebase login:ci` or
  export a static service account key.

Official references:
- https://firebase.google.com/docs/reference/firebase-management/rest/v1beta1/projects/get
- https://firebase.google.com/docs/reference/hosting/rest
- https://firebase.google.com/docs/firestore/use-rest-api
- https://firebase.google.com/docs/reference/remote-config/rest
- https://firebase.google.com/docs/projects/iam/permissions
