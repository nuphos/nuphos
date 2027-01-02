import { api } from '../../../api'
import { parseAtlasError } from '../../../api/errors'
import { openInApp } from '../../../app/workspace/openInApp'
import { t } from '../../../i18n'
import { toast } from '../../ui/toast'

/**
 * Teams whose recordings the backend last refused for want of a subscription. A take for
 * one of them asks again before it starts, since a teammate may have subscribed since.
 */
const unsubscribed = new Set<string>()

/** The backend refused this team's recording earlier in this app session. */
export function needsVoiceSubscription(teamId: string): boolean {
  return unsubscribed.has(teamId)
}

/** The backend would refuse the team's recordings: it has no subscription. */
export function markVoiceUnsubscribed(teamId: string) {
  unsubscribed.add(teamId)
}

/**
 * Asks the backend whether the team's recordings would be transcribed. Any answer but a
 * missing subscription lets the take go, and the backend decides then.
 */
export async function voiceAllowed(teamId: string): Promise<boolean> {
  try {
    await api.voiceAccess(teamId)
  } catch (err) {
    if (isSubscriptionRequired(err)) {
      unsubscribed.add(teamId)

      return false
    }
  }
  unsubscribed.delete(teamId)

  return true
}

/** The backend refused a recording because the team has no subscription. */
export function isSubscriptionRequired(err: unknown): boolean {
  return parseAtlasError(err).code === 'subscription_required'
}

/**
 * Says voice input needs a subscription, as a notice: nothing failed. An administrator
 * gets Subscribe, opening the team's Billing settings; anyone else can't subscribe
 * there, so they are told whom to ask.
 */
export function voiceSubscriptionToast(teamId: string, canSubscribe: boolean) {
  if (!canSubscribe) {
    toast.info(t('Voice input needs a subscription'), t('Ask a team administrator to subscribe.'))

    return
  }
  toast.info(
    t('Voice input needs a subscription'),
    t("Your team doesn't have a subscription yet."),
    {
      action: {
        label: t('Subscribe'),
        onClick: () => openInApp(`/teams/${encodeURIComponent(teamId)}/settings/billing`),
      },
    },
  )
}
