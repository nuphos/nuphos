# syntax=docker/dockerfile:1.19

# The Nuphos runtime image. BASE_IMAGE is any image built from
# openab/Dockerfile; only its `openab` binary is used.
# See the repository README for the build.
#
# Runs as uid/gid 1000 (node) with all caps dropped — everything here must be
# usable without root.

# No default: a baked-in default would publish the operator's registry path in
# the image config, and every caller already knows which base it is taking from.
ARG BASE_IMAGE
# Selects the final stage below: claude-code, codex, grok, antigravity, opencode, hermes or dsh.
ARG RUNTIME_PROVIDER=claude-code

FROM ${BASE_IMAGE:?BASE_IMAGE-build-arg-is-required-see-the-README} AS openab

FROM node:22-trixie-slim AS common

ENV DEBIAN_FRONTEND=noninteractive

# Only what the agent loop, the helpers and the skills need on every turn.
# Everything else is in tools/manifest.json and installs on first use.
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl procps ripgrep tini bubblewrap socat unzip \
        bash coreutils util-linux acct \
        git openssh-client jq \
        python3 python3-venv \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
        -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/* \
    && rm /etc/apt/apt.conf.d/docker-clean \
    && ln -s /usr/bin/python3 /usr/local/bin/python

COPY tools/ /opt/nuphos-runtime/tools/
RUN chmod -R a+rX /opt/nuphos-runtime \
 && chmod 755 /opt/nuphos-runtime/tools/nuphos-tools.mjs \
 && ln -s /opt/nuphos-runtime/tools/nuphos-tools.mjs /usr/local/bin/nuphos-tools \
 && nuphos-tools build /usr/local/bin \
 && kubectl version --client

COPY --chmod=755 sync-skills.sh /usr/local/bin/nuphos-sync-skills
COPY --chmod=755 seed-codex-auth.sh /usr/local/bin/nuphos-seed-codex-auth
COPY patch-session.mjs reply-image-stream.mjs reply-images.mjs runtime-defaults.mjs mcp-bridge-config.mjs session-home.mjs \
     process-death.mjs acp-shim.mjs agent-adopt.mjs hermes-session.mjs opencode-session.mjs pi-session.mjs native-question.mjs \
     cmd-shell.mjs antigravity-provider.mjs copilot-session.mjs mcp-aliases.mjs minimax-auth.mjs omp-config.yml /opt/
COPY opencode-mcp-ask/ /opt/opencode-mcp-ask/
# Sourced via BASH_ENV, so it is read, never executed.
COPY --chmod=644 runtime-guard.sh /opt/nuphos-runtime/runtime-guard.sh
COPY codex-login.mjs claude-login.mjs mcp-http-bridge.mjs panel-job.mjs /opt/nuphos-runtime/
COPY grok-login.mjs antigravity-login.mjs antigravity-status.mjs antigravity-status-cli.mjs opencode-login.mjs \
     hermes-login.mjs hermes-providers.json dsh-auth.mjs dsh-login.mjs dsh-sign-in.mjs cmd-shell.mjs network-env.mjs \
     antigravity-provider.mjs \
     /opt/nuphos-runtime/
# COPY --chmod also affects newly created destination directories.
# Runtime helpers must be traversable by the non-root init and agent containers.
RUN chmod 755 /opt/nuphos-runtime \
 && chmod 644 /opt/nuphos-runtime/runtime-guard.sh /opt/nuphos-runtime/codex-login.mjs \
      /opt/nuphos-runtime/claude-login.mjs /opt/nuphos-runtime/grok-login.mjs \
      /opt/nuphos-runtime/antigravity-login.mjs /opt/nuphos-runtime/opencode-login.mjs \
      /opt/nuphos-runtime/hermes-login.mjs /opt/nuphos-runtime/hermes-providers.json \
      /opt/nuphos-runtime/dsh-auth.mjs /opt/nuphos-runtime/dsh-login.mjs /opt/nuphos-runtime/dsh-sign-in.mjs \
      /opt/nuphos-runtime/network-env.mjs /opt/nuphos-runtime/antigravity-provider.mjs /opt/nuphos-runtime/mcp-http-bridge.mjs /opt/nuphos-runtime/panel-job.mjs

FROM common AS claude-code
# Pin the SDK used by the adapter so the model picker lists current models and
# retains the idle wakeup fixes introduced in SDK 0.3.238.
# The committed lockfile is the integrity boundary for this build step.
ARG CLAUDE_AGENT_SDK_VERSION=0.3.358
COPY claude-agent-acp/package.json claude-agent-acp/package-lock.json \
     claude-agent-acp/patch-adapter.mjs claude-agent-acp/session-state.mjs \
     claude-agent-acp/turn-completion.mjs claude-agent-acp/default-effort.mjs \
     claude-agent-acp/project-instructions.mjs claude-agent-acp/ask-user-question.mjs \
     claude-agent-acp/mcp-delivery.mjs \
     /opt/nuphos-claude-agent-acp/
# The lockfile carries no libc field, so npm installs the musl build of the
# SDK's native CLI beside the glibc one this Debian image runs.
RUN cd /opt/nuphos-claude-agent-acp \
 && npm ci --omit=dev --ignore-scripts --cache /tmp/npm-cache \
 && rm -rf /tmp/npm-cache node_modules/@anthropic-ai/claude-agent-sdk-linux-*-musl \
 && test "$(node -p "require('./node_modules/@anthropic-ai/claude-agent-sdk/package.json').version")" = \
      "${CLAUDE_AGENT_SDK_VERSION}" \
 && node patch-adapter.mjs node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js \
 && ln -s "/opt/nuphos-claude-agent-acp/node_modules/@anthropic-ai/claude-agent-sdk-linux-$(node -p process.arch)/claude" \
      /usr/local/bin/claude \
 && claude --version
# claude.ai connectors act as the signed-in account's owner, not the Nuphos
# sender. host.mjs sets this too, but a pod without a join token never runs it.
ENV PATH="/opt/nuphos-claude-agent-acp/node_modules/.bin:${PATH}" \
    OPENAB_AGENT_COMMAND="claude-agent-acp" \
    OPENAB_AGENT_AUTH_COMMAND="claude auth login" \
    OPENAB_ADAPTER_VERSION="claude-agent-acp@0.74.0" \
    ENABLE_CLAUDEAI_MCP_SERVERS=false

FROM common AS codex
COPY codex-acp/package.json codex-acp/package-lock.json \
     codex-acp/patch-adapter.mjs codex-acp/session-config.mjs codex-acp/steering.mjs \
     codex-acp/restore-history.mjs codex-acp/process-death.mjs codex-acp/ask-user-input.mjs \
     codex-acp/ultrafast.mjs codex-acp/turn-usage.mjs codex-acp/stderr-tail.mjs \
     codex-acp/project-folder.mjs codex-acp/app-server.mjs \
     /opt/nuphos-codex-acp/
RUN cd /opt/nuphos-codex-acp \
 && npm ci --omit=dev --ignore-scripts --cache /tmp/npm-cache \
 && rm -rf /tmp/npm-cache \
 && node patch-adapter.mjs node_modules/@agentclientprotocol/codex-acp/dist/index.js
ENV PATH="/opt/nuphos-codex-acp/node_modules/.bin:${PATH}" \
    OPENAB_AGENT_COMMAND="codex-acp" \
    OPENAB_AGENT_AUTH_COMMAND="codex login --device-auth" \
    OPENAB_ADAPTER_VERSION="codex-acp@1.1.4"
# The container is the boundary, as INITIAL_AGENT_MODE in config.toml says for openab. Given
# NUPHOS_JOIN_TOKEN the container runs the `nuphos agent` host instead, which reads this.
ENV NUPHOS_CODEX_FULL_ACCESS=1

# Grok Build, Antigravity and OpenCode speak ACP themselves, so they take no adapter:
# the shim adds the Nuphos layer in front of the agent. None is in this image (the
# first two are proprietary); tools/manifest.json installs the pinned build on first
# use, into the home volume.
FROM common AS grok
ENV OPENAB_AGENT_COMMAND="node /opt/acp-shim.mjs grok" \
    OPENAB_AGENT_AUTH_COMMAND="grok login --device-auth" \
    OPENAB_ADAPTER_VERSION="grok@1.0.46" \
    NUPHOS_RUNTIME_PREINSTALL=grok

FROM common AS antigravity
ENV OPENAB_AGENT_COMMAND="node /opt/acp-shim.mjs antigravity" \
    OPENAB_ADAPTER_VERSION="antigravity-cli@1.5.27" \
    NUPHOS_RUNTIME_PREINSTALL=antigravity-cli \
    OPENAB_RUNTIME_AUTH_COMMAND="node /opt/nuphos-runtime/antigravity-status-cli.mjs"

FROM common AS opencode
# OpenCode answers on its free models with no provider connected, so it is always signed in.
ENV OPENAB_AGENT_COMMAND="node /opt/acp-shim.mjs opencode" \
    OPENAB_AGENT_AUTH_COMMAND="opencode providers login" \
    OPENAB_RUNTIME_AUTH_COMMAND="echo true" \
    OPENAB_ADAPTER_VERSION="opencode@1.18.35" \
    NUPHOS_RUNTIME_PREINSTALL=opencode

# Hermes Agent speaks ACP itself too, but ships no binaries and its PyPI package is stale:
# the tagged source installs from its own uv.lock, on the only Python it supports (3.14),
# with the uv build Hermes's own installer pins. On-demand installs stay off: they build
# a second environment, without ACP, and every later start moves to it. So a provider's
# SDK comes in here: Anthropic, and the others that speak its API, need `anthropic`.
FROM common AS hermes
# The sign-in's provider list, regenerated from the pinned Hermes below and compared.
COPY hermes-providers.py /tmp/hermes-providers.py
ARG HERMES_VERSION=0.23.1
ARG HERMES_SHA256=52a8eb321f368576034f40595491abf9646b60c3861eee0cf45f610e5faa9bb6
ARG UV_VERSION=0.13.5
RUN arch=$(uname -m) \
 && case "$arch" in \
      x86_64) uv_sha256=f68d291c75783122dad58ab77def0e13f3233f358731db5d6d7e8715603b928f ;; \
      aarch64) uv_sha256=4bb69cf95ed13f23713bb7bc09f241896ea0c75b7c557e615a20604b82f9c403 ;; \
      *) echo "unsupported architecture $arch" >&2; exit 1 ;; \
    esac \
 && cd /tmp \
 && curl -fsSL --retry 8 -o uv.tar.gz \
      "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${arch}-unknown-linux-gnu.tar.gz" \
 && echo "${uv_sha256}  uv.tar.gz" | sha256sum -c - \
 && tar -xzf uv.tar.gz --strip-components=1 "uv-${arch}-unknown-linux-gnu/uv" \
 && curl -fsSL --retry 8 -o hermes.tar.gz \
      "https://github.com/NousResearch/hermes-agent/archive/refs/tags/v${HERMES_VERSION}.tar.gz" \
 && echo "${HERMES_SHA256}  hermes.tar.gz" | sha256sum -c - \
 && install -d -m 755 /opt/hermes \
 && tar -xzf hermes.tar.gz --strip-components=1 -C /opt/hermes \
 && rm -rf /opt/hermes/tests /opt/hermes/website /opt/hermes/contributors \
 && cd /opt/hermes \
 && UV_NO_CONFIG=1 UV_CACHE_DIR=/tmp/uv-cache UV_PYTHON_INSTALL_DIR=/opt/hermes-python \
      UV_PROJECT_ENVIRONMENT=/opt/hermes/.venv \
      /tmp/uv sync --frozen --no-dev --extra acp --extra anthropic --python 3.14.8 --compile-bytecode \
 && rm -rf /tmp/uv /tmp/uv.tar.gz /tmp/hermes.tar.gz /tmp/uv-cache \
 && chmod -R a+rX /opt/hermes /opt/hermes-python \
 && ln -s /opt/hermes/.venv/bin/hermes /usr/local/bin/hermes \
 && HERMES_HOME=/tmp/hermes-check HERMES_DISABLE_LAZY_INSTALLS=1 hermes acp --check \
 && HERMES_HOME=/tmp/hermes-check HERMES_DISABLE_LAZY_INSTALLS=1 \
      /opt/hermes/.venv/bin/python -I /tmp/hermes-providers.py > /tmp/hermes-providers.json \
 && node -e 'const { readFileSync: r } = require("node:fs"); require("node:assert").deepStrictEqual(JSON.parse(r(process.argv[1])), JSON.parse(r(process.argv[2])), "hermes-providers.json is stale: regenerate it with hermes-providers.py")' \
      /tmp/hermes-providers.json /opt/nuphos-runtime/hermes-providers.json \
 && rm -rf /tmp/hermes-check /tmp/hermes-providers.py /tmp/hermes-providers.json
ENV OPENAB_AGENT_COMMAND="node /opt/acp-shim.mjs hermes" \
    OPENAB_AGENT_AUTH_COMMAND="hermes auth add" \
    OPENAB_ADAPTER_VERSION="hermes@0.23.1" \
    HERMES_DISABLE_LAZY_INSTALLS=1

# DeepSeek Harness (MIT, npm) needs Node 24, so this stage alone carries it beside the
# image's Node 22, which every other process keeps using. `dsh` runs on Node 24.
FROM node:24-trixie-slim AS node24
FROM common AS dsh
ARG DSH_VERSION=0.2.2-rc.1
COPY --from=node24 /usr/local/bin/node /opt/nuphos-node24/bin/node
COPY --from=node24 /usr/local/lib/node_modules/npm /opt/nuphos-node24/lib/node_modules/npm
RUN PATH="/opt/nuphos-node24/bin:${PATH}" \
    node /opt/nuphos-node24/lib/node_modules/npm/bin/npm-cli.js install \
      --prefix /opt/nuphos-dsh --omit=dev --no-audit --no-fund "@deepseek-ai/dsh@${DSH_VERSION}" \
 && rm -rf /opt/nuphos-node24/lib/node_modules/npm /root/.npm \
 && printf '#!/bin/sh\nexec /opt/nuphos-node24/bin/node /opt/nuphos-dsh/node_modules/@deepseek-ai/dsh/lib/bin.js "$@"\n' \
      > /usr/local/bin/dsh \
 && chmod 755 /usr/local/bin/dsh \
 && chmod -R a+rX /opt/nuphos-node24 /opt/nuphos-dsh \
 && test "$(dsh --version)" = "${DSH_VERSION}"
ENV OPENAB_AGENT_COMMAND="node /opt/acp-shim.mjs dsh" \
    OPENAB_ADAPTER_VERSION="dsh@${DSH_VERSION}" \
    DSH_HOME=/home/node/.dsh

FROM ${RUNTIME_PROVIDER}
ARG RUNTIME_PROVIDER

COPY --from=openab /usr/local/bin/openab /usr/local/bin/openab

# The `nuphos agent` host from that CLI release. A container given NUPHOS_JOIN_TOKEN runs
# it instead of openab and joins Nuphos as a computer, like any other (runtime-start.sh).
ARG NUPHOS_AGENT_VERSION=0.45.2
RUN arch=$(case "$(dpkg --print-architecture)" in amd64) echo x64 ;; *) dpkg --print-architecture ;; esac) \
 && asset="nuphos-agent-linux-${arch}.tar.gz" \
 && base="https://github.com/nuphos/nuphos/releases/download/cli-v${NUPHOS_AGENT_VERSION}" \
 && cd /tmp \
 && curl -fsSLO "${base}/${asset}" && curl -fsSLO "${base}/${asset}.sha256" \
 && sha256sum -c "${asset}.sha256" \
 && install -d -m 755 /opt/nuphos-agent \
 && tar -xzf "${asset}" -C /opt/nuphos-agent \
 && rm -f "${asset}" "${asset}.sha256" \
 && chmod -R a+rX /opt/nuphos-agent
ENV NUPHOS_LOCAL_RUNTIME_DIR=/opt/nuphos-agent \
    NUPHOS_CLI_VERSION="${NUPHOS_AGENT_VERSION}"

# The openab commit the binary was built from, reported on ACP initialize.
ARG OPENAB_BUILD_SHA
ENV OPENAB_BUILD_SHA="${OPENAB_BUILD_SHA}" \
    HOME=/home/node

# What a Nuphos-provisioned pod has always set, which a self-hosted container had
# to rediscover by hand. None of them can move into config.toml — openab reads
# them only as environment.
#
# GATEWAY_ALLOWED_USERS is the gateway-wide L3 identity allowlist, not an ACP switch:
# openab defaults it to deny-all, and an ACP prompt arrives as sender `acp_client`, so
# without this entry the runtime accepts a session and then refuses its first prompt.
# An operator who also enables Discord, Slack or LINE must ADD their sender ids here
# rather than drop the line, or those platforms are denied instead.
#
# The runtime console serves `GET /`: a fresh volume opens a setup page, and each
# Nuphos team joins the runtime as a computer. The console
# keeps its state beside the tools on the home volume. Override with
# OPENAB_RUNTIME_CONSOLE=false and a password in OPENAB_ACP_AUTH_KEY.
ENV OPENAB_ACP_ENABLED=true \
    OPENAB_ACP_MCP_SERVERS=true \
    OPENAB_ACP_STREAMING=true \
    GATEWAY_ALLOWED_USERS=acp_client \
    OPENAB_RUNTIME_CONSOLE=true \
    OPENAB_RUNTIME_STATE_DIR=/home/node/.nuphos-runtime

# What `_openab/runtime/login` runs, and where the credential it produces lands. Empty
# unless the build supplies them, which makes the runtime report "cannot tell" rather
# than "signed out". The caller selects the pair — see the README.
ARG RUNTIME_LOGIN_COMMAND
ARG RUNTIME_AUTH_FILE
ENV OPENAB_RUNTIME_LOGIN_COMMAND="${RUNTIME_LOGIN_COMMAND}" \
    OPENAB_RUNTIME_AUTH_FILE="${RUNTIME_AUTH_FILE}"

# The one-shot commands `_openab/runtime/job` may run, as `name=argv`. The caller only
# names a job; it never supplies argv. `tools` feeds the runtime console's tool list.
# The timeout ceiling matches the backend's dashboard panel execution budget.
ENV OPENAB_RUNTIME_JOBS="panel=node --max-old-space-size=512 /opt/nuphos-runtime/panel-job.mjs;session-homes-v2=node --max-old-space-size=512 /opt/nuphos-runtime/panel-job.mjs;tools=node /opt/nuphos-runtime/tools/nuphos-tools.mjs list --json" \
    OPENAB_RUNTIME_JOB_MAX_TIMEOUT_MS=300000

# The volumes whose usage `_openab/runtime/state` reports to the operator.
ENV OPENAB_RUNTIME_DISK_PATHS=/home/node,/workspace

# Read by openab's `GET /` status page (see zeabur/openab#40): a human-readable
# runtime label and the image's own release version, so a self-hosted operator
# can sanity-check a fresh deploy in a browser with zero auth. The caller
# supplies the label; RUNTIME_VERSION defaults empty for a bare local build.
ARG RUNTIME_LABEL
ARG RUNTIME_VERSION
ENV OPENAB_RUNTIME_LABEL="${RUNTIME_LABEL}" \
    OPENAB_RUNTIME_VERSION="${RUNTIME_VERSION}"

# openab exits when the file its CMD names is missing, so the image carries one
# and a bare `docker run` needs no volume. A mount at /etc/openab/config.toml
# replaces this file; openab reads that single path and merges nothing.
COPY openab-config.claude-code.toml openab-config.codex.toml openab-config.grok.toml \
     openab-config.antigravity.toml openab-config.opencode.toml openab-config.hermes.toml \
     openab-config.dsh.toml /tmp/nuphos-config/
RUN install -d -m 755 /etc/openab \
 && install -m 644 "/tmp/nuphos-config/openab-config.${RUNTIME_PROVIDER}.toml" \
      /etc/openab/config.toml \
 && rm -rf /tmp/nuphos-config

# `node` cannot create a directory at the root, and a self-hosted container has
# nothing mounted here. A volume at this path replaces it.
RUN install -d -o node -g node -m 755 /workspace

COPY --chmod=755 runtime-start.sh /usr/local/bin/nuphos-runtime-start
WORKDIR /home/node
# A joined container runs the agent host, which starts openab only once it has an agent.
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD pgrep -x openab || pgrep -f '[h]ost.mjs' || exit 1
# In the entrypoint so a replaced command still runs it.
ENTRYPOINT ["tini", "--", "/usr/local/bin/nuphos-runtime-start"]
CMD ["openab", "run", "-c", "/etc/openab/config.toml"]

USER node
RUN test -x /opt/nuphos-runtime \
 && test -r /opt/nuphos-runtime/mcp-http-bridge.mjs \
 && test -r /opt/nuphos-runtime/runtime-guard.sh \
 && test -r /opt/nuphos-runtime/codex-login.mjs \
 && test -r /opt/nuphos-runtime/claude-login.mjs \
 && test -r /opt/nuphos-runtime/grok-login.mjs \
 && test -r /opt/nuphos-runtime/antigravity-login.mjs \
 && test -r /opt/nuphos-runtime/antigravity-status.mjs \
 && test -r /opt/nuphos-runtime/antigravity-status-cli.mjs \
 && test -r /opt/nuphos-runtime/opencode-login.mjs \
 && test -r /opt/nuphos-runtime/hermes-login.mjs \
 && test -r /opt/nuphos-runtime/hermes-providers.json \
 && test -r /opt/nuphos-runtime/dsh-auth.mjs \
 && test -r /opt/nuphos-runtime/dsh-login.mjs \
 && test -r /opt/nuphos-runtime/dsh-sign-in.mjs \
 && test -r /opt/nuphos-runtime/panel-job.mjs \
 && test -r /opt/nuphos-agent/host.mjs \
 && test -r /etc/openab/config.toml \
 && test -x /usr/local/bin/nuphos-runtime-start \
 && test -w /workspace \
 && openab --version \
 && command -v "${OPENAB_AGENT_COMMAND%% *}" \
 # Loading them resolves what they import, so a module left out of a COPY above fails the
 # build instead of the first turn. Both only act when started as the program.
 && node --input-type=module -e "await import('/opt/acp-shim.mjs'); await import('/opt/nuphos-runtime/dsh-login.mjs')"
