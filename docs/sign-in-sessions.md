# Sign-in sessions

Every sign-in (Google, email code, password, native app redeem) starts a
server-side session. The client holds an opaque `nus_` secret; the backend
stores only its SHA-256 in `user_sessions`, with where the sign-in came from:
IP, Cloudflare's city and country for that IP, and the app's `x-atlas-client`
name. A session lapses after 30 days unused (each use pushes that back, so one
in regular use does not end on its own), and ends at once when revoked.

- `GET /auth/sessions` lists the account's sessions (`current` marks the caller).
- `DELETE /auth/sessions/:id` ends one; `current` signs this client out.
- `DELETE /auth/sessions` signs out every other device, and disconnects every
  app connected through MCP sign-in (`GET /auth/mcp-connections`).

These need a sign-in session. A CLI token has none and gets a `403`. A sign-in
from before sessions existed is no longer accepted at all: every request with it
gets `401 unauthorized`, and the user has to sign in again.

## Sign-in regions

On a deployment with `SIGN_IN_REGIONS_TEAM_ID` set, the backend counts new and active
users per UTC day and **sign-in region**: the country on the last-used
session that has one. It is where a sign-in came from, not where a person lives, and a
VPN changes it. Each finished day is counted once, three to four hours after it ends, and stored in
`sign_in_region_days` as counts only, so signing out later changes nothing. The wait
is for queued messages, which are stored when their turn starts; one stored later than
that does not count.

A day that was missed, because the backend was down or the feature is new, is filled in
if it is among the last 14 finished days; a stored day is never changed. Such a day is
less exact: people whose sessions are gone by then count as `unknown`, and messages
deleted since then do not count. Older days are absent. A day
that fails is tried again every hour and holds up no other.

One replica counts, one day at a time. It reads `agent_messages` an hour of messages at
a time through the `_id` index, and rests between reads for as long as each one took, so
it needs no index of its own.

- A new user's account was created that day. An active user sent a message in
  a Nuphos app that day. Messages from agents, triggers, other chat apps, MCP clients
  and CLI tokens do not count, nor do imported ones. MCP messages from before the
  release that added these counts carry no mark and do count, unless a CLI token sent them.
- Accounts with usage data off on any installation, and deleted ones, are left
  out before anything is stored.
- `unknown` is everyone without a country, which is everybody unless
  `CLIENT_IP_SOURCE=cloudflare`. Every counted day has this row, even at 0.
- Counts are exact, however small, and a count of 1 can point to a person. A
  dashboard panel shows its author's data to everyone who can open that dashboard,
  so put these counts only on a dashboard whose viewers may see them.

`GET /teams/:teamId/sign-in-regions?days=90` returns
`{ rows: [{ date, country, newUsers, activeUsers }] }` to administrators of the
team in `SIGN_IN_REGIONS_TEAM_ID`, and to their dashboard panels. The setting gives
that team nothing else, and the admin team (`ATLAS_ADMIN_TEAM_ID`) does not get the
counts from its own setting. Unset, nothing is counted and everyone gets a `403`.

## Two-factor authentication

Optional, per account: an authenticator app (TOTP, RFC 6238: SHA-1, six digits,
30 seconds) plus ten single-use recovery codes. The TOTP secret is sealed with
the BYOK key; recovery codes are stored hashed.

- `GET /auth/mfa` reports whether it is on and how many recovery codes remain.
- `POST /auth/mfa/totp/setup` returns a new secret and its `otpauth://` URL;
  `POST /auth/mfa/totp/confirm` with `{ code }` turns it on and returns the
  recovery codes, shown only this once.
- `POST /auth/mfa/recovery-codes` and `POST /auth/mfa/disable` take a current
  `{ code }` (authenticator or recovery code).

Managing it takes a sign-in session; CLI tokens and agent runs get `403`.

With it on, every sign-in path ends in `401 mfa_required` instead of a session.
`error.details.mfaToken` is a single-use challenge valid for five minutes; send
it with a code to `POST /auth/mfa/verify` for the usual `{ token, user }`. An
app that predates this shows the error message, which asks the user to update.
The browser sign-in under `/auth/social` asks for the code on its own page
instead, which posts it to `POST /auth/social/mfa`.

An authenticator code is accepted once (the last accepted time step is kept),
a recovery code is spent when used. Every attempt is counted before its code
is checked, so parallel guesses share one budget: after ten attempts within 15
minutes without a right code, code entry is locked for the rest of that window. Turning it on or off,
using a recovery code and adding a passkey send an email, best effort.

Someone who lost both the authenticator and the recovery codes contacts
support. Once support confirms who is asking, an admin calls
`POST /admin/directory/users/:id/mfa-reset`, which turns MFA off, signs the
account out everywhere as a password reset does (every session and CLI token)
and emails the user.

### Passkeys

Once two-factor authentication is on, passkeys (WebAuthn) can be added as more
ways to answer; only their public keys are stored. They belong to the RP ID in
`WEBAUTHN_RP_ID` (default `nuphos.ai`), and a ceremony may run only on an origin
in `WEBAUTHN_ORIGINS` (the website, and `android:apk-key-hash:…` for Android).

- `POST /auth/mfa/passkeys/options`, then `POST /auth/mfa/passkeys` with
  `{ response, name }`, add one. Like any new second factor, it takes a recent
  check. `DELETE /auth/mfa/passkeys/:id` takes a code or a passkey.
