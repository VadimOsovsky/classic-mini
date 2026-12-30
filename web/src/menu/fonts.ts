import type { Model } from './types.ts'
import { assetRoot, bounded } from '../connection.ts'

export type FontSize = 's' | 'm' | 'l' | 'title' | 'copyright'
type TextStyle = {
  color?: string
  align?: 'left' | 'center' | 'right'
  valign?: 'top' | 'middle' | 'bottom' | 'baseline'
  maxWidth?: number
  scale?: number
  spacing?: number
}

type Glyph = {
  x: number
  y: number
  width: number
  height: number
  left: number
  top: number
  advance: number
}

// Clover packs one BMFont v3 descriptor and its PNG page into a single file.
export function parseFont(data: ArrayBuffer) {
  const view = new DataView(data)
  const u16 = (at: number) => view.getUint16(at, true)
  const i16 = (at: number) => view.getInt16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  const page = 9 + u32(1)
  if (view.getUint8(0) !== 1 || u32(9) !== 0x03464d42 || page + u32(5) !== data.byteLength) {
    throw new Error('Invalid Clover font')
  }
  const glyphs = new Map<string, Glyph>()
  let size = 0, lineHeight = 0, baseline = 0
  for (let block = 13; block < page;) {
    const type = view.getUint8(block)
    const start = block + 5
    block = start + u32(block + 1)
    if (block > page) throw new Error('Truncated BMFont block')
    if (type === 1) size = Math.abs(i16(start))
    if (type === 2) {
      lineHeight = u16(start)
      baseline = u16(start + 2)
    }
    if (type === 4) {
      for (let p = start; p + 20 <= block; p += 20) {
        glyphs.set(String.fromCodePoint(u32(p)), {
          x: u16(p + 4), y: u16(p + 6), width: u16(p + 8), height: u16(p + 10),
          left: i16(p + 12), top: i16(p + 14), advance: i16(p + 16),
        })
      }
    }
  }
  if (!size || !lineHeight || !glyphs.size) throw new Error('Incomplete BMFont')
  return { size, lineHeight, baseline, glyphs, png: data.slice(page) }
}

async function loadFace(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout?.(8000) })
  if (!response.ok) throw new Error(`Font unavailable: ${url}`)
  const { png, ...metrics } = parseFont(await response.arrayBuffer())
  const image = new Image()
  image.src = URL.createObjectURL(new Blob([png], { type: 'image/png' }))
  try {
    await image.decode()
  } finally {
    URL.revokeObjectURL(image.src)
  }

  // Source RGB is already premultiplied. Use just the alpha as a mask,
  // including for white text, so that antialiased edges stay the right color.
  const pages = new Map<string, HTMLCanvasElement>()
  function atlas(color: string) {
    const cached = pages.get(color)
    if (cached) return cached
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    ctx.globalCompositeOperation = 'source-in'
    ctx.fillStyle = color
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    pages.set(color, canvas)
    return canvas
  }
  return { ...metrics, atlas }
}

type Face = Awaited<ReturnType<typeof loadFace>>
type Layout = {
  width: number
  letters: { x: number, char: string, face: Face, glyph?: Glyph, scale: number }[]
  measured?: number
}
const pages = new Map<string, Promise<Face>>()

function face(model: Model, name: FontSize) {
  const url = `${assetRoot}${model}/fonts/${name}.fnt`
  if (!pages.has(url)) {
    pages.set(url, bounded(loadFace(url)).catch(error => {
      pages.delete(url)
      throw error
    }))
  }
  return pages.get(url)!
}

async function interfaceFonts(model: Model) {
  const [s, m, l] = await Promise.all([face(model, 's'), face(model, 'm'), face(model, 'l')])
  return { s, m, l }
}

export async function loadFonts(model: Model) {
  // Keep the factory metrics and fall back to their PNGs if a webfont fails.
  const vector = bounded(Promise.all([
    document.fonts.load('500 24px ClassicInter', 'AaЯя'),
    document.fonts.load('500 24px ClassicJP', 'ゲーム'),
  ]), 1500).then(faces => faces.every(list => list.length > 0), () => false)
  const [native, western, title, copyright, ready] = await Promise.all([
    interfaceFonts(model), interfaceFonts('nes'), face(model, 'title'), face(model, 'copyright'),
    vector,
  ])
  const latin = new Fonts({ ...western, title, copyright }, native, ready)
  const ja = model === 'famicom' ? new Fonts({ ...native, title, copyright }, western, ready) : latin
  return { ja, latin }
}

export class Fonts {
  private readonly faces: Record<FontSize, Face>
  private readonly alternatives: Face[]
  private readonly vector: boolean
  private readonly layouts = new Map<string, Layout>()

  constructor(faces: Record<FontSize, Face>, extra?: Pick<Record<FontSize, Face>, 's' | 'm' | 'l'>,
              vector = false) {
    this.faces = faces
    this.vector = vector
    this.alternatives = [faces.l, faces.m, faces.s, ...Object.values(extra ?? {}), faces.title, faces.copyright]
  }

