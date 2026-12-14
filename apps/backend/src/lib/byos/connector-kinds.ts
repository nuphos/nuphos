// A leaf module: the team API's denial messages read it without loading routers.

export type CloudConnectorProvider =
  'aws' | 'gcp' | 'azure' | 'tencent' | 'aliyun' | 'volcengine' | 'huawei'

export type ConnectorKind = CloudConnectorProvider | 'betterstack' | 'uptime-kuma' | 'mcp-servers'

/** Each kind manage_connector handles, by the team API collection it is served at. */
export const CONNECTOR_KIND_COLLECTIONS: Record<ConnectorKind, string> = {
  aws: 'aws-accounts',
  gcp: 'gcp-projects',
  azure: 'azure-accounts',
  tencent: 'tencent-accounts',
  aliyun: 'aliyun-accounts',
  volcengine: 'volcengine-accounts',
  huawei: 'huawei-accounts',
  betterstack: 'betterstack-integrations',
  'uptime-kuma': 'uptime-kuma-instances',
  'mcp-servers': 'mcp-servers',
}
