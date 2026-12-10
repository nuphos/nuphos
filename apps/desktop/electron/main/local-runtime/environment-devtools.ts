/** Whether `port` answers as a Chrome DevTools endpoint. Opening one shows a
 *  debugger, not the app, so detection never offers it as a link. */
export async function probeDevTools(port: number, parent?: AbortSignal): Promise<boolean> {
  const timeout = AbortSignal.timeout(1000)
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout

  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/json/version`, { signal })

    if (!response.ok) return false
    const text = (await response.text()).slice(0, 64 * 1024)
    const body = JSON.parse(text) as {
      'Protocol-Version'?: unknown
      webSocketDebuggerUrl?: unknown
    }

    return (
      typeof body['Protocol-Version'] === 'string' &&
      body['Protocol-Version'] !== '' &&
      typeof body.webSocketDebuggerUrl === 'string' &&
      body.webSocketDebuggerUrl !== ''
    )
  } catch {
    return false
  }
}
