/** Quoted for the command line cmd.exe hands the CLI, where `\"` is a quote of its own. */
const quoted = (value) => `"${value.replaceAll('"', '\\"')}"`

/**
 * How to launch a CLI. Node refuses to spawn a `.cmd` without a shell (EINVAL), and that
 * shell is cmd.exe, which gets the command pasted into its command line exactly as given
 * — so a path such as `C:\Program Files\DSH\dsh.cmd` is split at its spaces and the CLI is
 * reported as not installed (#5250). Quoting is the whole fix, for the arguments too,
 * since some of them are paths under a home or a temporary directory.
 *
 * Lives here, beside the runtime's own launches, because the desktop app and the agent
 * image both launch these CLIs and only an `.mjs` module can be imported by both.
 *
 * For the paths and flags this runtime builds itself, not for anything a user or a remote
 * caller supplies: a quoted argument still goes through cmd.exe, which expands `%VAR%` and
 * reads a backslash before the closing quote as escaping it.
 *
 * Only Windows has cmd.exe: elsewhere a `.cmd` is a program like any other, and a shell
 * there would read these quotes by other rules.
 */
export function cmdShell(file, args = [], platform = process.platform) {
  if (platform !== 'win32' || !file.endsWith('.cmd')) return { file, args, shell: false }

  return { file: quoted(file), args: args.map(quoted), shell: true }
}
