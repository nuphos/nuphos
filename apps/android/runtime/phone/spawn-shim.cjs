// Loaded with NODE_OPTIONS=--require into every Node process of a non-Codex agent on Android.
// Android lets the app execute only files in its native library directory, so CLIs that ship as
// scripts, musl or glibc binaries live in app data and run through a loader that is a jniLib.
// NUPHOS_EXEC_MAP maps the path an adapter spawns to the argv that actually runs it.
'use strict'
const cp = require('node:child_process')
const fs = require('node:fs')
let map = {}
try {
  map = JSON.parse(process.env.NUPHOS_EXEC_MAP || '{}')
} catch {}
const glibcNode = (() => {
  try {
    return JSON.parse(process.env.NUPHOS_GLIBC_NODE || 'null')
  } catch {
    return null
  }
})()
const underGlibc = Boolean(glibcNode && process.execPath === glibcNode[0])
const nodeExec = process.env.NUPHOS_NODE || process.execPath

function shebang(file) {
  try {
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(128)
    const n = fs.readSync(fd, buf, 0, 128, 0)
    fs.closeSync(fd)
    const line = buf.subarray(0, n).toString('utf8').split('\n')[0]
    return line.startsWith('#!') ? line.slice(2).trim() : ''
  } catch {
    return ''
  }
}
function prefixFor(file) {
  if (typeof file !== 'string') return null
  if (map[file]) return map[file]
  if (underGlibc && file === process.execPath) return glibcNode
  if (!file.startsWith('/data/')) return null
  if (/\.(c|m)?js$/.test(file)) return [nodeExec, file]
  const bang = shebang(file)
  if (/\bnode\b/.test(bang)) return [nodeExec, file]
  if (/\b(ba|da|z)?sh\b/.test(bang)) return ['/system/bin/sh', file]
  return null
}
// The runtime's sign-in wrappers (`<agent>-login.mjs`) start the CLI with a minimal environment
// (HOME, PATH, TERM). On Android that drops what every process here needs to run at all: the
// bundled libraries, CA roots, a writable TMPDIR, this shim, and the loopback proxy the static and
// musl CLIs need for DNS. Put back the ones the child was not given; never override a value it has.
const CARRY = [
  'LD_LIBRARY_PATH',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'NODE_OPTIONS',
  'TMPDIR',
  'NUPHOS_NODE',
  'NUPHOS_EXEC_MAP',
  'NUPHOS_GLIBC_NODE',
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
]
function carry(options) {
  if (!options || !Array.isArray(options.envPairs)) return
  const have = new Set(options.envPairs.map((pair) => String(pair).split('=', 1)[0]))
  for (const key of CARRY)
    if (!have.has(key) && process.env[key]) options.envPairs.push(key + '=' + process.env[key])
}
// Pi's account sign-in (pi-login.mjs) runs `pi auth login` inside `script -qfec '<command>'`,
// which only gives Pi a terminal. Android has no `script`: run the command itself and have this
// shim, loaded into it, report stdin and stdout as a terminal. Pi then prints its sign-in page and
// reads the pasted code from the pipe as it would from the terminal.
const hasScript = (process.env.PATH || '')
  .split(':')
  .some((dir) => dir && fs.existsSync(dir + '/script'))
function unscript(options) {
  if (hasScript || !options || options.file !== 'script' || !Array.isArray(options.args)) return
  const at = options.args.indexOf('-qfec')
  if (at < 0 || typeof options.args[at + 1] !== 'string') return
  const words = [...options.args[at + 1].matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) =>
    m[1].replaceAll("'\\''", "'"),
  )
  if (!words.length) return
  options.file = words[0]
  options.args = words
  if (Array.isArray(options.envPairs)) options.envPairs.push('NUPHOS_FAKE_TTY=1')
}
if (process.env.NUPHOS_FAKE_TTY === '1') {
  delete process.env.NUPHOS_FAKE_TTY
  process.stdin.isTTY = true
  process.stdout.isTTY = true
  process.stdin.setRawMode = function () {
    return this
  }
}
function rewrite(options) {
  carry(options)
  unscript(options)
  if (!options || typeof options.file !== 'string') return
  const prefix = prefixFor(options.file)
  if (!prefix) return
  const rest = Array.isArray(options.args) ? options.args.slice(1) : []
  options.file = prefix[0]
  options.args = [...prefix, ...rest]
}
const proto = cp.ChildProcess.prototype
const spawn = proto.spawn
proto.spawn = function (options) {
  rewrite(options)
  return spawn.call(this, options)
}
try {
  const sync = process.binding('spawn_sync')
  const run = sync.spawn
  sync.spawn = function (options) {
    rewrite(options)
    return run.call(this, options)
  }
} catch {}

// glibc reads DNS servers from /etc/resolv.conf, which Android does not have.
if (underGlibc && !fs.existsSync('/etc/resolv.conf')) {
  const dns = require('node:dns')
  const net = require('node:net')
  const resolver = new dns.Resolver()
  resolver.setServers((process.env.NUPHOS_DNS_SERVERS || '1.1.1.1,8.8.8.8').split(','))
  const original = dns.lookup
  dns.lookup = function (host, options, callback) {
    if (typeof options === 'function') {
      callback = options
      options = {}
    }
    if (typeof options === 'number') options = { family: options }
    options = options || {}
    if (!host || net.isIP(host) || host === 'localhost')
      return original.call(dns, host, options, callback)
    const want =
      options.family === 6 || options.family === 'IPv6'
        ? [6]
        : options.family === 4 || options.family === 'IPv4'
          ? [4]
          : [4, 6]
    const found = []
    let pending = want.length
    let lastError
    for (const family of want) {
      resolver[family === 4 ? 'resolve4' : 'resolve6'](host, (error, addresses) => {
        if (error) lastError = error
        else for (const address of addresses) found.push({ address, family })
        if (--pending) return
        found.sort((a, b) => a.family - b.family)
        if (!found.length)
          return callback(
            lastError ||
              Object.assign(new Error('getaddrinfo ENOTFOUND ' + host), {
                code: 'ENOTFOUND',
                hostname: host,
              }),
          )
        if (options.all) callback(null, found)
        else callback(null, found[0].address, found[0].family)
      })
    }
  }
}
