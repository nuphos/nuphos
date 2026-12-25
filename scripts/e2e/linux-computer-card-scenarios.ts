// #5321: a Linux computer that is not a Box, running `nuphos agent`. A desktop pool
// (Xvnc + open-computer-use, E2E_LINUX_POOL=1) or an X11 screen with x0vncserver
// (E2E_LINUX_SCREEN=1) gives the computer card a desktop; with neither it is refused.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

import { agentLog } from './agent-log.ts'
import { artifacts, until } from './processes.ts'
import { fixtureBundle, startSecondComputer } from './second-computer.ts'
import { newTaskOn } from './tunnel-scenarios.ts'
import { newTask, pickAgent, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Locator, Page } from 'playwright-core'

const LABEL = 'E2E Linux server'
const QUESTION = 'Sign in to the example dashboard'
const POOL = process.env.E2E_LINUX_POOL === '1'
const SCREEN_MODE = process.env.E2E_LINUX_SCREEN === '1' ? 'screen' : 'none'
// A directory with a `chromium` in it: the computer then sends its desktop over WebRTC (#7476).
const CHROMIUM = process.env.E2E_CHROMIUM_DIR
const MODE = POOL ? 'pool' : SCREEN_MODE
const shot = (name: string) => join(artifacts, `linux-card-${MODE}-${name}.png`)

async function painted(page: Page) {
  return page.evaluate((question) => {
    const canvas = [
      ...document.querySelectorAll(`[data-decision-question="${question}"] canvas`),
    ].find((each) => each instanceof HTMLCanvasElement && each.width > 0 && each.clientWidth)

    return canvas instanceof HTMLCanvasElement
  }, QUESTION)
}

/** Runs xdotool on the desktop pool's Xvnc, whose pointer shows what input reached the computer. */
function xdotool(...args: string[]): string {
  const xvnc = execFileSync('pgrep', ['-a', 'Xvnc']).toString()

  return execFileSync('xdotool', args, {
    env: {
      ...process.env,
      DISPLAY: /Xvnc (:\d+)/u.exec(xvnc)?.[1],
      XAUTHORITY: /-auth (\S+)/u.exec(xvnc)?.[1],
    },
  }).toString()
}

function pointerOnComputer(): { x: number; y: number } {
  const [, x, y] = /x:(\d+) y:(\d+)/u.exec(xdotool('getmouselocation')) ?? []

  return { x: Number(x), y: Number(y) }
}

function parkPointer(at: { x: number; y: number }) {
  xdotool('mousemove', String(at.x), String(at.y))
}

/** The card's picture over WebRTC (#7476): live once the video plays, with input going back by it. */
async function rtcLive(page: Page) {
  return page.evaluate((question) => {
    const video = document.querySelector(`[data-decision-question="${question}"] video`)

    return (
      video instanceof HTMLVideoElement &&
      video.videoWidth > 0 &&
      getComputedStyle(video).visibility !== 'hidden' &&
      getComputedStyle(video).display !== 'none'
    )
  }, QUESTION)
}

/** Moves the pointer to the middle of the picture and returns where it is on the computer. */
async function pointAtPicture(page: Page, card: Locator) {
  const box = await card.locator('video').boundingBox()

  if (!box) throw new Error('No picture to point at')
  parkPointer({ x: 5, y: 5 })
  await page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2 - 20)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
  await page.waitForTimeout(1500)

  return pointerOnComputer()
}

async function rtcIceDiagnostics(page: Page) {
  return page.evaluate((question) => {
    const video = document.querySelector(`[data-decision-question="${question}"] video`)

    if (!(video instanceof HTMLVideoElement) || !video.dataset.rtcIcePath) return null

    return {
      path: video.dataset.rtcIcePath,
      localType: video.dataset.rtcLocalCandidateType ?? null,
      remoteType: video.dataset.rtcRemoteCandidateType ?? null,
      relayProtocol: video.dataset.rtcRelayProtocol ?? null,
      rttMs: video.dataset.rtcRttMs ? Number(video.dataset.rtcRttMs) : null,
    }
  }, QUESTION)
}

