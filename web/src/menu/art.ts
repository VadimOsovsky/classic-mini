import type { Art, Game, Language, Model } from './types.ts'
import { loadFonts } from './fonts.ts'
import { menuLanguage } from './language.ts'
import analogPreview from './previews/analog.png'
import pixelPreview from './previews/pixel.png'
import optionArrowsUrl from './option-arrows.png'
import registrationFrameUrl from './registration-frame.png'
import { assetRoot, bounded } from '../connection.ts'

interface AtlasEntry {
  sourceSize: [number, number]
  sourceOffset: [number, number]
  textureFrame: [number, number, number, number]
}

interface Directory {
  catalogue: Game[]
  coverPack?: string
  sprites: Record<string, AtlasEntry>
  animations: Record<string, [number, string][]>
  labels: Partial<Record<Language, Record<string, string>>>
}

async function decode(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  try {
    await bounded(img.decode())
  } catch (error) {
    img.removeAttribute('src')
    throw error
  }
  return img
}

let licenses: Promise<string> | undefined

// Draw on the atlas pixel grid. At fractional display scales the cursor can
// round differently from the shadow, so omit the latter on focused cards.
function makeCard(model: Model, name: string, width: number, height: number, shadow: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = width / 3
  canvas.height = height / 3
  const ctx = canvas.getContext('2d')!
  const famicom = model === 'famicom'
  const large = name === 'game_card_cursor' || width > 246
  const face = famicom ? (large ? [5, 3, 2, 1, 1] : [4, 2, 1, 1]) : (large ? [2, 1] : [1])
  function shape(x: number, y: number, w: number, h: number, steps: number[], color: string, footer?: string) {
    ctx.fillStyle = color
    for (let row = 0; row < h; row++) {
      if (footer && row === h - 16) ctx.fillStyle = footer
      const inset = steps[Math.min(row, h - 1 - row)] ?? 0
      ctx.fillRect(x + inset, y + row, w - inset * 2, 1)
    }
  }
  if (name === 'game_card_cursor') {
    shape(0, 0, canvas.width, canvas.height, face, '#2bfffe')
    ctx.globalCompositeOperation = 'destination-out'
    shape(2, 2, canvas.width - 4, canvas.height - 4, face, '#000')
    return canvas
  }
  const active = name === 'game_card_active.png'
  const w = canvas.width - 2, h = canvas.height - 2
  if (shadow) shape(2, 2, w, h, face, '#000')
  shape(0, 0, w, h, face, active ? '#0073ef' : '#bcbcbc')
  shape(2, 2, w - 4, h - 4, famicom ? (large ? [4, 2, 1, 1] : [3, 1, 1]) : [1],
    active ? '#3fbfff' : '#fff', active ? '#57a7ff' : '#e6e6e6')
  return canvas
}

// Five corner pixels plus the two-pixel border. Stretch only the straight
// edges, so every intermediate size can share a single 15 × 15 bitmap.
const corner = 7
const cursorSize = (corner * 2 + 1) * 3

function drawCardCursor(ctx: CanvasRenderingContext2D, cursor: HTMLCanvasElement,
                        x: number, y: number, width: number, height: number) {
  const edge = corner * 3
  const left = Math.round(x), right = Math.round(x + width)
  const top = Math.round(y), bottom = Math.round(y + height)
  const src = [0, corner, corner + 1, cursor.width]
  const dx = [left, left + edge, right - edge, right]
  const dy = [top, top + edge, bottom - edge, bottom]
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      if (row === 1 && col === 1) continue
      ctx.drawImage(cursor, src[col], src[row], src[col + 1] - src[col], src[row + 1] - src[row],
        dx[col], dy[row], dx[col + 1] - dx[col], dy[row + 1] - dy[row])
    }
  }
}

async function loadCatalogue(model: Model, path: string) {
  const response = await fetch(path + 'menu.json', { signal: AbortSignal.timeout?.(8000), priority: 'high' })
  if (!response.ok) throw Error('Missing ' + model + ' assets')
  const data: Directory = await response.json()
  return data
}

type CoverPair = { full: HTMLImageElement, small: HTMLImageElement }
type Covers = Map<string, { stock: CoverPair, eu?: CoverPair }>

async function coverPack(path: string, id: string) {
  const response = await fetch(path + 'covers/' + encodeURIComponent(id), {
    signal: AbortSignal.timeout?.(12000), priority: 'high',
  })
  if (!response.ok) throw Error('Cover pack unavailable: ' + response.status)
  return response.formData()
}

