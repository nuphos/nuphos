#!/bin/sh
# The image's entrypoint. Prepares what a self-hosted container cannot be handed by a
# provisioner, then becomes the command it was given — openab, by default.
set -eu

# Log the largest processes, and the conversation each belongs to, while the
# container's anonymous memory is above three quarters of its limit, so a
# kernel OOM kill can be traced to the session that caused it. Reads only;
# checks every 30 s and reports at most once a minute. Polls its parent every
# second so it exits, and releases stdout, as soon as the runtime does.
memory_watch() {
  set +e
  max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null)
  case $max in '' | max | *[!0-9]*) return 0 ;; esac
  parent=$$ tick=0
  while sleep 1 && kill -0 "$parent" 2>/dev/null; do
    tick=$((tick + 1))
    [ "$tick" -ge 30 ] || continue
    tick=0
    anon=$(awk '$1 == "anon" { print $2 }' /sys/fs/cgroup/memory.stat 2>/dev/null)
    [ "${anon:-0}" -ge $((max / 4 * 3)) ] || continue
    printf 'memory-watch: anon %s MiB of %s MiB; largest processes:\n' $((anon >> 20)) $((max >> 20))
    ps -eo pid=,rss=,comm= --sort=-rss | head -n 5 | while read -r pid rss comm; do
      # A tool's conversation is the agent-sessions/<id> on its claude ancestor.
      session=- p=$pid
      while [ "${p:-0}" -gt 1 ]; do
        id=$(tr '\0' '\n' <"/proc/$p/cmdline" 2>/dev/null | grep -o 'agent-sessions/[0-9a-f-]*' | head -n 1)
        [ -n "$id" ] && { session=${id#agent-sessions/}; break; }
        p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
      done
      printf 'memory-watch:   pid=%s rss=%sMiB comm=%s session=%s\n' "$pid" $((rss >> 10)) "$comm" "$session"
    done
    tick=-30
  done
}
memory_watch &

# A container handed a join token runs as a computer, like any other: the Nuphos CLI
# host joins with the token once, keeps the credential it gets on the home volume, dials
# out to Nuphos and runs the agent itself, so nothing below applies. A saved credential
# wins over the token on every later start. Without a token the runtime starts as before.
agent_home=${NUPHOS_AGENT_HOME:-${HOME:-}/.local/share/nuphos/agent}
if [ -n "${NUPHOS_JOIN_TOKEN:-}" ]; then
  export NUPHOS_AGENT_HOME="$agent_home"
  # The host's memory protection measures this container's own limit. Without one (or on
  # cgroup v1) it reads the whole machine, so there it starts off. A setting the owner saved
  # in Computer settings always has `stopDocker` and stays; a file without it came from here.
  saved="$agent_home/memory-protection.json"
  limit=$(cat /sys/fs/cgroup/memory.max 2>/dev/null) || limit=
  case $limit in '' | *[!0-9]*) limit= ;; esac
  if [ -n "$limit" ] && [ $((limit >> 10)) -lt "$(awk '$1 == "MemTotal:" { print $2 }' /proc/meminfo)" ]; then
    grep -qs '"stopDocker"' "$saved" || rm -f "$saved" \
      || echo "Could not remove the saved memory protection default; memory protection stays off." >&2
  elif [ ! -e "$saved" ]; then
    # A full or read-only volume must not keep the host from starting.
    { mkdir -p "$agent_home" && printf '{"enabled":false}\n' >"$saved.tmp" && mv "$saved.tmp" "$saved"; } || {
      rm -f "$saved.tmp" || true
      echo "Could not save the memory protection setting; starting with the host's default." >&2
    }
  fi
  exec node "${NUPHOS_LOCAL_RUNTIME_DIR:-/opt/nuphos-agent}/host.mjs"
fi
# A credential an earlier join left names a device that is gone, so a later join starts afresh.
rm -f "$agent_home/device-credential.json"

min_password_length=32

fail() {
  printf 'nuphos-runtime-start: %s\n' "$1" >&2
  exit 1
}

