import {
  aliyunAccountPathSchema,
  aliyunClustersResponseSchema,
  aliyunCredentialsSchema,
  aliyunEcsResponseSchema,
  aliyunSwasResponseSchema,
  huaweiAccountPathSchema,
  huaweiCredentialsSchema,
  tencentAccountPathSchema,
  tencentClustersResponseSchema,
  tencentCredentialsSchema,
  volcengineAccountPathSchema,
  volcengineClustersResponseSchema,
  volcengineCredentialsSchema,
  volcengineEcsResponseSchema,
} from './cn-provider-schemas'
import {
  hetznerAccountPathSchema,
  linodeAccountPathSchema,
  tailscaleClientPathSchema,
  teamPathSchema,
} from './paths'
import {
  hetznerAccountsResponseSchema,
  hetznerCredentialsSchema,
  hetznerServersResponseSchema,
  linodeAccountsResponseSchema,
  linodeInstancesResponseSchema,
  lkeClustersResponseSchema,
  tailscaleClientsResponseSchema,
  tailscaleDevicesResponseSchema,
} from './provider-schemas'

import type { ApiOperations } from '../registry'

export const infraCredentialOperations = {
  'teams.linodeAccounts.list': {
    tags: ['Linode accounts'],
    summary: 'List bound Linode accounts',
    description:
      'List Linode accounts connected to a Nuphos team without returning raw Linode tokens.',
    auth: 'bearer',
    pathSchema: teamPathSchema,
    responseSchema: linodeAccountsResponseSchema,
  },
  'teams.linodeInstances.list': {
    tags: ['Linode accounts'],
    summary: 'List Linode instances',
    description:
      'List Linode instances for a bound Linode account through Nuphos, without exposing the underlying Linode token.',
    auth: 'bearer',
    pathSchema: linodeAccountPathSchema,
    responseSchema: linodeInstancesResponseSchema,
  },
  'teams.linodeLkeClusters.list': {
    tags: ['Linode accounts'],
    summary: 'List LKE clusters',
    description:
      'List Linode Kubernetes Engine clusters for a bound Linode account through Nuphos.',
    auth: 'bearer',
    pathSchema: linodeAccountPathSchema,
    responseSchema: lkeClustersResponseSchema,
  },
  'teams.hetznerAccounts.list': {
    tags: ['Hetzner accounts'],
    summary: 'List bound Hetzner accounts',
    description:
      'List Hetzner Cloud accounts connected to a Nuphos team without returning raw Hetzner API tokens.',
    auth: 'bearer',
    pathSchema: teamPathSchema,
    responseSchema: hetznerAccountsResponseSchema,
  },
  'teams.hetznerCredentials.get': {
    tags: ['Hetzner accounts'],
    summary: 'Fetch Hetzner credentials',
    description:
      'Return the Hetzner Cloud API token for an account bound to the team (used by the hcloud CLI in agent sandboxes).',
    auth: 'bearer',
    pathSchema: hetznerAccountPathSchema,
    responseSchema: hetznerCredentialsSchema,
  },
  'teams.hetznerServers.list': {
    tags: ['Hetzner accounts'],
    summary: 'List Hetzner servers',
    description:
      'List Hetzner Cloud servers for a bound Hetzner account through Nuphos, without exposing the underlying Hetzner API token.',
    auth: 'bearer',
    pathSchema: hetznerAccountPathSchema,
    responseSchema: hetznerServersResponseSchema,
  },
  'teams.tailscaleClients.list': {
    tags: ['Tailscale clients'],
    summary: 'List bound Tailscale OAuth clients',
    description:
      'List Tailscale OAuth clients connected to a Nuphos team without returning raw client secrets.',
    auth: 'bearer',
    pathSchema: teamPathSchema,
    responseSchema: tailscaleClientsResponseSchema,
  },
  'teams.tailscaleDevices.list': {
    tags: ['Tailscale clients'],
    summary: 'List Tailscale devices',
    description: 'List devices in the tailnet associated with a bound Tailscale OAuth client.',
    auth: 'bearer',
    pathSchema: tailscaleClientPathSchema,
    responseSchema: tailscaleDevicesResponseSchema,
  },
  'teams.tencentCredentials.get': {
    tags: ['Tencent accounts'],
    summary: 'Fetch Tencent credentials',
    description:
      'Return short-lived Tencent STS credentials (assumed-role secretId/secretKey + token) for a Tencent account bound to the team (used by tccli in agent sandboxes).',
    auth: 'bearer',
    pathSchema: tencentAccountPathSchema,
    responseSchema: tencentCredentialsSchema,
  },
  'teams.tencentClusters.list': {
    tags: ['Tencent accounts'],
    summary: 'List TKE clusters',
    description:
      'List Tencent Kubernetes Engine clusters for a bound Tencent account through Nuphos.',
    auth: 'bearer',
    pathSchema: tencentAccountPathSchema,
    responseSchema: tencentClustersResponseSchema,
  },
  'teams.aliyunCredentials.get': {
    tags: ['Alibaba Cloud accounts'],
    summary: 'Fetch Alibaba Cloud credentials',
    description:
      'Return short-lived Alibaba Cloud STS credentials (assumed-role AccessKeyId/AccessKeySecret + securityToken) for an account bound to the team (used by the aliyun CLI in agent sandboxes).',
    auth: 'bearer',
    pathSchema: aliyunAccountPathSchema,
    responseSchema: aliyunCredentialsSchema,
  },
  'teams.aliyunClusters.list': {
    tags: ['Alibaba Cloud accounts'],
    summary: 'List ACK clusters',
    description:
      'List Alibaba Cloud Container Service (ACK) clusters for a bound Alibaba Cloud account through Nuphos.',
    auth: 'bearer',
    pathSchema: aliyunAccountPathSchema,
    responseSchema: aliyunClustersResponseSchema,
  },
  'teams.aliyunEcsInstances.list': {
    tags: ['Alibaba Cloud accounts'],
    summary: 'List ECS instances',
    description:
      'List Alibaba Cloud ECS instances for a bound Alibaba Cloud account through Nuphos.',
    auth: 'bearer',
    pathSchema: aliyunAccountPathSchema,
    responseSchema: aliyunEcsResponseSchema,
  },
  'teams.aliyunSwasInstances.list': {
    tags: ['Alibaba Cloud accounts'],
    summary: 'List Simple Application Server instances',
    description:
      'List Alibaba Cloud Simple Application Server (SWAS) instances for a bound Alibaba Cloud account through Nuphos.',
    auth: 'bearer',
    pathSchema: aliyunAccountPathSchema,
    responseSchema: aliyunSwasResponseSchema,
  },
  'teams.volcengineCredentials.get': {
    tags: ['Volcengine accounts'],
    summary: 'Get Volcengine credentials',
    description:
      "Return the team's own Volcengine IAM AccessKeyId/SecretAccessKey for a bound Volcengine account (for the ve CLI in the agent sandbox).",
    auth: 'bearer',
    pathSchema: volcengineAccountPathSchema,
    responseSchema: volcengineCredentialsSchema,
  },
  'teams.volcengineClusters.list': {
    tags: ['Volcengine accounts'],
    summary: 'List VKE clusters',
    description:
      'List Volcengine Kubernetes Engine (VKE) clusters for a bound Volcengine account through Nuphos.',
    auth: 'bearer',
    pathSchema: volcengineAccountPathSchema,
    responseSchema: volcengineClustersResponseSchema,
  },
  'teams.volcengineEcsInstances.list': {
    tags: ['Volcengine accounts'],
    summary: 'List ECS instances',
    description: 'List Volcengine ECS instances for a bound Volcengine account through Nuphos.',
    auth: 'bearer',
    pathSchema: volcengineAccountPathSchema,
    responseSchema: volcengineEcsResponseSchema,
  },
  'teams.huaweiCredentials.get': {
    tags: ['Huawei Cloud accounts'],
    summary: 'Get Huawei Cloud credentials',
    description:
      "Return short-lived federated AK/SK + security token for a bound Huawei Cloud account (for the huawei skill's hw-api.py signer and Huawei's SDKs).",
    auth: 'bearer',
    pathSchema: huaweiAccountPathSchema,
    responseSchema: huaweiCredentialsSchema,
  },
} as const satisfies ApiOperations
