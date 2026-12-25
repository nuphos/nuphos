# Sourced by every non-interactive bash through BASH_ENV (set in the runtime
# ConfigMap). Not executable on its own.

# The conversation token in the spawn-time env expires; OpenAB rewrites the
# current one into OPENAB_CREDENTIALS_DIR on every turn and deletes a revoked
# one, so a missing file must unset the stale value. Nested shells re-read it
# too.
if [ -n "${OPENAB_CREDENTIALS_DIR:-}" ]; then
  for nuphos_credential in NUPHOS_TOKEN NUPHOS_PLAN_API_TOKEN; do
    nuphos_credential_value=
    if [ -r "$OPENAB_CREDENTIALS_DIR/$nuphos_credential" ]; then
      IFS= read -r nuphos_credential_value <"$OPENAB_CREDENTIALS_DIR/$nuphos_credential" || true
    fi
    if [ -n "$nuphos_credential_value" ]; then
      export "$nuphos_credential=$nuphos_credential_value"
    else
      unset "$nuphos_credential"
    fi
  done
  unset nuphos_credential nuphos_credential_value
fi

# Git Bash on a Windows computer: `python3` is often only the Microsoft Store alias, which exits 49
# without running anything, and Python prints in the ANSI code page unless told to use UTF-8.
if [[ "$OSTYPE" == msys* || "$OSTYPE" == cygwin* ]]; then
  export PYTHONUTF8=1
  python3() {
    local python
    for python in python3 python 'py -3'; do
      if command $python -c 'import sys; sys.exit(sys.version_info[0] != 3)' </dev/null >/dev/null 2>&1; then
        command $python "$@"
        return
      fi
    done
    echo 'python3: no working Python 3 found. Install it from python.org and try again.' >&2
    return 127
  }
  export -f python3
fi
