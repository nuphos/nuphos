// Codex reads its configuration again while conversations are open: at a sign-in, a
// sign-out, or a change to its settings. It then keeps what `codex app-server` was
// started with, not what each thread was, so the folders are marked on both.

/** `-c` arguments that mark folders untrusted, as one table: a key may hold dots. */
export function nuphosTrustArgs(folders) {
  const projects = folders.map((dir) => `"${nuphosTomlText(dir)}"={trust_level="untrusted"}`)

  return ['-c', `projects={${projects.join(',')}}`]
}

// Anything but plain characters is written as its code point. On Windows the arguments
// go through cmd.exe, which would otherwise act on `%`, `&` and the like.
function nuphosTomlText(text) {
  return text.replaceAll(
    /[^\w ./-]/gu,
    (char) => `\\U${char.codePointAt(0).toString(16).padStart(8, '0')}`,
  )
}

/** The line cmd.exe gets: the CLI's path, then arguments from `nuphosTrustArgs`. */
export function nuphosAppServerLine(codexPath, args) {
  return [codexPath, 'app-server', ...args]
    .map((part) => (/^[\w-]+$/u.test(part) ? part : `"${part.replaceAll('"', '\\"')}"`))
    .join(' ')
}

/**
 * The adapter's one App Server, started with `folders` marked. Those marks can not change
 * while it runs, and a prewarmed adapter learns its folder from its first session, so
 * `nuphosCover` starts it again then. That is only possible before a thread is open.
 */
export function nuphosAppServer(start, folders) {
  const marked = new Set(folders)
  const registered = []
  // What the adapter set up before its first thread, for the next process.
  const setup = new Map()
  let threads = false
  let current = start(nuphosTrustArgs(folders))
  const register = (target, method, args) => {
    const entry = { target, method, args, active: target(current)[method](...args) }

    registered.push(entry)

    return {
      dispose: () => {
        registered.splice(registered.indexOf(entry), 1)
        entry.active?.dispose()
      },
    }
  }
  const onConnection =
    (method) =>
    (...args) =>
      register((server) => server.connection, method, args)
  const connection = {
    onRequest: onConnection('onRequest'),
    onNotification: onConnection('onNotification'),
    onUnhandledNotification: onConnection('onUnhandledNotification'),
    sendRequest: (method, ...params) => {
      if (/^thread\/(?:start|resume|fork)$/u.test(method)) threads = true
      if (method === 'initialize' || method === 'skills/extraRoots/set') setup.set(method, params)

      return current.connection.sendRequest(method, ...params)
    },
    nuphosCover: async (wanted) => {
      const missing = wanted.filter((dir) => !marked.has(dir))

      if (missing.length === 0) return
      if (threads)
        throw new Error('Codex is already working in another folder. Start a new conversation.')
      for (const dir of missing) marked.add(dir)
      const last = current

      current = start(nuphosTrustArgs([...marked]))
      for (const entry of registered)
        entry.active = entry.target(current)[entry.method](...entry.args)
      last.process.stdin.end()
      last.process.kill()
      await Promise.all(
        [...setup].map(([method, params]) => current.connection.sendRequest(method, ...params)),
      )
    },
  }

  return {
    connection,
    get process() {
      return current.process
    },
    onStderr: (push) => {
      register((server) => server.process.stderr, 'on', ['data', push])
    },
  }
}
