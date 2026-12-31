import type { AddIntegrationKey } from '../AddIntegrationModal'
import type { ConnectorInfoProvider } from '../ConnectorInfoView'

export type BindProvider =
  | 'aws'
  | 'gcp'
  | 'cloudflare'
  | 'linode'
  | 'hetzner'
  | 'betterstack'
  | 'uptime-kuma'
  | 'tailscale'
  | 'zeabur'
  | 'vanta'
  | 'secureframe'
  | 'notion'
  | 'upstash'
  | 'resend'
  | 'instabox'
  | 'tencent'
  | 'aliyun'
  | 'volcengine'
  | 'huawei'
  | 'azure'

// Connectors that open their own bind dialog. Everything else in
// `AddIntegrationKey` goes to BindAccountDialog, and `BindProvider` must stay
// exactly that remainder — tsc enforces it at the `setBindProvider` call.
export const BIND_DIALOG_KEYS = [
  'github',
  'gitlab',
  'linear',
  'jira',
  'sentry',
  'posthog',
  'plaud',
  'monid',
  'google-meet',
  'asana',
  'trello',
  'figma',
  'supabase',
  'vercel',
  'canva',
  'grafana',
  'sonarqube',
  'onprem-k8s',
  'slack',
  'discord',
  'lark',
  'whatsapp',
  'mcp',
] as const

export type BindDialogKey = (typeof BIND_DIALOG_KEYS)[number]
export const BIND_DIALOG_KEY_SET = new Set<string>(BIND_DIALOG_KEYS)

export function isBindDialogKey(key: AddIntegrationKey): key is BindDialogKey {
  return BIND_DIALOG_KEY_SET.has(key)
}

export type IntegrationPlatformRow = {
  key: string
  provider:
    | BindProvider
    | 'github'
    | 'gitlab'
    | 'linear'
    | 'jira'
    | 'asana'
    | 'trello'
    | 'figma'
    | 'supabase'
    | 'vercel'
    | 'canva'
    | 'sentry'
    | 'posthog'
    | 'plaud'
    | 'monid'
    | 'google-meet'
    | 'grafana'
    | 'sonarqube'
    | 'discord'
    | 'slack'
    | 'lark'
    | 'onprem-k8s'
    | 'mcp'
  account: string
  principal: string
  status: string
  // Optional: rows for read-only providers with no per-connection detail view
  // (Vanta, Secureframe) omit this and open the provider's list instead.
  onAction?: () => void
  /** Set when the connection is bound but cannot work until someone acts, e.g. "Reconnect required". */
  attention?: string
  /** The attention is a used-up allowance, which nobody can act on: it waits for the reset. */
  limitReached?: boolean
  onDelete?: () => Promise<void>
}

export type OpenConnectorInfo = (detail: {
  provider: ConnectorInfoProvider
  connectorId: string
  name: string
}) => void

export function awsRoleName(roleArn: string): string {
  return roleArn.split('/').pop() || roleArn
}
