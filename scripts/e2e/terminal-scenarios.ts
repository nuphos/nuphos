// #3536: a Box runs the `nuphos agent` host, which has no terminal. The agent is not offered one
// there, and naming it says so instead of reporting the computer as disconnected.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { agentLog } from './agent-log.ts'
import { forgetComputer } from './computer-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { startSecondComputer } from './second-computer.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

/** One turn whose agent calls `name` with `args` on a conversation that selected `deviceId`. */
async function callOn(stack: Stack, deviceId: string, name: string, args: object) {
  const text = `Call it E2E_CALL ${name} ${JSON.stringify({ label: 'Call it', ...args })} E2E_DELIVERY:${randomUUID()}`
  const from = agentLog(stack).length
  let answer = ''

  void fetch(`${stack.apiUrl}/agent/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      id: randomUUID(),
      teamId: stack.teamId,
      permissionMode: 'bypass',
      credentialAccess: { deviceIds: [deviceId] },
      messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
    }),
  })
    .then(async (response) => response.text())
    .catch(() => undefined)
  await until(`${name} to answer`, async () => {
    const entry = agentLog(stack)
      .slice(from)
      .find((item) => item.event === 'called' && item.name === name)

    answer = entry ? JSON.stringify(entry.result) : ''

    return entry
  })

  return answer
}

function must(ok: boolean, message: string) {
  if (!ok) throw new Error(message)
}

/** The terminal's own box against the box that clips it, as the renderer lays them out. */
const measure = () => {
  const xterm = document.querySelector('.xterm')
  const clip = xterm?.closest('.overflow-hidden')

  if (!xterm || !clip) return
  const style = getComputedStyle(clip)
  const visible =
    clip.getBoundingClientRect().height -
    Number.parseFloat(style.paddingTop) -
    Number.parseFloat(style.paddingBottom)

  return {
    rows: xterm.querySelectorAll('.xterm-rows > div').length,
    height: xterm.getBoundingClientRect().height,
    visible,
  }
}

/** Mounts one terminal view from the app's own modules and sweeps the height of its pane. */
const sweep = async ({
  module,
  exportName,
  heights,
}: {
  module: string
  exportName: string
  heights: number[]
}) => {
  // The app runs off vite in dev, so its sources import by URL, and the react URL vite
  // rewrote into them is the instance already running the app.
  const depUrl = async (file: string, needle: string) => {
    const source = await (await fetch(file)).text()
    const url = [...source.matchAll(/from "([^"]+)"/g)]
      .map(([, href]) => href)
      .find((href) => href?.includes(needle))

    if (!url) throw new Error(`no ${needle} import left in ${file}`)

    return url
  }
  // A variable, not a literal: these are the renderer's own URLs, which tsc cannot resolve.
  const themeUrl = '/src/hooks/useTheme.ts'
  const react = await import(/* @vite-ignore */ await depUrl(themeUrl, '/react.js'))
  const client = await import(/* @vite-ignore */ await depUrl('/src/main.tsx', 'react-dom_client'))
  const { createElement } = react.createElement ? react : react.default
  const { createRoot } = client.createRoot ? client : client.default
  const { ThemeContext } = await import(/* @vite-ignore */ themeUrl)
  const view = (await import(/* @vite-ignore */ module))[exportName]
  // Fictional, and enough to render: an SSH session that reports itself connected, a pod
  // exec whose start never settles, so neither view reaches for a host that is not there.
  const props = {
    SshTerminalView: {
      sessionId: 'e2e-fit',
      title: 'SSH demo-api-1',
      subtitle: 'nuphos@203.0.113.10 (demo)',
      status: 'connected',
      error: null,
    },
    ExecTerminalView: { label: 'app', sessionKey: 'e2e-fit', start: () => new Promise(() => {}) },
  }[exportName]
  const pane = document.createElement('div')

  pane.style.cssText = 'position:fixed;left:0;top:0;width:900px;z-index:9999'
  document.body.append(pane)

  const root = createRoot(pane)
  const theme = { preference: 'light', resolved: 'light', setPreference: () => {} }

  root.render(createElement(ThemeContext.Provider, { value: theme }, createElement(view, props)))

  const cut: string[] = []

  try {
    for (const height of heights) {
      pane.style.height = `${String(height)}px`
      // The ResizeObserver refits a frame later, and xterm redraws after that.
      await new Promise((resolve) => setTimeout(resolve, 150))

      const xterm = pane.querySelector('.xterm')
      const clip = xterm?.closest('.overflow-hidden')

      if (!xterm || !clip) throw new Error(`${exportName} drew no terminal at ${String(height)} px`)
      const style = getComputedStyle(clip)
      const visible =
        clip.getBoundingClientRect().height -
        Number.parseFloat(style.paddingTop) -
        Number.parseFloat(style.paddingBottom)
      const box = xterm.getBoundingClientRect().height

      if (box > visible + 0.5)
        cut.push(
          `at ${String(height)} px, ${String(xterm.querySelectorAll('.xterm-rows > div').length)} rows over ${String(box)} px in ${String(visible)} px`,
        )
    }
  } finally {
    root.unmount()
    pane.remove()
  }

  return cut
}

export const terminalScenarios: Scenario[] = [
  {
    name: 'a computer running `nuphos agent` is not offered a terminal, and naming it says why',
    run: async (_page, stack) => {
      const computer = await startSecondComputer(stack, 'E2E terminal-less box')
      const { deviceId } = computer

      try {
        const ran = await callOn(stack, deviceId, 'local_exec', { command: 'echo exec-ok' })

        must(ran.includes('exec-ok'), `local_exec to run there, got ${ran}`)
        const offered = await callOn(stack, deviceId, 'local_terminal', { action: 'open' })

        must(
          offered.includes('No selected device can open a terminal'),
          `no terminal to be offered, got ${offered}`,
        )
        const named = await callOn(stack, deviceId, 'local_terminal', {
          action: 'open',
          device: deviceId,
        })

        must(
          named.includes(`Device ${deviceId} cannot open a terminal`) &&
            !named.includes('disconnected'),
          `naming it to say it has no terminal, got ${named}`,
        )
      } finally {
        await computer.stop()
        forgetComputer(stack.mongoUri, deviceId)
      }
    },
  },
  {
    // #5499: FitAddon takes the row count from the computed height of the element xterm was
    // opened into, which under `border-box` still holds that element's own padding, so a padded
    // host bought a row that did not fit and `overflow-hidden` cut it off.
    name: 'the local terminal fits its pane at every window height, with no row cut off',
    run: async (page) => {
      await page.getByRole('button', { name: 'Open workspace panel' }).click()
      await page.getByPlaceholder('Search destinations or history').fill('Local terminal')
      await page.getByRole('option', { name: 'Local terminal' }).first().click()
      await until('the shell to draw its first row', async () => {
        const shape = await page.evaluate(measure)

        return shape && shape.rows > 0
      })
      // A prompt of its own, because the runner's hostname is nobody's business, and a
      // full screen, because that is what makes a cut row visible.
      await page.keyboard.type("PS1='nuphos@desktop:~$ '\n")
      await page.keyboard.type('clear && seq 1 200\n')
      await page.waitForTimeout(1_000)

      const cdp = await page.context().newCDPSession(page)
      const resizeTo = async (height: number) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        })
        // The ResizeObserver refits a frame later, and xterm redraws after that.
        await page.waitForTimeout(500)

        return page.evaluate(measure)
      }
      const cut: string[] = []

      try {
        // Twelve pane heights, a cell being 18 px tall: before the fix every one of them
        // bought a row too many and cut it by 8 to 24 px.
        for (let height = 700; height <= 722; height += 2) {
          const shape = await resizeTo(height)

          must(Boolean(shape), `the terminal to be on screen at a ${String(height)} px window`)
          if (shape && shape.height > shape.visible + 0.5)
            cut.push(
              `at ${String(height)} px, ${String(shape.rows)} rows over ${String(shape.height)} px in ${String(shape.visible)} px`,
            )
          // Shot after measuring, so it shows the clipping when this fails.
          if (height === 712)
            await page.screenshot({ path: join(artifacts, 'local-terminal-last-row.png') })
        }
      } finally {
        await cdp.send('Emulation.clearDeviceMetricsOverride')
        await cdp.detach()
      }
      must(cut.length === 0, `the terminal to fit its pane, but ${cut.join('; ')}`)
      // The last tab takes the panel with it, leaving the app as this scenario found it.
      await page.getByRole('button', { name: 'Close tab Local terminal' }).click()
      await page.getByRole('button', { name: 'Open workspace panel' }).waitFor()
    },
  },
  {
    // The same padded host in the views reached through a cluster or a cloud instance, which
    // this stack has neither of: mounting them from the app's own modules still runs the real
    // FitAddon against the real markup in the app's own renderer (#5509).
    name: 'the SSH and exec terminal views fit their pane at every pane height',
    run: async (page) => {
      const heights = [700, 704, 708, 712, 716, 720, 724]
      const cut: string[] = []

      for (const [module, exportName] of [
        ['/src/components/SshTerminalView.tsx', 'SshTerminalView'],
        ['/src/components/PodTerminalView.tsx', 'ExecTerminalView'],
      ]) {
        const over = await page.evaluate(sweep, { module, exportName, heights })

        if (over.length > 0)
          cut.push(
            `${exportName} clips at ${String(over.length)} of ${String(heights.length)} heights, ${over[0]}`,
          )
      }
      must(cut.length === 0, `every terminal view to fit its pane, but ${cut.join('; ')}`)
    },
  },
]
