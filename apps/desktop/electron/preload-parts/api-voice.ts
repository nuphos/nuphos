import { ipcRenderer } from 'electron'

export const voiceApi = {
  voiceTranscribe: (
    teamId: string,
    file: { filename: string; bytes: Uint8Array; contentType?: string },
    prompt?: string,
  ) => ipcRenderer.invoke('voice:transcribe', teamId, file, prompt),
  voiceAccess: (teamId: string) => ipcRenderer.invoke('voice:access', teamId),
  voiceCallStart: (teamId: string, sessionId: string) =>
    ipcRenderer.invoke('voice:callStart', teamId, sessionId),
  voiceCallRenew: (teamId: string, callId: string) =>
    ipcRenderer.invoke('voice:callRenew', teamId, callId),
  voiceCallEnd: (teamId: string, callId: string, usage?: Record<string, number>) =>
    ipcRenderer.invoke('voice:callEnd', teamId, callId, usage),
  voiceUsage: (teamId: string) => ipcRenderer.invoke('voice:usage', teamId),
}
