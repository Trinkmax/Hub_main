/**
 * El puente entre la ventana y el proceso principal: la ventana no tiene Node, solo `window.hub`.
 * Cada función es un pedido por un canal con nombre fijo (`CHANNELS`); el proceso principal valida lo
 * que llega con zod antes de hacer nada.
 */
import { contextBridge, type IpcRendererEvent, ipcRenderer } from 'electron'
import {
  CHANNELS,
  type HubApi,
  SCAN_EVENT,
  type ScanProgress,
  STATE_EVENT,
  type UiState,
} from '../shared/api'

const api: Record<string, unknown> = {}
for (const channel of CHANNELS) {
  api[channel] = (payload?: unknown) => ipcRenderer.invoke(`hub:${channel}`, payload)
}

api.onState = (listener: (state: UiState) => void) => {
  const handler = (_event: IpcRendererEvent, state: UiState) => listener(state)
  ipcRenderer.on(STATE_EVENT, handler)
  return () => ipcRenderer.off(STATE_EVENT, handler)
}

api.onScanProgress = (listener: (progress: ScanProgress) => void) => {
  const handler = (_event: IpcRendererEvent, progress: ScanProgress) => listener(progress)
  ipcRenderer.on(SCAN_EVENT, handler)
  return () => ipcRenderer.off(SCAN_EVENT, handler)
}

contextBridge.exposeInMainWorld('hub', api as HubApi)
