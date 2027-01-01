import type { Slots, SuspendPoint } from './menu/suspend.ts'

export const gameCode = /^CLV-P-[A-Z0-9]{5}$/

// A dash explicitly clears the previous state. Malformed packets leave it intact.
export function parseDisk(message: string) {
  if (message === 'disk -') return null
  const match = /^disk (CLV-P-H[A-Z]{3}J) ([1-9][0-9]*) ([AB])$/.exec(message)
  if (!match) return
  const [, code, pid, side] = match
  if (side === 'A' || side === 'B') return { code, pid, side } as const
}

export function parseMasks(payload: string): Record<string, number> | undefined {
  let values: unknown
  try { values = JSON.parse(payload) } catch { return }
  if (!values || typeof values !== 'object' || Array.isArray(values)) return
  const masks: Record<string, number> = {}
  for (const [code, mask] of Object.entries(values)) {
    if (!gameCode.test(code) || !Number.isInteger(mask) || mask < 0 || mask > 255) return
    masks[code] = mask
  }
  return masks
}

const validTime = (seconds: number) => Number.isSafeInteger(seconds) && seconds >= 0
const validImage = (value: string) => value === '-' ||
  (typeof value === 'string' && value.length % 4 === 0 && /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value))

// Loading a thumbnail is independent of the menu's fade and input handling.
function decode(png: string, current?: HTMLImageElement) {
  if (png === '-') return
  const src = 'data:image/png;base64,' + png
  if (current?.src === src) return current
  const image = new Image()
  image.src = src
  return image
}

export function parsePoint(message: string): SuspendPoint | null | undefined {
  if (message === 'point -') return null
  const match = /^point (CLV-P-[A-Z0-9]{5}) (\d+) (\S+)$/.exec(message)
  if (!match || !validTime(Number(match[2])) || !validImage(match[3])) return
  return { code: match[1], seconds: Number(match[2]), image: decode(match[3]), since: performance.now() }
}

export function parseSlots(message: string, point?: SuspendPoint, previewsFor?: string): { code: string, slots: Slots } | undefined {
  const match = /^slots (CLV-P-[A-Z0-9]{5}) (\[.*\])$/.exec(message)
  if (!match) return
  let items: unknown
  try { items = JSON.parse(match[2]) } catch { return }
  if (!Array.isArray(items) || items.length !== 4) return
  for (const item of items) {
    if (item === null) continue
    if (typeof item?.id !== 'string' || !/^[a-f0-9]{16}$/.test(item.id) ||
        ('locked' in item && typeof item.locked !== 'boolean') ||
        !validTime(item.seconds) || !validImage(item.image)) return
  }
  const current = point?.code === match[1] ? point.image : undefined
  // A reply can arrive after the carousel has moved on. Only the save
  // indicators are still needed for those games, not the four PNGs.
  const previews = previewsFor === undefined || previewsFor === match[1]
  const slots = items.map(item => item && {
    id: item.id, seconds: item.seconds, locked: item.locked ?? false,
    image: previews ? decode(item.image, current) : undefined,
  })
  return { code: match[1], slots }
}