async function rtcChecks(page: Page, card: Locator) {
  await until('the picture to come over WebRTC', () => rtcLive(page), 60_000)
  await until('the WebRTC ICE path', () => rtcIceDiagnostics(page), 5_000).catch(() => null)

  // Not holding: the pointer over the picture reaches nothing.
  const idle = await pointAtPicture(page, card)

  if (idle.x !== 5 || idle.y !== 5)
    throw new Error(`Input reached the computer unheld: ${JSON.stringify(idle)}`)
  await card.getByRole('button', { name: 'Take over' }).click()
  await page.getByText('You’re in control').waitFor()
  const held = await pointAtPicture(page, card)
  // The first input refreshes the RTT, which may be missing when playback starts.
  const icePath = await rtcIceDiagnostics(page)

  console.log(`WebRTC ICE path: ${JSON.stringify(icePath)}`)
  console.log(`WebRTC pointer while holding: ${JSON.stringify(held)}`)
  if (Math.abs(held.x - 5) < 20 && Math.abs(held.y - 5) < 20)
    throw new Error('The pointer did not reach the computer while held')
  await page.screenshot({ path: join(artifacts, 'linux-card-rtc-holding.png') })
  // Losing the peer once it is live leaves the desktop on noVNC, and hands the hold back.
  execFileSync('pkill', ['-f', 'user-data-dir=.*/rtc/'])
  await until('the picture to go back to noVNC', async () => !(await rtcLive(page)), 30_000)
  await until('noVNC to show the desktop', () => painted(page), 60_000)
  await page.screenshot({ path: join(artifacts, 'linux-card-rtc-fell-back.png') })
}

export const linuxComputerCardScenarios: Scenario[] = [
  {
    name: {
      pool: 'a Linux computer with a desktop pool hands its desktop over with a computer card',
      screen: 'a Linux computer on X11 hands its own screen over with a computer card',
      none: 'a Linux computer with no desktop or screen to share cannot hand a computer card over',
    }[MODE],
    expected: /\/runtime-desktop\/[^"]+","status":404/u,
    run: async (page, stack) => {
      const computer = await startSecondComputer(stack, LABEL, {
        runtimeDir: fixtureBundle(stack, 'linux-card'),
        env: CHROMIUM ? { PATH: `${CHROMIUM}:${process.env.PATH ?? ''}` } : {},
      })

      try {
        await newTaskOn(page, LABEL)
        const call = {
          label: 'Ask',
          category: 'computer',
          question: QUESTION,
          body: 'The site wants a sign-in only you can do.',
        }

        await send(
          page,
          `Ask it E2E_CALL request_user_decision ${JSON.stringify(call)} E2E_DELIVERY:linux-card`,
        )
        await page.getByText('ACK E2E_DELIVERY:linux-card').waitFor({ timeout: 60_000 })
        const log = agentLog(stack)
        const opened = log.findLast((entry) => entry.event === 'session')
        const result = JSON.stringify(
          log.findLast((entry) => entry.name === 'request_user_decision')?.result,
        )

        console.log(
          `told no screen: ${opened?.noScreen}; computer card result: ${result.slice(0, 600)}`,
        )
        // The agent is told up front whether a computer card can work here (#5326).
        if (opened?.noScreen !== (MODE === 'none'))
          throw new Error(`Expected noScreen ${MODE === 'none'}, got ${opened?.noScreen}`)
        if (MODE === 'none') {
          if (!result.includes('no desktop to hand over'))
            throw new Error('Expected the no-desktop refusal')
          await page.screenshot({ path: shot('refused') })

          return
        }
        const card = page.locator(`[data-decision-question="${QUESTION}"]:visible`)

        // With WebRTC the video may take over before noVNC has painted.
        await until(
          'the card to show the desktop live',
          async () => (await painted(page)) || (await rtcLive(page)),
          120_000,
        )
        await card.getByText('Live', { exact: true }).waitFor({ timeout: 60_000 })
        await page.waitForTimeout(3000)
        await card.screenshot({ path: shot('1-live') })
        if (MODE === 'pool' && CHROMIUM) await rtcChecks(page, card)
        else {
          // No Chromium for the computer to send a picture from: it stays on noVNC.
          await page.waitForTimeout(8000)
          if (await rtcLive(page)) throw new Error('A computer with no Chromium sent a picture')
          await card.getByRole('button', { name: 'Take over' }).click()
          await page.getByText('You’re in control').waitFor()
        }
        await page.waitForTimeout(2000)
        await page.screenshot({ path: shot('2-in-control') })
        await page.getByRole('button', { name: 'I’m done' }).first().click()
        await page.getByText(/I.m done \(handed back after \S+\)/u).waitFor({ timeout: 30_000 })
        await page.screenshot({ path: shot('3-handed-back') })
        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
      } finally {
        await computer.stop()
      }
    },
  },
]
