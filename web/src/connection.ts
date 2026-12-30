// Pages hosts the app. Only the local MiSTer serves device data and controls.
const origin = import.meta.env?.MODE === 'pages'
  ? import.meta.env.VITE_MISTER_ORIGIN || 'https://mister-playroom.duckdns.org'
  : ''
const root = origin + (import.meta.env?.BASE_URL ?? '/classic-mini/')
export const assetRoot = root + 'mini/'

export function socketUrl() {
  const endpoint = new URL(root + 'ws', document.baseURI)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  endpoint.searchParams.set('region', '1')
  return endpoint
}
