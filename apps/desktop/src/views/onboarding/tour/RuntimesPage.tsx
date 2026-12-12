import clsx from 'clsx'
import { motion, useReducedMotion } from 'framer-motion'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '../../../components/ui/button'
import { useLocalRuntimeState } from '../../../hooks/useLocalRuntimeState'
import { t } from '../../../i18n'
import { isMac, isWindows } from '../../../lib/platform'
import { useScannedRuntimes } from '../setup/runtimeScan'

import { ArrivingBox } from './ArrivingBox'
import { botRuntimes } from './botRuntimes'
import { BotSwitch } from './BotSwitch'
import { BoxGiftModal } from './BoxGiftModal'
import { ComputerCard } from './ComputerCard'
import { Crossfade } from './Crossfade'
import { RuntimeGroups, RuntimeTiles } from './LocalRuntimes'
import { FLIGHT, installedRuntimes, runtimeStatuses } from './runtimeStatuses'
import { useSequence } from './sequence'
import { TourLayout } from './TourLayout'
import './RuntimesPage.css'

import type { DeskModel } from '../../settings/boxDeskModel'
import type { CSSProperties } from 'react'

/**
 * This computer as the Computers page draws it: a Mac as the silver box, and anything else as a
 * laptop, platinum on Windows, so it never looks like the black Box beside it.
 */
const THIS_COMPUTER: DeskModel = isMac
  ? { form: 'box', brand: 'apple' }
  : { form: 'laptop', brand: isWindows ? 'windows' : 'other' }

/** Fades the list's edges that have more rows past them. */
function scrollFade({ above, below }: { above: boolean; below: boolean }): CSSProperties {
  if (!above && !below) return {}
  const mask = `linear-gradient(to bottom, ${above ? 'transparent, black 36px' : 'black'}, ${
    below ? 'black calc(100% - 36px), transparent' : 'black'
  })`

  return { maskImage: mask, WebkitMaskImage: mask }
}

/** The list's top margin (mt-5), part of the space the machines move into. */
const LIST_GAP = 20

/** The beat between the Box landing and Frida showing up. */
const SEAT_BEAT = 250

/**
 * Right after what Bots are: what a runtime is, and that it runs on a computer. This
 * computer shows as the Computers page shows it, the runtimes it has in its card, and under it one list of every
 * runtime by state: ready, needing sign-in, or not installed yet. Next offers the computer
 * from Nuphos; claiming it moves the Box beside this one, for show only. From then on the
 * runtimes go at once, so the Box never flies over them, and it lands beside this computer in
 * the middle of the space the list held. Next then moves on.
 */
