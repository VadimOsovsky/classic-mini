import type { Art, Model } from './types.ts'
import { topX, type Navigation } from './navigation.ts'
import { drawCarousel, drawCursor } from './carousel.ts'
import { drawPoint, drawSlots, type Slots, type SuspendPoint } from './suspend.ts'
import type { Wallpaper } from './wallpaper.ts'

export { topX }
export { arrowHit, floatingHit, pointHit, slotHit, type SavedPoint, type Slots, type SuspendPoint } from './suspend.ts'

type Context = CanvasRenderingContext2D
type Help = [string, string, string, number?]
const games: Help[] = [
  ['direction_up', 'Menu', 'Menu'],
  ['direction_down', 'Resume', 'Suspend Point List'],
  ['select', 'Sort', 'Sort', 90],
  ['start', 'Decide', 'Start Game', 78],
]
const top: Help[] = [
  ['direction_down', 'Gametitle', 'Game List'],
  ['direction_lateral', 'Select', 'Select'],
  ['B', 'Return', 'Back'],
  ['A', 'Decide', 'OK'],
]
const sorts = [
  ['TitleName', 'By Title'], ['Players', 'By 2-Player Games'],
  ['RecentPlay', 'By Last Played'], ['PlayCount', 'By Times Played'],
  ['ReleaseDate', 'By Release Date'], ['Manufacturer', 'By Publisher'],
]
const icons = [
  ['btn_display', 'Display', 'Display'], ['btn_option', 'Option', 'Settings'],
  ['btn_language', 'Language', 'Language'], ['btn_copyright', 'Copyright', 'Legal Notices'],
  ['manual', 'Manual', 'Manuals'],
]
const centre = { align: 'center', valign: 'middle' } as const
const clamp = (t: number) => Math.max(0, Math.min(1, t))
export const entries = (_model: Model) => icons
const manualX = topX(icons.findIndex(([name]) => name === 'manual'), icons.length)
export function manualHit(x: number, y: number) {
  return x >= manualX - 48 && x < manualX + 48 && y >= 24 && y < 102
}

export function local(art: Art, key: string, en: string) {
  const text = art.text(key)
  return !text || text === key ? en : text
}

export function help(ctx: Context, art: Art, items: Help[], prefix: string, y: number,
                     mode: 'light' | 'dark' | 'resume' = 'light', pointVisible = false) {
  const color = mode === 'dark' ? '#fff' : art.model === 'nes' ? '#db2b00'
    : mode === 'resume' ? '#000' : '#a70000'
  const groups = items.map(([name, label, english, w = 30]) => {
    const text = local(art, prefix + label, english)
    const suffix = mode === 'dark' && name === 'direction_lateral' ? 'darkt' : mode
    const icon = name === 'direction' || name === 'direction_Lengthwise' ? 'Icon_' : 'icon_'
    const textWidth = art.fonts.labelWidth?.('s', text) ?? art.fonts.measure('s', text)
    return { name: icon + name + '_' + suffix, text, w, textWidth }
  })
  // Keep the 30 px gaps and native icon sizes. Long translations only
  // compress horizontally, and the same bounds drive touch hit testing.
  const left = mode === 'dark' ? 640 : pointVisible ? 252 : 76
  const right = mode === 'dark' ? 1180 : 1204
  const fixed = groups.reduce((sum, group) => sum + group.w + 4 + 30, -30)
  const labels = groups.reduce((sum, group) => sum + group.textWidth, 0)
  const scale = Math.min(1, (right - left - fixed) / Math.max(1, labels))
  const width = fixed + labels * scale
  let x = mode === 'dark' ? right - width : Math.max(left, 640 - width / 2)
  return groups.map(group => {
    // sys_hud floors the group centre and the child icon separately. Odd
    // label widths can therefore put the first glyph 5 px after the icon.
    const textWidth = group.textWidth * scale
    const groupWidth = textWidth + 4 + group.w
    const middle = Math.floor(x + groupWidth / 2)
    const start = middle + Math.floor((group.w - groupWidth) / 2) - group.w / 2
    const textX = Math.round(middle + group.w / 2 + 2 - textWidth / 2)
    const h = group.w > 30 ? 24 : 30
    art.sprite(ctx, group.name, start, y - h / 2, group.w, h)
    const maxWidth = scale < 1 ? art.fonts.measure('s', group.text) * scale : undefined
    art.fonts.draw(ctx, 's', group.text, textX, y, { color, valign: 'middle', maxWidth })
    x += groupWidth + 30
    return { start, end: textX + textWidth }
  })
}