- Wherever a code is accepted, `{ passkey: <AuthenticationResponseJSON> }` is
  too, answering the last challenge given out: `POST /auth/mfa/verify/options`
  with `{ mfaToken }` for a sign-in, `POST /auth/mfa/passkey-options` for a
  session (step-up, turning MFA off, new recovery codes). A challenge lasts five
  minutes, and a passkey answer counts against the same failure budget as codes.
  Passkeys ask for user verification as `preferred`, not `required`: as a
  second factor after the first sign-in step, possession of the device is the
  point.

## Step-up re-authentication

A session counts as recently verified for 10 minutes after its sign-in, or
after a code is entered on `POST /auth/mfa/reauth` (`{ code }`, 204). With MFA
on, the sign-in itself took the second factor, so both are second-factor checks.
An action that needs a recent check answers `403 reauth_required` otherwise;
`error.details.method` is `mfa` (ask for a code, call `/auth/mfa/reauth`, then
retry) or `sign_in` (the account has no MFA, so sign in again).

For an account with MFA on, these need a recent check (`STEP_UP_ROUTES` in
`lib/identity/step-up.ts`): connecting or changing a tool, chat app or cloud credential
(including starting its OAuth flow and completing a connector or personal
credential), creating a CLI token, approving a device sign-in, creating a device
join token, inviting a member, turning email-domain joining on or off, approving a Vault device, giving a device the team
key, setting the team key's recovery code, deleting a team, changing a member's
role, transferring ownership and deleting the account.
CLI tokens and agent runs are exempt: minting one already took a check, and they cannot answer a prompt. A terminal that holds a sign-in session (from the browser or Desktop) is asked: `vault approve`, `vault team approve` and `bots NAME --token` take the code and repeat the request. The two pages the server renders
itself, the sign-in approval page (`/auth/social/device`) and the one-click MCP
consent (`/oauth/authorize`), ask for the code in place and then finish what the
person started.

MFA is optional, and accounts without it are not asked, except to turn MFA on:
`POST /auth/mfa/totp/setup` needs a sign-in in the last 10 minutes from every
account, so a stolen session cannot add its own authenticator.

## New sign-in alert

When a sign-in starts, only its IP decides, checked against the account's
other live sessions (each used in the last 30 days, the longest a session sits unused):

| Situation                                                   | Email |
| ----------------------------------------------------------- | ----- |
| an earlier session used this exact IP                       | no    |
| account created within the hour, no other session (sign-up) | no    |
| anything else, including an unknown IP                      | yes   |

City and country only describe the sign-in in the email.

The email leads with what the server saw, the time (UTC) and IP, then the
approximate location and device as hints. It then says how to sign that device out, to
turn on two-factor authentication if it is off, and to secure the email or social account
used to sign in. Sending is best effort and never blocks the sign-in.

The device name in any email is never the request's header text: `x-atlas-client`
and `User-Agent` are whatever the caller sends, and the sign-in code endpoint is
public. Emails show a known app name without its version (`nuphos-desktop/1.2.0` →
"Nuphos Desktop"), a browser and system from a fixed list, or "Unknown device". The raw
values stay on the session record.

The sign-in code email also says where the code was requested from.

The IP, city and country come only from Cloudflare (`CF-Connecting-IP`,
`CF-IPCity`, `CF-IPCountry`), and only on a deployment that reads its client IP
from Cloudflare at all (`CLIENT_IP_SOURCE=cloudflare`; see the self-hosting
docs). Hosted Nuphos only accepts traffic from Cloudflare (Authenticated Origin
Pulls), so these are trustworthy there. `X-Forwarded-For` is never used for a
sign-in: any caller can set it, and the alert trusts the IP. Under any other
source the IP is unknown. An unknown IP never counts as familiar, so the
sign-in is reported with "IP address: Unknown"; a deployment that does not read
its client IP from Cloudflare gets an alert for every sign-in except a new
account's first. A browser Google sign-in on
nuphos.ai is made server-to-server by the website, without authentication, so
the address the backend sees is the website's. That sign-in is recorded with an
unknown IP (and so always reported) until the website can pass the visitor's
address on in a way the backend can verify (NUPS-1388).

## Password sign-in rate limits

`POST /auth/password/sign-in` is public and verifies each attempt with Argon2,
so it is bounded three ways: 30 attempts per client address per 15 minutes, 10
per email address per 15 minutes, and at most four verifications at once. The
first and third answer `429 login_busy`, the second `429 login_rate_limited`. The
address cap runs before the attempt is recorded, so a request it refuses leaves
no `password_login_attempts` document behind.

The address is the one `CLIENT_IP_SOURCE` names (see [client-ip.md](client-ip.md)).
Its window normally lives in Redis, where every replica shares it. Without Redis
— the self-hosted default — the window is counted in the backend process
instead, which is what makes the limit real for a single-replica deployment. A
Redis that is configured but not answering falls back to that same process-local
window rather than dropping the cap, so an outage costs a replica its shared
count and not the limit itself: each replica then allows 30 attempts per address
per 15 minutes, and N replicas up to 30 x N between them.

Email codes decide that last case the other way. An unreachable Redis leaves
their send quota unavailable and they are sent anyway, logging
`auth.email_otp.quota_unavailable`: a code that is never sent is a sign-in
nobody can complete. A password attempt costs CPU rather than mail, and an
unbounded stream of them is what makes the four-verification pool answer
`429 login_busy` to legitimate users, so that path keeps its quota.

A local dev stack (`NUPHOS_LOCAL_STACK`) is exempt from the process-local window:
every account there signs in from one loopback address, so a window keyed on it
would lock the stack out of itself.
