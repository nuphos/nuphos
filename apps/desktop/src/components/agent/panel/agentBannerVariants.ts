import {
  Ban,
  CircleAlert,
  Coins,
  HardDrive,
  KeyRound,
  Pause,
  RefreshCw,
  WifiOff,
} from 'lucide-react'

import { t } from '../../../i18n'

import { reachabilityCopy } from './agentBannerCopy'
import { creditTone } from './creditNotice'
import { runtimeGoneText } from './runtimeControlSignOut'

import type { BannerCopy, BannerFixes } from './agentBannerCopy'
import type { AgentFix } from './agentRowFix'
import type { RuntimeControl } from './RuntimeSelector'
import type { ComputerNotice } from './useComputerNotice'

/** How each state of the agent's computer looks on the composer's top edge. */
export const BANNER = {
  signIn: {
    Icon: KeyRound,
    icon: 'text-status-attention',
    border: 'border-status-attention/35',
    tint: 'bg-status-attention/10',
  },
  offline: { Icon: WifiOff, icon: 'text-error', border: 'border-error/35', tint: 'bg-error/10' },
  gone: { Icon: Ban, icon: 'text-error', border: 'border-error/35', tint: 'bg-error/10' },
  // A Bot's last reply failed: it may still take the next message, so it warns, not blocks.
  failed: {
    Icon: CircleAlert,
    icon: 'text-warning',
    border: 'border-warning/35',
    tint: 'bg-warning/10',
  },
  disk: {
    Icon: HardDrive,
    icon: 'text-warning',
    border: 'border-warning/35',
    tint: 'bg-warning/10',
  },
  // A Box's free model credit: used up fails every reply on the free model, low fails none yet.
  creditOut: { Icon: Coins, icon: 'text-error', border: 'border-error/35', tint: 'bg-error/10' },
  creditLow: {
    Icon: Coins,
    icon: 'text-warning',
    border: 'border-warning/35',
    tint: 'bg-warning/10',
  },
  outdated: {
    Icon: RefreshCw,
    icon: 'text-warning',
    border: 'border-warning/35',
    tint: 'bg-warning/10',
  },
  // A paused Box takes the message: nothing is wrong and nothing to press, so this is the
  // quietest the banner gets.
  paused: {
    Icon: Pause,
    icon: 'text-tertiary',
    border: 'border-line-control',
    tint: 'bg-state-hover',
  },
} as const

export type BannerKind = keyof typeof BANNER

/** A state's look. Nearly spent credit is red like its own bar by then, though not used up. */
export function bannerLook(kind: BannerKind, notice: ComputerNotice | null) {
  const nearlySpent =
    kind === 'creditLow' && notice?.kind === 'creditLow' && creditTone(notice) === 'danger'

  return BANNER[nearlySpent ? 'creditOut' : kind]
}

/**
 * Said about the agent itself: it cannot take a message, or (`failed`) its last reply failed.
 * The other kinds only say something about its computer.
 */
export type BlockedKind = Exclude<BannerKind, ComputerNotice['kind']>

export function bannerCopy(
  reachability: BlockedKind,
  control: RuntimeControl,
  fix: AgentFix | undefined,
  fixes: BannerFixes,
  onSwitchAgent?: () => void,
): BannerCopy {
  // Its words and fix come with the notice (#7045).
  if (reachability === 'failed')
    return { text: control.offlineAgent?.text ?? '', action: control.offlineAgent?.action ?? null }
  if (reachability === 'gone')
    return {
      text: runtimeGoneText(control),
      // Moving needs the conversation's manager; anyone else just reads why.
      action:
        onSwitchAgent && control.onSelect
          ? { label: t('Switch runtime'), run: onSwitchAgent }
          : null,
    }

  return reachabilityCopy(reachability, control, fix, fixes, onSwitchAgent)
}