function caption(ctx: Context, art: Art, x: number, y: number, scale: number, label: string) {
  // sys_menubar_cm stretches the body to fit longer localized labels.
  const half = Math.max(72, (art.fonts.labelWidth?.('s', label) ?? art.fonts.measure('s', label)) / 2)
  ctx.save()
  ctx.translate(x, y + 30)
  ctx.scale(scale, scale)
  art.sprite(ctx, 'caption', -half, -3, half * 2, 66)
  art.sprite(ctx, 'caption_edge', half, -3, 12, 66)
  ctx.save()
  ctx.scale(-1, 1)
  art.sprite(ctx, 'caption_edge', half, -3, 12, 66)
  art.sprite(ctx, 'caption_arrow', -12, -6, 24, 24)
  ctx.restore()
  art.fonts.draw(ctx, 's', label, 0, 36, { ...centre, color: '#000' })
  ctx.restore()
}

function highlightButton(ctx: Context, art: Art, x: number, y: number, frame = { x, y, width: 96, height: 70 }) {
  // The atlas border sits outside the button. Extend the fill underneath it
  // so independent rounding at fractional scales cannot expose the background.
  const overlap = frame.x === x && frame.y === y && frame.width === 96 && frame.height === 70 ? 2 : 0
  art.sprite(ctx, 'btn_menubar_active', x - 48 - overlap, y - 35 - overlap, 96 + 2 * overlap, 70 + 2 * overlap)
  drawCursor(ctx, art, frame.x, frame.y, frame.width, frame.height)
}

function toolbar(ctx: Context, art: Art, nav: Navigation, ms: number, idle = false) {
  const active = !idle && nav.focus === 'top'
  const y = nav.headerY(ms) - (idle ? 5 * nav.header(ms) : 0)
  const barY = -24 + nav.layout.headerInset + (idle ? 0 : 5 * nav.header(ms))
  art.sprite(ctx, 'menubar_U', -8, barY, 1296, 120)
  const width = nav.topCount * 96
  art.sprite(ctx, 'menubar_U_2', 640 - width / 2, barY, width, 120)
  const buttons = entries(art.model)
  const x = topX(nav.top, nav.topCount)
  if (active) highlightButton(ctx, art, x, y, nav.cursorFrame(ms))
  for (const [i, [name, key, english]] of buttons.entries()) {
    const bx = topX(i, buttons.length)
    const motion = idle ? { scale: 1, caption: 0 } : nav.button(i, ms)
    // Only the icon scales; the 96 × 70 highlight and cursor target don't.
    const size = 72 * motion.scale
    art.sprite(ctx, name, bx - size / 2, y - size / 2, size, size)
    if (motion.caption && (!active || nav.top !== i)) {
      caption(ctx, art, bx, y, motion.caption, local(art, 'sys_menubarU_cm_' + key, english))
    }
  }
  if (active) {
    const [, key, english] = buttons[nav.top]
    const scale = nav.button(nav.top, ms).caption
    if (scale) caption(ctx, art, x, y, scale, local(art, 'sys_menubarU_cm_' + key, english))
  }
}

// Clover uses the same corner and edge tiles for notices and full windows.
export function box(ctx: Context, art: Art, width: number, height: number, slim = false) {
  const w = width / 2, h = height / 2
  const suffix = slim ? '_slim' : ''
  ctx.fillStyle = '#000'
  ctx.fillRect(-w, -h, width, height)
  for (const sign of [-1, 1]) {
    ctx.save()
    ctx.scale(1, sign)
    art.sprite(ctx, 'dialog_line' + suffix, -w + 24, -h - 12, width - 48, 12)
    for (const side of [-1, 1]) {
      ctx.save()
      ctx.scale(side, 1)
      art.sprite(ctx, 'dialog_corner' + suffix, -w - 12, -h - 12, 36, 36)
      ctx.restore()
    }
    ctx.restore()
    if (height > 48) {
      ctx.save()
      ctx.rotate(sign * Math.PI / 2)
      art.sprite(ctx, 'dialog_line' + suffix, -h + 24, -w - 12, height - 48, 12)
      ctx.restore()
    }
  }
}

function sortNotice(ctx: Context, art: Art, text: string, alpha: number, centerY: number) {
  ctx.save()
  ctx.globalAlpha = clamp(alpha)
  ctx.translate(640, centerY)
  box(ctx, art, 640, 72)
  art.fonts.draw(ctx, 'l', text, 0, 0, { ...centre, maxWidth: 616 })
  ctx.restore()
}

