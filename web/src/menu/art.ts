import type { Art, Game, Language, Model } from './types.ts'
import { loadFonts } from './fonts.ts'
import { menuLanguage } from './language.ts'
import analogPreview from './previews/analog.png'
import pixelPreview from './previews/pixel.png'
import optionArrowsUrl from './option-arrows.png'
import { assetRoot } from '../connection.ts'

interface AtlasEntry {
  sourceSize: [number, number]
  sourceOffset: [number, number]
  textureFrame: [number, number, number, number]
}

interface Directory {
  catalogue: Game[]
  sprites: Record<string, AtlasEntry>
  animations: Record<string, [number, string][]>
  labels: Partial<Record<Language, Record<string, string>>>
}

async function decode(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  await img.decode()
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
  const large = width > 246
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

async function assets(model: Model) {
  const path = assetRoot + model + '/'
  const [data, atlas, fonts, analog, pixel, optionArrows] = await Promise.all([
    fetch(path + 'menu.json').then(response => {
      if (!response.ok) throw Error('Missing ' + model + ' assets')
      return response.json() as Promise<Directory>
    }),
    decode(path + 'atlas.png'),
    loadFonts(model),
    decode(analogPreview),
    decode(pixelPreview),
    decode(optionArrowsUrl),
  ])
  const covers = new Map<string, HTMLImageElement>()
  const cards = new Map<string, HTMLCanvasElement>()
  const durations = new Map(Object.entries(data.animations).map(([name, frames]) =>
    [name, frames.reduce((sum, [duration]) => sum + duration, 0)]))
  // Loading the long license list must never block the gamepad-ready screen.
  licenses ??= fetch(assetRoot + 'licenses.txt').then(response => response.ok ? response.text() : '').catch(() => '')
  let licenseText = ''
  void licenses.then(text => { licenseText = text })
  const keys = data.catalogue.flatMap(({ code }) => [code, code + '_small'])
  await Promise.all(keys.map(async key => covers.set(key, await decode(path + 'covers/' + key + '.png'))))
  const european = new Map<string, HTMLImageElement | undefined>()
  async function loadEuropean(code: string) {
    european.set(code, undefined)
    // Optional scans can arrive after the first frame. Keep the factory strip dimensions.
    const image = await decode(path + 'covers-eu/' + code + '.png')
    const thumb = covers.get(code + '_small')!
    const preview = document.createElement('canvas')
    preview.width = thumb.naturalWidth
    preview.height = thumb.naturalHeight
    const ctx = preview.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, preview.width, preview.height)
    const small = await decode(preview.toDataURL())
    european.set(code, image)
    european.set(code + '_small', small)
  }
  let language = menuLanguage(model, undefined)
  const art: Art = {
    model,
    previews: { analog, pixel },
    optionArrows,
    get language() { return language },
    setLanguage(next) { language = menuLanguage(model, next) },
    get fonts() { return language === 'ja' ? fonts.ja : fonts.latin },
    cover(game, small) {
      const key = game.code + (small ? '_small' : '')
      if (!game.useEuropeanCover || !game.europeanCover) return covers.get(key)!
      if (!european.has(game.code)) void loadEuropean(game.code).catch(() => { /* keep stock pair */ })
      return european.get(key) ?? covers.get(key)!
    },
    text: key => key === 'sys_copyright_oss_Text' ? licenseText
      : data.labels[language]?.[key] ?? data.labels.en?.[key] ?? key,
    sprite(ctx, name, x, y, width, height, shadow = true) {
      if (width && height && (name === 'game_card_cursor' ||
          ((!shadow || width > 246) && (name === 'game_card.png' || name === 'game_card_active.png')))) {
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
      let at = ms % durations.get(name)!
      for (const [duration, sprite] of frames) {
        if (at < duration) return sprite
        at -= duration
      }
      return frames[0][1]
    },
  }
  return { art, games: data.catalogue }
}

const cache = new Map<Model, ReturnType<typeof assets>>()
export function preload(model: Model) {
  if (!cache.has(model)) {
    cache.set(model, assets(model).catch(error => {
      cache.delete(model)
      throw error
    }))
  }
  return cache.get(model)!
}