check_password() {
  [ "${#OPENAB_ACP_AUTH_KEY}" -ge "$min_password_length" ] \
    || fail "the runtime password from $1 is ${#OPENAB_ACP_AUTH_KEY} characters; it must be at least $min_password_length. \`openssl rand -hex 32\` makes one that fits."
}

# OPENAB_RUNTIME_AUTH_FILE may list several files, ':'-separated. `file#/json/pointer`
# names a value inside a file (an API key in Claude's settings): the file counts only with it.
auth_file_exists() {
  old_ifs=$IFS
  IFS=:
  for auth_file in ${OPENAB_RUNTIME_AUTH_FILE:-}; do
    file=${auth_file%%#*}
    if [ "$file" != "$auth_file" ]; then
      grep -qs "\"${auth_file##*/}\"" "$file" || continue
    fi
    if [ -n "$file" ] && [ -e "$file" ]; then
      IFS=$old_ifs
      return 0
    fi
  done
  IFS=$old_ifs
  return 1
}

generate_password() {
  key_dir=$(dirname "$key_file")
  # Besides the password itself, the traces an earlier boot leaves on this home. A
  # custom key file may sit in a directory the runtime does not own.
  had_identity=
  if { [ "$key_file" = "$default_key_file" ] && [ -d "$key_dir" ]; } \
    || auth_file_exists; then
    had_identity=1
  fi

  if [ ! -d "$key_dir" ]; then
    (umask 077 && mkdir -p "$key_dir") \
      || fail "cannot create $key_dir to store the runtime password; set OPENAB_ACP_AUTH_KEY or make it writable."
  fi
  OPENAB_ACP_AUTH_KEY=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
  tmp=$(umask 077 && mktemp "$key_dir/.auth-key.XXXXXX") \
    || fail "cannot write the runtime password to $key_dir."
  { printf '%s\n' "$OPENAB_ACP_AUTH_KEY" > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$key_file"; } \
    || { rm -f "$tmp"; fail "cannot write the runtime password to $key_file."; }

  if [ -n "$had_identity" ]; then
    printf 'WARNING: no runtime password was found at %s, but this home has run a runtime before. A new password was generated: update it in every Nuphos workspace this runtime is connected to.\n' "$key_file"
  fi
  printf 'Generated runtime password (stored in %s): %s — enter it in Nuphos when connecting this runtime. Unless %s is on a persistent volume, the password changes on every restart.\n' \
    "$key_file" "$OPENAB_ACP_AUTH_KEY" "$key_file"
}

enabled() {
  [ "${1:-}" = true ] || [ "${1:-}" = 1 ]
}

# One set in the environment wins. With the runtime console on, openab owns the home
# volume's credentials: it imports a password file left by an earlier version and
# otherwise serves a setup page, so nothing is generated unless
# NUPHOS_RUNTIME_AUTOGEN_PASSWORD asks for the old behaviour. With the console off, the
# runtime keeps its own password on the home volume, generated on first boot.
if enabled "${OPENAB_ACP_ENABLED:-}"; then
  default_key_file=/home/node/.nuphos-runtime/auth-key
  key_file=${OPENAB_ACP_AUTH_KEY_FILE:-$default_key_file}
  if [ -n "${OPENAB_ACP_AUTH_KEY:-}" ]; then
    check_password OPENAB_ACP_AUTH_KEY
    export OPENAB_ACP_AUTH_KEY
  elif enabled "${OPENAB_RUNTIME_CONSOLE:-}"; then
    export OPENAB_RUNTIME_LEGACY_KEY_FILE="$key_file"
    if [ -e "$key_file" ]; then
      OPENAB_ACP_AUTH_KEY=$(tr -d '\r\n' < "$key_file") \
        || fail "cannot read the runtime password from $key_file."
      check_password "$key_file"
      unset OPENAB_ACP_AUTH_KEY
    elif enabled "${NUPHOS_RUNTIME_AUTOGEN_PASSWORD:-}"; then
      generate_password
      unset OPENAB_ACP_AUTH_KEY
    else
      printf 'Open this runtime'"'"'s address in a browser to set its console password. Setup stays open for %s minutes after each start.\n' \
        "$(( ${OPENAB_RUNTIME_SETUP_WINDOW_SECS:-1800} / 60 ))"
    fi
  else
    if [ -e "$key_file" ]; then
      OPENAB_ACP_AUTH_KEY=$(tr -d '\r\n' < "$key_file") \
        || fail "cannot read the runtime password from $key_file."
      check_password "$key_file"
      printf 'Using the runtime password from %s.\n' "$key_file"
    else
      generate_password
    fi
    export OPENAB_ACP_AUTH_KEY
  fi
fi

# Derive the operator key from the password unless one was set. Must match
# `deriveRuntimeControlKey` in the Nuphos backend. A value equal to the password is
# replaced too, because openab discards an operator key equal to the transport key.
if [ -n "${OPENAB_ACP_AUTH_KEY:-}" ]; then
  if [ -z "${OPENAB_ACP_CONTROL_KEY:-}" ] || [ "$OPENAB_ACP_CONTROL_KEY" = "$OPENAB_ACP_AUTH_KEY" ]; then
    # The password reaches node through the environment, never argv, which is
    # readable by anything in the container through /proc.
    OPENAB_ACP_CONTROL_KEY=$(node -e '
      const { createHmac } = require("node:crypto");
      process.stdout.write(
        createHmac("sha256", process.env.OPENAB_ACP_AUTH_KEY)
          .update("nuphos-runtime-control-v1")
          .digest("hex"),
      );
    ')
    export OPENAB_ACP_CONTROL_KEY
  fi
fi

# A token in the environment outranks any stored login, so a sign-in would change
# nothing and the credential file says nothing about the account in use.
if [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
  export OPENAB_RUNTIME_LOGIN_COMMAND= OPENAB_RUNTIME_AUTH_FILE=
fi

# The workspace layout a provisioned pod's init container builds, so a self-hosted
# runtime's skills land where each agent reads them. Idempotent, and never fatal: a
# workspace that is not writable still lets the runtime chat.
workspace=${NUPHOS_RUNTIME_WORKSPACE:-/workspace}
if mkdir -p "$workspace/.claude" 2>/dev/null; then
  [ -e "$workspace/skills" ] || ln -s .claude/skills "$workspace/skills" 2>/dev/null || true
  # Codex reads its own path. A symlink rather than a second copy, because it
  # deduplicates skills by absolute path and two real copies would double every
  # entry's context cost.
  if mkdir -p "$workspace/.agents" 2>/dev/null; then
    [ -e "$workspace/.agents/skills" ] || ln -s ../.claude/skills "$workspace/.agents/skills" 2>/dev/null || true
  fi
fi

# Claude Code saves ~/.claude.json through a .claude.json.tmp.<pid>.<hex> file and leaves
# it behind when a signal ends the process mid-save, as stopping a session does. Nothing
# runs an agent yet, so every one here is orphaned; without this a home collects them.
rm -f "${CLAUDE_CONFIG_DIR:-${HOME:-/home/node}}"/.claude.json.tmp.* 2>/dev/null || true

# Grok Build, Antigravity and OpenCode install on first use (see the Dockerfile). Start that
# now, so the first conversation does not wait on a download; a session that comes
# sooner waits on the same per-tool lock.
if [ -n "${NUPHOS_RUNTIME_PREINSTALL:-}" ]; then
  # Progress stays quiet; a failure is logged, or a blocked download would surface
  # only later as a sign-in or chat that cannot start.
  (
    output=$(nuphos-tools install $NUPHOS_RUNTIME_PREINSTALL 2>&1) \
      || printf 'runtime-start: preinstalling %s failed; it is retried on first use: %s\n' \
        "$NUPHOS_RUNTIME_PREINSTALL" "$(printf '%s' "$output" | tail -n 3)" >&2
  ) &
fi

if [ "$#" -eq 0 ]; then
  set -- openab run -c /etc/openab/config.toml
fi
exec "$@"
