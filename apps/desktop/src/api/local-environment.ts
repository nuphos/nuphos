/** A server or desktop app this computer found inside a conversation's folder. */
export type LocalEnvironmentReport = {
  key: string
  sessionId: string
  source: 'detected' | 'config'
  kind: 'server' | 'app'
  name: string
  url: string
  port: number
  state: 'running'
  detail: string
  startedAt: string
}
