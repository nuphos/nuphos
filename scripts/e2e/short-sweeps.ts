// A backend under test need not wait a whole minute for a sweep: with E2E_SWEEP_MS set, the two
// minute timers below, told apart by the file that sets them, wait that long instead. The sweeps
// themselves, and every other timer, are as in production.
const ms = Number(process.env.E2E_SWEEP_MS)

if (ms) {
  for (const [name, file] of [
    ['setInterval', 'box-free-sweep'],
    ['setTimeout', 'conversation-auto-archive'],
  ] as const) {
    const real = globalThis[name]

    globalThis[name] = ((handler: () => void, delay?: number) =>
      real(
        handler,
        delay === 60_000 && new Error('caller').stack?.includes(file) ? ms : delay,
      )) as typeof real
  }
}