export function RuntimesPage({
  boxAvailable,
  onNext,
}: {
  boxAvailable: boolean
  onNext: () => void
}) {
  const reduce = useReducedMotion() ?? false
  const state = useLocalRuntimeState()
  const scanned = useScannedRuntimes(Boolean(state?.detectionDisabled))
  const statuses = runtimeStatuses(state, scanned)
  const [offer, setOffer] = useState(false)
  // Where the dialog showed the Box, once claimed: the page's Box starts its flight there.
  const [claim, setClaimed] = useState<DOMRect | null>(null)
  const claimed = boxAvailable ? claim : null
  const [landed, setLanded] = useState(false)
  // A beat after both machines stand still side by side, Frida shows up between them.
  const [seated, setSeated] = useState(false)
  // Once it has landed the page says what the two machines are for; Next waits for that.
  const [introduced, setIntroduced] = useState(false)
  // A Bot starts work on this computer, then moves to the Box; Next shows once she has answered there.
  const [demoDone, setDemoDone] = useState(false)
  const [botOnBox, setBotOnBox] = useState(false)
  // How far the machines move down as the list goes: half the space it held.
  const [drop, setDrop] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  // Which edges of the list have more rows past them; those edges fade out instead of showing a
  // scrollbar.
  const [overflow, setOverflow] = useState({ above: false, below: false })
  const measureOverflow = useCallback(() => {
    const list = listRef.current

    if (!list) return
    const above = list.scrollTop > 1
    const below = list.scrollTop + list.clientHeight < list.scrollHeight - 1

    setOverflow((now) => (now.above === above && now.below === below ? now : { above, below }))
  }, [])

  useEffect(() => {
    const list = listRef.current

    if (!list) return
    const watch = new ResizeObserver(measureOverflow)

    // The list itself changes size with the window; what it holds, with its rows.
    watch.observe(list)
    if (list.firstElementChild) watch.observe(list.firstElementChild)

    return () => watch.disconnect()
  }, [measureOverflow])
  const { revealed } = useSequence(() => [
    // A beat before the page counts as shown.
    [1.6, () => null],
  ])

  let systemName = 'Linux'

  if (isMac) systemName = 'macOS'
  else if (isWindows) systemName = 'Windows'

  return (
    <TourLayout
      dot={1}
      title={
        <Crossfade
          swapped={boxAvailable && landed}
          from={t('Your Bots work with runtimes')}
          to={t('Your Bots have their own computers')}
          onDone={() => setIntroduced(true)}
        />
      }
      subtitle={
        <Crossfade
          swapped={boxAvailable && landed}
          from={t(
            'A runtime is the AI tool a Bot works with, like Claude Code or Codex. Here’s what this computer has.',
          )}
          to={
            boxAvailable &&
            t(
              'A free computer from us, or your own Mac or PC. The free one keeps working when your laptop is closed.',
            )
          }
        />
      }
      revealed={revealed && (!claimed || (introduced && demoDone))}
      actions={
        <>
          {/* Offers the Box until it's claimed, waits while it flies over, then moves on. */}
          <Button
            onClick={() => {
              if (!boxAvailable || claimed) {
                onNext()
              } else {
                setOffer(true)
              }
            }}
          >
            {t('Next')}
          </Button>
          {boxAvailable && (
            <BoxGiftModal
              open={offer}
              onClaim={(from) => {
                setDrop(((listRef.current?.offsetHeight ?? 0) + LIST_GAP) / 2)
                setClaimed(from)
                setOffer(false)
              }}
            />
          )}
        </>
      }
      art={
        <div
          className={clsx(
            'tour-runtimes flex flex-col items-center',
            claimed && 'is-settled',
            landed && (botOnBox ? 'is-bot-on-box' : 'is-bot-on-mac'),
          )}
          style={{ '--drop': `${drop}px` } as CSSProperties}
        >
          {/* Machines alone count toward the center; the gap leaves room for the Mac's card. */}
          <div className="tour-machines relative -mt-12 flex justify-center gap-[100px]">
            {/* Steps aside as the Box arrives, so the two stand together in the middle. */}
            <motion.div layout="position" transition={reduce ? { duration: 0 } : FLIGHT}>
              <ComputerCard
                model={THIS_COMPUTER}
                name={isMac ? t('This Mac') : t('This computer')}
                status={t('Online')}
                detail={systemName}
              >
                <RuntimeTiles statuses={statuses} />
              </ComputerCard>
            </motion.div>
            {claimed && (
              <ArrivingBox
                from={claimed}
                onLanded={() => {
                  setLanded(true)
                  window.setTimeout(() => setSeated(true), reduce ? 0 : SEAT_BEAT)
                }}
              />
            )}
            {boxAvailable && seated && (
              <BotSwitch
                here={isMac ? t('This Mac') : t('This computer')}
                runtimes={botRuntimes(installedRuntimes(statuses))}
                onDone={() => setDemoDone(true)}
                onSide={setBotOnBox}
              />
            )}
          </div>
          {/* Every runtime in one list, by state. Once gone, it still holds its space, so nothing
              below moves. */}
          <div
            ref={listRef}
            className="tour-runtime-list relative mt-5 max-h-[max(12rem,calc(100vh-600px))] w-[480px] overflow-y-auto rounded-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={scrollFade(overflow)}
            onScroll={measureOverflow}
            inert={Boolean(claimed)}
          >
            <RuntimeGroups statuses={statuses} />
          </div>
        </div>
      }
    />
  )
}
