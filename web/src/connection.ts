import type { Model } from './menu/types.ts'

// Pages hosts the app. Only the local MiSTer serves device data and controls.
const origin = import.meta.env?.MODE === 'pages'
  ? import.meta.env.VITE_MISTER_ORIGIN || 'https://mister-playroom.duckdns.org'
  : ''
const root = origin + (import.meta.env?.BASE_URL ?? '/classic-mini/')
export const assetRoot = root + 'mini/'

// A healthy WebSocket can outlive a stalled HTTP request or image decoder.
export async function bounded<T>(task: Promise<T>, ms = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error('Menu asset timed out')), ms)
  })
  try {
    return await Promise.race([task, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export function socketUrl() {
  const endpoint = new URL(root + 'ws', document.baseURI)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  endpoint.searchParams.set('region', '1')
  return endpoint
}

type SocketHandlers = {
  waitingForMode: () => Model | undefined
  receive: (message: string) => void
  lost: () => void
}

// Model heartbeats and metadata can keep arriving even if the initial
// snapshot is incomplete. Only a mode or a new screen ends that wait.
function refreshesTimeout(message: string, waitingFor?: Model) {
  if (!waitingFor) return true
  if (!message.includes(' ')) return message !== waitingFor
  return /^(menu|playing|launching) /.test(message)
}

export class MisterConnection {
  private socket?: WebSocket
  private watchdog?: number

  get ready() {
    return this.socket?.readyState === WebSocket.OPEN
  }

  open({ waitingForMode, receive, lost }: SocketHandlers) {
    this.close()
    const socket = new WebSocket(socketUrl())
    this.socket = socket

    const onLost = () => {
      if (this.socket !== socket) return
      this.close()
      lost()
    }
    this.watchdog = window.setTimeout(onLost, 5000)
    socket.onclose = socket.onerror = onLost
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket || typeof data !== 'string') return
      if (refreshesTimeout(data, waitingForMode())) {
        window.clearTimeout(this.watchdog)
        this.watchdog = window.setTimeout(onLost, 6500)
      }
      receive(data)
    }
  }

  send = (message: string) => {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    try {
      socket.send(message)
      return true
    } catch {
      // The connection can close between the state check and send.
      return false
    }
  }

  close() {
    window.clearTimeout(this.watchdog)
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }
}
