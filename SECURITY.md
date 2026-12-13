# Security Policy

## Reporting a Vulnerability

<!-- reporting-channel:start -->

If you believe you have found a security vulnerability in Nuphos — including the
backend API, the desktop app, the agent sandbox, the agent runtimes, or any
connected integration — report it through **[GitHub's private vulnerability
reporting](https://github.com/nuphos/nuphos/security/advisories/new)**: the Security
tab of this repository, then "Report a vulnerability".

The report stays private between you and the maintainers. You are added to the
draft advisory, so you can see our analysis and reply in the same thread, and
you are credited on the advisory when it is published.

Please do **not** file a public GitHub issue, open a pull request, or discuss the
vulnerability in public forums until we have had a chance to address it.

<!-- reporting-channel:end -->

When reporting, include as much of the following as you can:

- A clear description of the issue and the impact you believe it has.
- Steps to reproduce, or a proof-of-concept exploit.
- The affected commit, release, or deployment (for example, `apps/backend` at `<sha>`, or the desktop DMG version).
- Your environment (OS, runtime versions, browser if relevant).
- Any mitigations you have already identified.

You will receive an acknowledgement within **2 business days** and a status update within **5 business days**. We will keep you informed as we investigate and remediate.

## Scope

In scope:

- Authentication, authorization, and session handling in `apps/backend`.
- Team isolation: sessions, skills, memory, and every connected integration or cloud account.
- The agent sandbox (`apps/backend/src/lib/agent/`) and any path that lets agent code reach data, credentials, or networks it should not.
- The Electron desktop app's IPC bridge, auto-updater channel, and credential handling.
- Supply-chain risks in this repository's `package.json` / `bun.lock` / `pnpm-lock.yaml`.

Out of scope:

- Findings against hosted Nuphos services that are not reproducible from this repository's source. Report those through the Nuphos platform security process instead.
- Vulnerabilities that require a pre-compromised host, a malicious package the user installed deliberately, or social-engineering of the user.
- Missing security headers, rate limits, or other best-practice gaps without a concrete exploit path.

## Shared computers and Boxes trust boundary

Giving someone `use` of a computer or Box shares one trust boundary with them:
everyone who can use it shares the same OS account on that host, including its
files, desktop environment, stored runtime sign-ins and the conversations running
on it. Share a computer or Box only with people in the same trust group, and give
teams or members who need isolation their own computer or Box. See
[Working on a shared computer](docs/shared-computers.md).

## Disclosure

We aim to release a fix and coordinate public disclosure within **90 days** of the initial report. Sooner if the issue is being actively exploited, later if the fix requires a coordinated rollout across self-hosted and hosted deployments. We are happy to credit reporters in the release notes unless they prefer to remain anonymous.

## Safe Harbor

We will not pursue legal action against researchers who:

- Follow this policy and report in good faith.
- Avoid privacy violations, destruction of data, and disruption of service.
- Do not exfiltrate more data than necessary to demonstrate the vulnerability.
- Give us reasonable time to remediate before public disclosure.
