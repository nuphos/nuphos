import { useMemo } from 'react'

import { useCurrentUser } from '../../../hooks/useCurrentUser'

import { useSignInRequest } from './signInAsks'
import { signInHoldNotice } from './signInHold'

import type { Tab } from './model'

export function useSignInHold(tab: Tab | null | undefined) {
  const viewerId = useCurrentUser()?.id
  const ask = useSignInRequest(tab?.sessionId ?? '', tab?.signInRequest)

  return useMemo(() => signInHoldNotice(ask, viewerId, tab), [ask, viewerId, tab])
}
