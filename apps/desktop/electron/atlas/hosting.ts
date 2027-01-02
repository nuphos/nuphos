import { call } from './client'
import { fetchKubeconfig } from './clusters'

export type LinodeInstance = {
  id: number
  label: string
  region: string
  type: string
  status: string
  ipv4: string[]
  ipv6: string | null
  created: string | null
}

export type HetznerServer = {
  id: number
  name: string
  status: string
  serverType: string
  location: string
  ipv4: string | null
  ipv6: string | null
  created: string | null
}

export type LkeCluster = {
  id: number
  label: string
  region: string
  k8s_version: string
  status: string
  created: string | null
}

export async function listLinodeInstances(
  teamId: string,
  accountId: string,
): Promise<LinodeInstance[]> {
  const data = await call<{ instances: LinodeInstance[] }>(
    'GET',
    `/teams/${teamId}/linode-accounts/${accountId}/instances`,
  )

  return data.instances ?? []
}

export async function listHetznerServers(
  teamId: string,
  accountId: string,
): Promise<HetznerServer[]> {
  const data = await call<{ servers: HetznerServer[] }>(
    'GET',
    `/teams/${teamId}/hetzner-accounts/${accountId}/servers`,
  )

  return data.servers ?? []
}

export async function listLkeClusters(teamId: string, accountId: string): Promise<LkeCluster[]> {
  const data = await call<{ clusters: LkeCluster[] }>(
    'GET',
    `/teams/${teamId}/linode-accounts/${accountId}/lke-clusters`,
  )

  return data.clusters ?? []
}

export async function getLinodeLkeKubeconfig(
  teamId: string,
  accountId: string,
  clusterId: number,
): Promise<string> {
  const route = `/teams/${teamId}/linode-accounts/${accountId}/lke-clusters/${String(clusterId)}/kubeconfig`

  return (await fetchKubeconfig(route)).yaml
}
