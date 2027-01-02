# Working on a shared computer

Share a spare computer with trusted teammates to keep team work running. Choose
who may use it from its access settings. A shared computer is a trusted working
environment, not a private sandbox for mutually untrusted members.

## Shared computers trust boundary

Giving someone `use` of a computer shares one trust boundary with them.
Everyone who can use it shares the same OS account on that host, which includes:

- the computer's files and the desktop environment running on it
- the Claude Code, Codex and other sign-ins stored on it
- the conversations running on it, including other members' conversations

Session-level separation on the host is not a security boundary between members.
Share a computer only with people in the same trust group. When teams or
members need to be isolated from each other, give each of them their own
computer.

## What sharing grants

`use` lets a teammate run their conversations on the computer's agents. Those
agents run with the computer's own Claude Code or Codex sign-in, so teammates'
chats count against that account's plan and usage limits. The agents act as the
computer's OS account: through their own tools they can read the files and run
the commands that account can. Share a dedicated team machine rather than a
personal environment containing unrelated private data.

`use` also permits Nuphos's own device tools (local exec, file upload and
browser/computer control), opening a terminal, signing the computer's agents in
or out, and opening a cloud computer's desktop or pausing and resuming it. There
is no separate `manage` level. Only the owner can change who may use the
computer, rename it, see when and from where it was last online, read its access
history and revoke its credentials. Team membership or team-administrator status
does not by itself grant access to another member's personal computer.

Inviting someone to a conversation that runs on a computer they cannot use asks
whether to give them `use` of that whole computer. Removing them from the
conversation later does not take that back.

Slack, Discord, scheduled triggers and agent threads can run work where the person
accountable for that work has computer access. They are not categorically
blocked by their source.

## Removing a computer

A computer joined with `nuphos agent --join` stops its host when it is removed
from Nuphos, or, if it was offline then, when it next tries to connect. It prints
"This computer was disconnected from Nuphos. Join it again with a new token:
`nuphos agent --join -`." Create a new join token and run that command to add it
again.

## Privacy on the host

Session-specific HOME and CLI configuration paths help prevent accidental
configuration mixing. They are not an OS or filesystem security boundary:
processes may still run as the same OS user. On macOS, session configuration may
link to that account's Keychains. This does not mean every Keychain secret can
be read without authorization, but it is not a private per-session Keychain.

Host administrators and processes with the same OS-account access may read work
sent to the machine, including conversation context, files and credentials.
Do not send work there if you do not trust that environment or its operators.
Selecting another runtime or moving a conversation can send its context to the
destination host; it does not make that content private from the host.

Computer access does not automatically grant permission to open someone else's
full conversation in Nuphos. This application permission does not protect local
artifacts from the host administrator or other same-account processes. Local
runtime conversations currently allow only their conversation owner to send
messages, even when the computer is shared.

## Device-operation records

A computer's owner may inspect all of its supported device-operation records.
Someone with `use` sees only the records, in the team they ask from, that they
started or that ran in their own conversations. Records include the
requesting participant, conversation owner and title, session, source, command
summary, timestamps and outcome. They do not grant access to the full transcript.
In an end-to-end encrypted team a record has no command summary.

Device-operation records have a 90-day retention policy, enforced by a backend
TTL index; expired records can remain until its next cleanup. Command summaries
are bounded and obvious secret patterns are masked on a best-effort basis. This
is not a guarantee that arbitrary secrets are removed. Full file contents and
tool outputs are not collected by this device-operation audit by default.

Coverage is incomplete. Native coding-agent tools, activity outside Nuphos and
all operating-system access are not comprehensively observed. Audit persistence
is best effort; a write failure does not necessarily stop the operation. An
unfinished record has an unknown outcome, not proof of success or failure.
These records are not a tamper-proof or complete security log.

## Removing access

When someone loses access, or a computer or team is removed, Nuphos also cancels
the affected conversations' turns, including a turn still being prepared. This
is best effort too.

A sign-in made through Nuphos ends when the person who made it can no longer use
the computer, and other people's sign-ins stay. A login made directly on the
computer, for example in a terminal, is not recorded under anyone, so sign it
out there when that person leaves.

Removing a grant prevents subsequent authorized access and attempts to close
existing streams. Already dispatched one-shot commands may finish, and stream
closure is best effort. Revocation cannot undo completed work or recover data
already read or copied. It is not a guarantee that every OS process stops
immediately. Revoke or rotate any separately issued credentials as needed.