async function coverImage(path: string, file: string, pack?: FormData) {
  if (!pack) return decode(path + file)
  const blob = pack.get(file)
  if (!(blob instanceof Blob)) throw Error('Missing cover ' + file)
  const url = URL.createObjectURL(blob)
  try {
    return await decode(url)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function europeanCover(scan: Promise<HTMLImageElement>, thumbnail: Promise<HTMLImageElement>): Promise<CoverPair> {
  const [full, stock] = await Promise.all([scan, thumbnail])
  // Keep the strip geometry identical when switching regions.
  const preview = document.createElement('canvas')
  preview.width = stock.naturalWidth
  preview.height = stock.naturalHeight
  const ctx = preview.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(full, 0, 0, preview.width, preview.height)
  return { full, small: await decode(preview.toDataURL()) }
}

async function loadCovers(path: string, data: Directory) {
  const pack = data.coverPack && typeof Response.prototype.formData === 'function'
    ? await bounded(coverPack(path, data.coverPack), 12000) : undefined
  const covers: Covers = new Map()
  // Resolve the complete set once. Rendering, including a region switch or
  // a direct join during gameplay, must never request or replace an image.
  await Promise.all(data.catalogue.map(async ({ code, europeanCover: hasScan }) => {
    const thumb = coverImage(path, 'covers/' + code + '_small.png', pack)
    const [full, small, eu] = await Promise.all([
      coverImage(path, 'covers/' + code + '.png', pack),
      thumb,
      hasScan ? europeanCover(coverImage(path, 'covers-eu/' + code + '.png', pack), thumb)
        .catch(() => undefined) : undefined,
    ])
    covers.set(code, { stock: { full, small }, eu })
  }))
  return covers
}

// Only reuse the decoded set when the connected Mini confirms its identifier.
// Older servers provide no identifier, so always reload their PNGs.
let cached: { id: string, covers: Promise<Covers> } | undefined
async function catalogue(model: Model, path: string) {
  const data = await bounded(loadCatalogue(model, path))
  const id = data.coverPack && path + data.coverPack
  if (id && cached?.id === id) return { data, covers: await cached.covers }
  const covers = loadCovers(path, data)
  cached = id ? { id, covers } : undefined
  try {
    return { data, covers: await covers }
  } catch (error) {
    if (cached?.covers === covers) cached = undefined
    throw error
  }
}

function loadInterface(model: Model) {
  return Promise.all([
    decode(assetRoot + model + '/atlas.png'),
    loadFonts(model),
    decode(analogPreview),
    decode(pixelPreview),
    decode(optionArrowsUrl),
    model === 'famicom' ? decode(registrationFrameUrl) : undefined,
  ])
}

// Only static files are available during standby. Never reuse a previous
// console's USB catalogue after a power cycle, even for the same model.
const interfaces = new Map<Model, ReturnType<typeof loadInterface>>()
function menuInterface(model: Model) {
  if (!interfaces.has(model)) {
    interfaces.set(model, loadInterface(model).catch(error => {
      interfaces.delete(model)
      throw error
    }))
  }
  return interfaces.get(model)!
}

export function warmup() {
  for (const model of ['nes', 'famicom'] as const) {
    void menuInterface(model).catch(() => { /* Retry on power-on. */ })
  }
}

export async function preload(model: Model) {
  const path = assetRoot + model + '/'
  const [{ data, covers }, [atlas, fonts, analog, pixel, optionArrows, registrationFrame]] = await Promise.all([
    catalogue(model, path), menuInterface(model),
  ])
  const cards = new Map<string, HTMLCanvasElement>()
  let cursor: HTMLCanvasElement | undefined
  const durations = new Map(Object.entries(data.animations).map(([name, frames]) =>
    [name, frames.reduce((sum, [duration]) => sum + duration, 0)]))
  // Loading the long license list must never block the gamepad-ready screen.
  licenses ??= fetch(assetRoot + 'licenses.txt').then(response => response.ok ? response.text() : '').catch(() => '')
  let licenseText = ''
  void licenses.then(text => { licenseText = text })
  let language = menuLanguage(model, undefined)
  const art: Art = {
    model,
    previews: { analog, pixel },
    optionArrows,
    get language() { return language },
    setLanguage(next) { language = menuLanguage(model, next) },
    get fonts() { return language === 'ja' ? fonts.ja : fonts.latin },
    cover(game, small) {
      const { stock, eu } = covers.get(game.code)!
      const pair = game.useEuropeanCover && eu ? eu : stock
      return small ? pair.small : pair.full
    },
    text: key => key === 'sys_copyright_oss_Text' ? licenseText
      : data.labels[language]?.[key] ?? data.labels.en?.[key] ?? key,
    sprite(ctx, name, x, y, width, height, shadow = true) {
      if (name === 'registration_frame' && registrationFrame && (language === 'ja' || language === 'ru')) {
        ctx.drawImage(registrationFrame, Math.round(x), Math.round(y),
          width ?? registrationFrame.naturalWidth, height ?? registrationFrame.naturalHeight)
        return
      }
      if (width && height && name === 'game_card_cursor') {
        cursor ??= makeCard(model, name, cursorSize, cursorSize, false)
        return drawCardCursor(ctx, cursor, x, y, width, height)
      }
      if (width && height && (!shadow || width > 246) &&
          (name === 'game_card.png' || name === 'game_card_active.png')) {
        const key = [name, width, height, shadow].join('/')
        let frame = cards.get(key)
        if (!frame) {
          frame = makeCard(model, name, width, height, shadow)
          cards.set(key, frame)
        }
        ctx.drawImage(frame, Math.round(x), Math.round(y), frame.width * 3, frame.height * 3)
        return
      }
      const entry = data.sprites[name.endsWith('.png') ? name : name + '.png']
      if (!entry) throw Error('Missing sprite ' + name)
      const [sx, sy, sw, sh] = entry.textureFrame
      const [w, h] = entry.sourceSize
      const [dx, dy] = entry.sourceOffset
      const scaleX = (width ?? w) / w
      const scaleY = (height ?? h) / h
      ctx.drawImage(atlas, sx, sy, sw, sh, Math.round(x + dx * scaleX), Math.round(y + dy * scaleY),
        Math.round(sw * scaleX), Math.round(sh * scaleY))
    },
    animation(name, ms) {
      const frames = data.animations[name]
      // Repeated subtraction of 1000/60 can leave the previous sprite
      // visible for an extra tick. Allow one nanosecond at the boundary.
      let at = (ms + 1e-6) % durations.get(name)!
      for (const [duration, sprite] of frames) {
        if (at < duration) return sprite
        at -= duration
      }
      return frames[0][1]
    },
  }
  // An older MiSTer may still have the original menu assets only.
  void fetch(path + 'wallpaper.json').then(async response => {
    if (!response.ok) return
    const data = await response.json()
    art.wallpaper = { ...data, characters: await decode(data.characters) }
  }).catch(() => { /* Keep navigation available without the optional scene. */ })
  return { art, games: data.catalogue }
}

