import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'
import { mcpConnectionCheckQuery } from '../../lib/query/mcp-servers'

import type { McpConnectionFailure, TeamMcpServer } from '../../types/mcp-servers'

/** The connection check that follows saving a static-header server. `server` is null until there is
 *  one. A passing check closes the dialog, and so does one that could not run, as on a backend
 *  without the route: the server is saved either way. */
export function useMcpConnectionCheck(
  teamId: string,
  server: TeamMcpServer | null,
  open: boolean,
  onDone: () => void,
): McpConnectionFailure | undefined {
  const enabled = open && server !== null
  const { data, isError } = useQuery(
    { ...mcpConnectionCheckQuery(teamId, server), enabled },
    queryClient,
  )
  const passed = data?.ok === true

  useEffect(() => {
    if (!enabled || !(passed || isError)) return
    toast.success(t('MCP server saved'), passed ? t('The connection works.') : undefined)
    onDone()
  }, [enabled, passed, isError, onDone])

  return data && !data.ok ? data : undefined
}