export function drawHome(ctx: Context, art: Art, nav: Navigation, ms: number, _cursorX?: number,
                         anyPoint?: SuspendPoint, saved: Slots | undefined = nav.slots, launchScale = 1,
                         wallpaper?: Wallpaper) {
  const point = anyPoint?.code === nav.games[nav.index].code ? anyPoint : undefined
  const resume = nav.slide(ms)
  const { height, footerY, centerY, hintsY } = nav.layout
  ctx.fillStyle = art.model === 'famicom' ? '#ebe2d5' : '#00153d'
  ctx.fillRect(0, 0, 1280, height)
  const shift = wallpaper && art.wallpaper ? wallpaper.draw(ctx, art.wallpaper, nav.layout, ms) : 0
  if (shift >= 600) {
    toolbar(ctx, art, nav, ms, true)
    art.sprite(ctx, 'menubar_L', -8, footerY, 1296, 120)
    return []
  }
  const hasCards = !!point || !!nav.panel.preview || !!saved?.some(Boolean)
  drawCarousel(ctx, art, nav, ms, nav.lift(ms), nav.focus === 'slots' && hasCards, saved, shift)
  toolbar(ctx, art, nav, ms, !!wallpaper)
  if (shift) {
    ctx.save()
    ctx.translate(0, shift)
  } else art.sprite(ctx, 'menubar_L', -8, footerY, 1296, 120)
  const hints = nav.focus === 'top'
    ? help(ctx, art, top, 'sys_menubarU_hud_', hintsY, 'light', !!anyPoint)
    : help(ctx, art, games, 'sys_gametitlelist_hud_', hintsY, 'light', !!anyPoint)
  const age = ms - nav.sortAt
  // sys_homemenu_sortorder waits for one second, then fades for one second.
  // Changing the highlighted card does not cancel the timeline.
  if (age < 2000) {
    const [key, en] = sorts[nav.sort]
    sortNotice(ctx, art, local(art, 'sys_sort_order_' + key, en), 2 - age / 1000, centerY)
  }
  const slotHints = resume > 0 ? drawSlots(ctx, art, nav, ms, resume, point, saved, help, box, launchScale) : []
  if (anyPoint) drawPoint(ctx, art, anyPoint, ms, nav, resume)
  if (shift) {
    ctx.restore()
    art.sprite(ctx, 'menubar_L', -8, footerY, 1296, 120)
  }
  return nav.focus === 'slots' ? slotHints : hints
}

// Composite both effects in one frame, before drawing the active controls.
export function drawPlaying(ctx: Context, art: Art, nav: Navigation) {
  const { height } = nav.layout
  drawHome(ctx, art, nav, 0)
  ctx.save()
  // Blend zero saturation into the existing colors without changing luminance.
  ctx.globalCompositeOperation = 'saturation'
  ctx.fillStyle = '#000'
  ctx.globalAlpha = 0.65
  ctx.fillRect(0, 0, 1280, height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#181818'
  ctx.globalAlpha = 0.61
  ctx.fillRect(0, 0, 1280, height)
  ctx.fillStyle = '#000'
  ctx.globalAlpha = 0.2
  for (let y = 0; y < height; y += 4) ctx.fillRect(0, y, 1280, 2)
  ctx.restore()

  const y = nav.headerY(0)
  highlightButton(ctx, art, manualX, y)
  art.sprite(ctx, 'manual', manualX - 42, y - 42, 84, 84)
}

export function drawReturnButton(ctx: Context, art: Art, buttonWidth = 560) {
  ctx.imageSmoothingEnabled = false
  const pixel = 3, centerY = 54
  const width = buttonWidth - 12, height = 96
  const corners = art.model === 'famicom' ? [12, 6, 3, 3] : [3]
  function face(offset: number, color: string) {
    ctx.fillStyle = color
    const x = 6 + offset, y = 6 + offset
    const radius = corners.length * pixel
    ctx.fillRect(x, y + radius, width, height - 2 * radius)
    corners.forEach((inset, row) => {
      ctx.fillRect(x + inset, y + row * pixel, width - 2 * inset, pixel)
      ctx.fillRect(x + inset, y + height - (row + 1) * pixel, width - 2 * inset, pixel)
    })
  }
  ctx.clearRect(0, 0, buttonWidth, 120)
  face(6, '#000')
  face(0, '#122345')
  drawCursor(ctx, art, buttonWidth / 2, centerY, width - 12, height - 12, true)
}

