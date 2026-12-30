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
