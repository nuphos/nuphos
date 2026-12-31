# Session resources

A conversation can link GitHub pull requests, GitLab merge requests or
Linear issues through `bind_session_resource`. The native tool derives the session and team from the
conversation principal. It resolves the resource through a selected integration;
callers cannot supply a display URL or substitute another session. Re-linking the
same resource is idempotent. Only owners and managers can change bindings.

Each sidebar session shows compact resource identifiers below its title; both
lines select the session through one shared hover surface. The identifiers stay
on one line: a Slack or Discord thread comes first and truncates, and anything
past the sidebar's width is clipped rather than wrapped. The session titlebar shows
resource tags: the identifier opens the resource in a workspace browser tab, and
the separate, always-visible unlink button removes only the binding. Provider
colors, hover feedback, and reduced-motion-aware transitions support both themes.

Running local dock terminal processes appear beside the session resources in the
sidebar and titlebar, including when the dock is not currently mounted. Idle
shells are omitted, and process badges clear after the foreground process exits.
On macOS, Cmd+D splits the workspace; Ctrl+D remains available to the terminal.

GitLab merge requests and Linear issues are navigation links: their state is
captured when linked and rechecked while the conversation is open, but their
events do not wake the session. A GitLab MR shows as a pull-request tag labelled
with GitLab's own `!iid`. This does not replace the Linear issue's `Nuphos session`
attachment.

A session's Slack or Discord thread appears as a tag too. It is not stored on the
conversation: the thread routing rows (`slack_agent_threads`,
`discord_agent_threads`) already are the binding, so resource reads derive the
tag from them. That covers threads started in Slack or Discord, `slack_post`
notification threads, and Slack pickups. The tag shows the thread's first words: the Slack
root message while the rolling window still holds it, otherwise the message that
started the session (which is also what Nuphos names a Discord thread after). Thread tags open in the system's Slack
or Discord app. Their unlink button, like `unlink_session_resource`, deletes the
routing row, so the thread is treated like one Nuphos never joined: the session
stops posting there and a new mention starts a new session. Other replies are
ignored, except under a root the bot posted, where Nuphos says once that the
thread is not attached to a conversation. A turn already running when the thread
is unlinked may still post its reply. A Slack thread Nuphos posted as a
notification cannot be unlinked (409 `notification_thread`): its trigger keeps
posting incident updates into it.

## GitHub wakeups

The existing `/github-app/webhook` ingress verifies GitHub's signature before
routing events. Enable the corresponding events on the installed GitHub App:

- Pull request: opened, reopened, closed, synchronize, ready_for_review, and dequeued
  when the merge queue removes an open PR, such as for failed checks or a conflict. The
  wake names GitHub's reason. A person or App taking the PR out of the queue does not wake it
- Pull request review: submitted, dismissed, from people with write access or from
  review Apps (bots such as a review council or Copilot)
- Issue comment: created, on PRs and issues, from humans with write access
- Issues: assigned, closed, reopened
- Check suite: completed, with associated PR numbers. A fork PR's suite names no PRs,
  so like a status its open PRs are found from the head commit. Per-job check runs and workflow
  completion events are ignored so one CI suite does not produce N+2 wakeups. A
  suite or status wakes the session only once CI on the PR's head has settled, with
  no check run queued or in progress and no status pending. Each App that reports
  checks has its own suite, but suites that settle the same result share one wake,
  so a push wakes the session once, when its last check finishes. A re-run wakes it
  again. The wake names the head commit and any failed checks, and the agent reads
  the PR's current state on every wake. If GitHub cannot be read, the CI event does
  not wake the session.
- Status: success, failure or error. A commit status names a commit, not a PR, so
  when the repository has a linked PR the router asks GitHub which open PRs have
  that commit as their head; pending statuses are ignored.

A PR whose head commit carries a `Nuphos-Link` trailer is linked to that session when
it is opened, so its CI wakes the session without a manual bind. The GitHub skill's setup
script prints the trailer with `--for-commit --repo OWNER/REPO --branch NAME`. The backend
seals it for that session, repository and branch, so it does not show the session id, and
one copied from another session or branch links nothing. The sender must be the
Nuphos App or someone with write access, the PR must come from the same repository (a
fork's branch name is the fork owner's choice), and the session's owner must be allowed to
use the installation. Verification needs `GITHUB_APP_WEBHOOK_SECRET`, as the webhook does.
A PR without a valid trailer stays unlinked until bound.

The router matches the installation ID, stable repository ID and PR or issue number.
Events without an associated PR or issue do not wake sessions. Write access is read from
GitHub's collaborator permission API, because `author_association` reports
private org members as outside contributors. Events from the configured Nuphos
App bot and bot issue comments are ignored to avoid reply loops, except check
suite completions: CI results on the agent's own pushes still wake the session. A PR
closing, merging or reopening, or an issue closing or reopening, updates the linked
tag's state even when the Nuphos App did it; only the wakeup is skipped. A closed PR
or issue wakes the session on the event that closed it, then stays quiet until it is
reopened. GitHub
must actually deliver a subscribed event; linking does not alter App subscriptions
or retroactively replay earlier events.

BullMQ persists deliveries using a per-binding/session/GitHub-delivery job ID,
with retry on transient delivery errors. The shared conversation runner prevents
concurrent turns and checks pending/persisted message IDs before redelivery. A
busy session receives the event through its pending-message path. Accepted turns
are not replayed just because model execution subsequently failed; inspect the
conversation for that outcome. External writes still need their own idempotency.

Before running, the worker rechecks the binding, team membership
and selected integration, then wakes the conversation with the state the webhook
stored, without reading GitHub again. A revoked
or disconnected integration cannot wake the session. Unlinking also invalidates
queued deliveries by binding ID; linking again creates a new ID. An event for an
archived conversation restores it and runs, as any new turn does. Resource events
preserve existing permission settings and do not initialize Full Access. Event text is explicitly marked as external data, not human approval.

Redis and the existing trigger scheduler must be enabled for wakeups. No sandbox
watcher is used. This feature does not provision cloud resources or change the
team's GitHub App subscription settings.
