import type { Art } from './types.ts'
import type { Navigation } from './navigation.ts'
import { box, help, local, topButtons, topX, type Hint } from './hud.ts'
import { drawCarousel, drawCursor } from './carousel.ts'
import { drawPoint, drawSlots, type SuspendPoint } from './suspend.ts'
import type { Wallpaper } from './wallpaper.ts'

type Context = CanvasRenderingContext2D
const games: Hint[] = [
  ['direction_up', 'Menu', 'Menu'],
  ['direction_down', 'Resume', 'Suspend Point List'],
  ['select', 'Sort', 'Sort', 90],
  ['start', 'Decide', 'Start Game', 78],
]
const top: Hint[] = [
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
const centre = { align: 'center', valign: 'middle' } as const
const clamp = (t: number) => Math.max(0, Math.min(1, t))
const manualX = topX(topButtons.findIndex(button => button.icon === 'manual'))

export function manualHit(x: number, y: number) {
  return x >= manualX - 48 && x < manualX + 48 && y >= 24 && y < 102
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
  const x = topX(nav.top)
  if (active) highlightButton(ctx, art, x, y, nav.cursorFrame(ms))
  for (const [i, { icon, key, english }] of topButtons.entries()) {
    const bx = topX(i)
    const motion = idle ? { scale: 1, caption: 0 } : nav.button(i, ms)
    // Only the icon scales; the 96 × 70 highlight and cursor target don't.
    const size = 72 * motion.scale
    art.sprite(ctx, icon, bx - size / 2, y - size / 2, size, size)
    if (motion.caption && (!active || nav.top !== i)) {
      caption(ctx, art, bx, y, motion.caption, local(art, 'sys_menubarU_cm_' + key, english))
    }
  }
  if (active) {
    const { key, english } = topButtons[nav.top]
    const scale = nav.button(nav.top, ms).caption
    if (scale) caption(ctx, art, x, y, scale, local(art, 'sys_menubarU_cm_' + key, english))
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

interface HomeOptions {
  point?: SuspendPoint
  launchScale?: number
  wallpaper?: Wallpaper
}

export function drawHome(ctx: Context, art: Art, nav: Navigation, ms: number, options: HomeOptions = {}) {
  const { point, launchScale = 1, wallpaper } = options
  const activePoint = point?.code === nav.games[nav.index].code ? point : undefined
  const resume = nav.slide(ms)
  const { height, footerY, centerY, hintsY } = nav.layout
  ctx.fillStyle = art.model === 'famicom' ? '#ebe2d5' : '#00153d'
  const partial = art.wallpaper && wallpaper?.clearIntro(ctx, nav.layout, ms)
  if (!partial) ctx.fillRect(0, 0, 1280, height)
  const shift = wallpaper && art.wallpaper ? wallpaper.draw(ctx, art.wallpaper, nav.layout, ms) : 0
  if (shift >= 600) {
    if (!partial) toolbar(ctx, art, nav, ms, true)
    art.sprite(ctx, 'menubar_L', -8, footerY, 1296, 120)
    return []
  }
  const hasCards = !!activePoint || !!nav.panel.preview || !!nav.slots?.some(Boolean)
  drawCarousel(ctx, art, nav, ms, nav.focus === 'slots' && hasCards, shift)
  toolbar(ctx, art, nav, ms, !!wallpaper)
  if (shift) {
    ctx.save()
    ctx.translate(0, shift)
  } else art.sprite(ctx, 'menubar_L', -8, footerY, 1296, 120)
  const hints = nav.focus === 'top'
    ? help(ctx, art, top, 'sys_menubarU_hud_', hintsY, 'light', !!point)
    : help(ctx, art, games, 'sys_gametitlelist_hud_', hintsY, 'light', !!point)
  const age = ms - nav.sortAt
  // sys_homemenu_sortorder waits for one second, then fades for one second.
  // Changing the highlighted card does not cancel the timeline.
  if (age < 2000) {
    const [key, en] = sorts[nav.sort]
    sortNotice(ctx, art, local(art, 'sys_sort_order_' + key, en), 2 - age / 1000, centerY)
  }
  const slotHints = resume > 0 ? drawSlots(ctx, art, nav, ms, resume, activePoint, launchScale) : []
  if (point) drawPoint(ctx, art, point, ms, nav, resume)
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