  lineHeight(size: FontSize) {
    return this.faces[size].lineHeight
  }

  // The shipped faces each contain a subset of the character repertoire.
  // Preserve the requested baseline when borrowing a missing glyph.
  private layout(size: FontSize, text: string, spacing: number): Layout {
    const key = size + '/' + spacing + '/' + text
    const cached = this.layouts.get(key)
    if (cached) return cached
    const target = this.faces[size]
    let width = 0
    const letters = Array.from(text, char => {
      let face = target
      if (!face.glyphs.has(char)) {
        face = this.alternatives.find(font => font.glyphs.has(char)) ?? target
      }
      const glyph = face.glyphs.get(char)
      const scale = target.size / face.size
      const x = width
      width += (glyph ? glyph.advance * scale : target.size) + spacing
      return { x, char, face, glyph, scale }
    })
    const layout = { width: letters.length ? width - spacing : 0, letters }
    // Keep repeated HUD labels and titles cheap, without retaining every
    // licence line or every playtime ever displayed on this tablet.
    if (text.length <= 160) {
      if (this.layouts.size >= 256) this.layouts.delete(this.layouts.keys().next().value!)
      this.layouts.set(key, layout)
    }
    return layout
  }

  measure(size: FontSize, text: string, spacing = 0) {
    return this.layout(size, text, spacing).width
  }

  // sys_hud places the next element after the last visible glyph edge.
  labelWidth(size: FontSize, text: string) {
    const { letters, width } = this.layout(size, text, 0)
    const last = letters.at(-1)
    if (!last?.glyph || last.glyph.x === 0xffff || last.glyph.y === 0xffff) return width
    return last.x + (last.glyph.left + last.glyph.width) * last.scale
  }

  // Clover's notices keep the full-width spaces used to centre Japanese
  // headings. Wrap on glyph advances and preserve authored blank lines.
  wrap(size: FontSize, text: string, maxWidth: number) {
    const lines: string[] = []
    for (const paragraph of text.split(/\r?\n/)) {
      const { letters, width } = this.layout(size, paragraph, 0)
      let start = 0, space = -1
      for (let i = 0; i < letters.length; i++) {
        const right = letters[i + 1]?.x ?? width
        if (letters[i].char === ' ') space = i
        if (right - letters[start].x > maxWidth && i > start) {
          const end = space > start ? space : i
          lines.push(letters.slice(start, end).map(l => l.char).join(''))
          start = letters[end].char === ' ' ? end + 1 : end
        }
      }
      lines.push(letters.slice(start).map(l => l.char).join(''))
    }
    return lines
  }

  draw(ctx: CanvasRenderingContext2D, size: FontSize, text: string, x: number, y: number,
       style: TextStyle = {}) {
    if (!text) return
    const { color = '#fff', align = 'left', valign = 'top', spacing = 0,
            scale = 1, maxWidth = Infinity } = style
    const target = this.faces[size]
    const layout = this.layout(size, text, spacing)
    const { letters, width } = layout
    const sx = Math.min(scale, maxWidth / width)
    const offsetX = { left: 0, center: width / 2, right: width }[align]
    const offsetY = { top: 0, middle: target.lineHeight / 2, bottom: target.lineHeight,
                      baseline: target.baseline }[valign]
    ctx.save()
    ctx.translate(Math.round(x - offsetX * sx), Math.round(y - offsetY * scale))
    ctx.scale(sx, scale)
    if (this.vector) {
      // Fit a shaped line to the original advances so HUD icons, wrapping and
      // tap targets stay aligned. The 48 px Hakchi title face has 36 px ems.
      const jpTitle = size === 'title' && target.size === 48
      const em = jpTitle ? 36 : /[\u3000-\u9fff\uff00-\uffef]/u.test(text) ? target.size : target.size * 13 / 12
      const family = jpTitle ? '"Yu Gothic UI", ClassicJP, ClassicInter' : 'ClassicInter, ClassicJP'
      ctx.font = `${jpTitle ? 400 : 500} ${em}px ${family}, sans-serif`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.fillStyle = color
      const measured = layout.measured ??= ctx.measureText(text).width
      if (measured > 0 && width > 0) {
        ctx.scale(width / measured, 1)
        ctx.fillText(text, 0, target.baseline)
      }
      ctx.restore()
      return
    }
    for (const letter of letters) {
      const { glyph, face, char, scale: ratio } = letter
      if (!glyph) {
        ctx.fillStyle = color
        ctx.font = `bold ${target.size}px sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'alphabetic'
        ctx.fillText(char, letter.x + target.size / 2, target.baseline, target.size)
        continue
      }
      // Whitespace has a real advance but no rectangle on the page.
      if (glyph.x === 0xffff || glyph.y === 0xffff) continue
      ctx.drawImage(face.atlas(color), glyph.x, glyph.y, glyph.width, glyph.height,
        Math.round(letter.x + glyph.left * ratio),
        Math.round(target.baseline + (glyph.top - face.baseline) * ratio),
        glyph.width * ratio, glyph.height * ratio)
    }
    ctx.restore()
  }
}
