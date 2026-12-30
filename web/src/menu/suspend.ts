import { drawCursor } from './carousel.ts'
import { assetRoot } from '../connection.ts'
import type { Art } from './types.ts'
import type { Navigation } from './navigation.ts'
import { deleteMs, dragTarget, slotX, trash, type SlotPanel } from './slots.ts'
import type { help, box } from './home.ts'

export interface SuspendPoint {
  code: string
  image?: HTMLImageElement
  since: number
  seconds: number
}

export interface SavedPoint {
  id: string
  image?: HTMLImageElement
  seconds: number
  locked?: boolean
}

export type Slots = (SavedPoint | null)[]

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

type Context = CanvasRenderingContext2D
type Hint = Parameters<typeof help>[2][number]
const centre = { align: 'center', valign: 'middle' } as const
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const outExpo = (x: number) => x >= 1 ? 1 : 1.001 * (1 - 2 ** (-10 * clamp(x)))
const inExpo = (x: number) => x <= 0 ? 0 : 2 ** (10 * (clamp(x) - 1)) - 0.001
const outSine = (x: number) => Math.sin(clamp(x) * Math.PI / 2)
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const local = (art: Art, key: string, en: string) => {
  const label = art.text(key)
  return art.model === 'nes' && (!label || label === key) ? en : label
}
const homeX = 159, homeY = 588
const floatingY = 330

export function pointHit(x: number, y: number, active = true) {
  if (!active) return Math.abs(x - 135) <= 78 && Math.abs(y - 603) <= 58
  const dx = Math.abs(x - homeX)
  return (dx <= 81 && y >= homeY - 89 && y <= homeY + 104) ||
    (dx <= 120 && y >= homeY - 95 && y < homeY - 16)
}

export function slotHit(x: number, y: number) {
  const i = Math.round((x - slotX(0)) / 260)
  if (i >= 0 && i < 4 && Math.abs(slotX(i) - x) <= 102 && Math.abs(y - 540) <= 90) return i
}

export function floatingHit(slot: number, x: number, y: number) {
  const dx = Math.abs(x - slotX(slot))
  return (dx <= 102 && y >= floatingY - 99 && y < 450) ||
    (dx <= 165 && y >= floatingY - 130 && y < floatingY - 24)
}

export function arrowHit(slot: number, x: number, y: number) {
  const dx = x - slotX(slot)
  if (Math.abs(Math.abs(dx) - 144) <= 32 && Math.abs(y - floatingY) < 45) return dx < 0 ? '←' : '→'
}

const back: Hint = ['B', 'Return', 'Back']
const select: Hint = ['direction_lateral', 'Select', 'Select']
const start: Hint = ['start', 'GameStart', 'Resume Game', 78]
const hints: Record<SlotPanel['mode'], Hint[]> = {
  empty: [back],
  floating: [select, start, back, ['A', 'Register', 'Save']],
  list: [['direction_down', 'Lock', 'Lock/Unlock'], select, ['select', 'Change', 'Move/Delete', 90], start, back],
  move: [select, back, ['A', 'Change', 'Move/Delete']],
  confirm: [],
}

export function slotTarget(nav: Navigation, x: number, y: number, areas: ReturnType<typeof help>) {
  const { mode, slot } = nav.panel
  if (mode === 'confirm') {
    if (Math.abs(y - nav.layout.centerY - 132) <= 24) {
      if (Math.abs(x - 496) <= 120) return 'no'
      if (Math.abs(x - 784) <= 120) return 'yes'
    }
    return
  }
  y -= nav.layout.extra
  if (y >= 644 && y <= 694) {
    // A tap can land before the first paint after saving. Hit-test the
    // Back button in the row the user can still see.
    const row = nav.panel.preview && areas.length === hints.floating.length ? hints.floating : hints[mode]
    if (areas.length !== row.length) return
    const index = areas.findIndex(({ start, end }) => x >= start && x < end)
    const name = row[index]?.[0]
    if (name === 'direction_lateral') return '→'
    if (name === 'direction_down') return '↓'
    if (name === 'A') return slot
    return name?.toUpperCase()
  }
  if (mode === 'floating') {
    const arrow = arrowHit(slot, x, y)
    if (arrow) return arrow
    if (floatingHit(slot, x, y)) return slot
  }
  if (mode === 'move') {
    if (x >= 1090 && x <= 1220 && y >= 430 && y < 644) return trash
    if (slot !== trash && Math.abs(y - 520) <= 36) {
      const dx = x - (slotX(slot) - 36)
      if (Math.abs(Math.abs(dx) - 130) < 26) return dx < 0 ? '←' : '→'
    }
  }
  const i = slotHit(x + (mode === 'move' ? 30 : 0), y)
  if (i === undefined) return 'B'
  if (mode === 'list' && !nav.panel.occupied(i)) return
  return i
}

function thumbnail(ctx: Context, art: Art, image: HTMLImageElement | undefined, size: 'S' | 'M' | 'L' | 'saved') {
  const [width, height, dy, suffix] = {
    S: [80, 60, 6, '_mini'], M: [120, 90, 10, '_home'],
    L: [160, 120, 10, ''], saved: [162, 122, 12, ''],
  }[size] as [number, number, number, string]
  const x = -width / 2, y = -height / 2 - dy
  ctx.save()
  ctx.fillStyle = '#000'
  ctx.fillRect(x, y, width, height)
  if (image?.naturalWidth && image.naturalHeight) {
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(image, x, y, width, height)
  } else {
    art.sprite(ctx, 'icon_Resume', -24, -34, 48, 48)
  }
  ctx.restore()
  ctx.save()
  ctx.globalAlpha *= 32 / 255
  art.sprite(ctx, 'resume_screen_frame' + suffix, x, y, width, height)
  ctx.restore()
}

// fuwafuwa.lua pauses the wings for half a second at the crest of each bob.
function hover(age: number) {
  const phase = Math.max(0, age - 100) % 2000
  const lift = (1 - Math.cos(Math.PI * (phase % 1000) / 1000)) / 2
  const dy = phase >= 1000 ? 9 * (2 * lift - 1) : age < 1100 ? -9 * lift : 9 * (1 - 2 * lift)
  const flap = age < 1100 ? age : phase < 1000 ? phase + 500 : phase - 1500
  return { dy, flap }
}

// Keep two hour digits at most, leaving space for the lock on the left.
const twoDigits = (value: number) => String(value).padStart(2, '0')

let digits: HTMLImageElement | undefined
function playtime(ctx: Context, art: Art, seconds: number, y: number, locked = false) {
  const total = Math.min(seconds, 100 * 3600 - 1)
  const minutes = Math.floor(total / 60)
  const text = Math.floor(minutes / 60) + ':' + twoDigits(minutes % 60) + ':' + twoDigits(total % 60)
  const x = locked ? 21 : 0
  if (!digits && import.meta.env?.BASE_URL) {
    digits = new Image()
    digits.crossOrigin = 'anonymous'
    digits.src = assetRoot + 'dot_num.png'
  }
  if (!digits?.naturalWidth) {
    art.fonts.draw(ctx, 's', text, x, y, { ...centre, color: '#000', maxWidth: 126 })
    return
  }
  // Each separator is narrower than a number in the dot_num atlas.
  let left = x - ((text.length - 2) * 18 + 2 * 10) / 2
  for (const char of text) {
    const tile = char === ':' ? 10 : Number(char)
    const advance = char === ':' ? 10 : 18
    ctx.drawImage(digits, tile % 4 * 8, Math.floor(tile / 4) * 8, 8, 8,
      left + advance / 2 - 8, y - 8, 16, 16)
    left += advance
  }
}

function shake(age: number, duration: number, values: number[]) {
  const phase = age / duration
  if (phase <= 0 || phase >= values.length - 1) return 0
  const i = Math.floor(phase)
  return mix(values[i], values[i + 1], phase - i)
}

function arrows(ctx: Context, art: Art, age: number, move: boolean) {
  const d = (move ? 130 : 144) - 3 * Math.cos(Math.PI * age / 500)
  const w = move ? 42 : 48, h = move ? 54 : 66
  art.sprite(ctx, 'arrow_left', -d - w / 2, -h / 2, w, h)
  art.sprite(ctx, 'arrow_right', d - w / 2, -h / 2, w, h)
}

type LockIcon = { locked: boolean, x: number, y: number, scale: number }

function drawLock(ctx: Context, art: Art, { locked, x, y, scale }: LockIcon) {
  art.sprite(ctx, locked ? 'icon_lock' : 'icon_unlock', x - 24 * scale, y - 25.5 * scale,
    48 * scale, 51 * scale)
}

function savedCard(ctx: Context, art: Art, point: Omit<SavedPoint, 'id'>, i: number,
                   panel: SlotPanel, ms: number, active = false, raised = false, overlay?: LockIcon[]) {
  const motion = panel.locks.get(i)
  const age = ms - (motion?.at ?? -Infinity)
  const shakeAge = motion?.kind === 'shake' ? age : -Infinity
  const dx = shakeAge >= 0 && shakeAge < 200 ? shake(shakeAge, 50, [0, 9, -9, 5, 0]) : 0
  if (dx) ctx.translate(dx, 0)
  if (raised) art.sprite(ctx, 'resume_card_float', -102, -90, 204, 180)
  art.sprite(ctx, active ? 'resume_card_active' : 'resume_card', -96, -84, 192, 168)
  thumbnail(ctx, art, point.image, 'saved')
  const reserveLock = motion?.kind === 'toggle' ? motion.locked || age < 250 : point.locked
  playtime(ctx, art, point.seconds, 64, reserveLock)

  // sys_resume_card.lockToggle: start enlarged, swap sprites at 100 ms,
  // then shrink from 200 to 250 ms. Hold the visual result across a slow
  // reply without changing the saved point or its revision.
  let locked = !!point.locked, scale = 1, y = 49.5
  if (motion?.kind === 'toggle') {
    locked = age < 100 ? !motion.locked : motion.locked
    scale = 2 - clamp((age - 200) / 50)
    if (!locked && age >= 250) return
  } else if (!locked) return
  else if (shakeAge >= 100) {
    // showLockIcon first shakes the card, then its child lock node.
    scale = 2 - clamp((shakeAge - 500) / 50)
    y = shakeAge < 200 ? mix(49.5, 44, (shakeAge - 100) / 100)
      : 50 + shake(shakeAge - 100, 100, [0, -6, 6, -6, 0])
  }
  if (overlay) overlay.push({ locked, x: slotX(i) + dx - 66, y: 540 + y, scale })
  else drawLock(ctx, art, { locked, x: -66, y, scale })
}

function registration(ctx: Context, art: Art) {
  const label = local(art, 'sys_resume_hud_Register', 'Save')
  const width = Math.min(150, art.fonts.measure('s', label))
  art.sprite(ctx, 'registration_frame', -99, 75, 198, 72)
  art.sprite(ctx, 'registration_icon', -21 - width / 2, 102, 42, 36)
  art.fonts.draw(ctx, 's', label, 21, 120, { ...centre, color: '#000', maxWidth: 150 })
}

function wings(ctx: Context, art: Art, size: 'S' | 'M' | 'L', phase: number) {
  const [x, y, w, h] = { S: [63, -33, 30, 48], M: [96, -56, 48, 60], L: [129, -72, 72, 96] }[size]
  const wing = phase < 0 ? 'resume_wing' + size + '_1' : art.animation('wing_' + size.toLowerCase() + '_1', phase)
  ctx.save()
  art.sprite(ctx, wing, x - w / 2, y - h / 2, w, h)
  ctx.scale(-1, 1)
  art.sprite(ctx, wing, x - w / 2, y - h / 2, w, h)
  ctx.restore()
}

// sys_home_floating_cards.erase samples getWorldPosition before stopping
// the bob and hiding the card, even partway through a size change.
export function pointErasure(nav: Navigation, point: SuspendPoint, start: number) {
  const small = point.code !== nav.games[nav.index].code
  const list = nav.focus === 'slots'
  if (list && small) return
  const { x, y } = list ? listPointPose(nav, start) : homePointPose(nav, point, start)
  const side = small ? 96 : 192
  return (ctx: Context, art: Art, ms: number) => {
    const age = Math.max(0, ms - start)
    if (age >= 300) return
    const frame = art.animation(small ? 'smoke_32' : 'smoke_64', age)
    art.sprite(ctx, frame, x - side / 2, y + nav.layout.extra - side / 2, side, side)
  }
}

function homePointPose(nav: Navigation, point: SuspendPoint, ms: number) {
  const returning = nav.previousFocus === 'slots' && nav.focus !== 'slots'
  const { dy, flap } = hover(ms - (returning ? nav.focusAt : point.since))
  if (point.code !== nav.games[nav.index].code) {
    const t = nav.games[nav.previousIndex]?.code === point.code ? outExpo((ms - nav.movedAt) / 400) : 1
    return { x: mix(homeX, 135, t), y: nav.layout.pointOffset + mix(homeY, 603, t) + dy,
      scale: 1.5 - t / 2, flap }
  }
  const from = returning ? 1 - outExpo((ms - nav.focusAt) / 300) : 0
  const size = returning ? 1 - outExpo((ms - nav.focusAt) / 400) : 0
  const small = !returning && nav.previousIndex >= 0 ? 1 - outExpo((ms - nav.movedAt) / 400) : 0
  return {
    x: homeX + (slotX(nav.panel.floatingSlot) - 180) * from + 21 * size - 24 * small,
    y: homeY + nav.layout.pointOffset * (1 - from) + (floatingY - 591) * from + 3 * size + 15 * small + dy,
    scale: 1 + 0.2 * size - small / 3, flap,
  }
}

// sys_home_floating_cards uses separate nodes for the current game (M),
// a different game's point with a B shortcut (S), and the list (L).
export function drawPoint(ctx: Context, art: Art, point: SuspendPoint, ms: number,
                          nav: Navigation, resume: number) {
  const active = point.code === nav.games[nav.index].code
  if (active ? nav.focus === 'slots' : resume === 1) return
  const { x, y, scale, flap } = homePointPose(nav, point, ms)
  ctx.save()
  ctx.translate(x, nav.layout.extra + y)
  ctx.scale(scale, scale)
  if (!active) {
    ctx.globalAlpha *= 1 - resume
    art.sprite(ctx, 'resume_card_float_mini', -57, -54, 114, 108)
    thumbnail(ctx, art, point.image, 'S')
    art.sprite(ctx, 'icon_resume_btn_B', 3, -58, 48, 48)
    wings(ctx, art, 'S', flap)
  } else {
    art.sprite(ctx, 'resume_card_float_home', -81, -80, 162, 150)
    art.sprite(ctx, 'resume_card_active_home', -75, -74, 150, 138)
    thumbnail(ctx, art, point.image, 'M')
    art.sprite(ctx, art.animation('resume_direction', ms - point.since), -33, 29, 66, 66)
    wings(ctx, art, 'M', flap)
  }
  ctx.restore()
}

function listPointPose(nav: Navigation, ms: number) {
  const { panel } = nav
  const active = panel.mode === 'floating'
  const fx = panel.effect
  const age = ms - (fx?.at ?? -Infinity)
  const saving = fx?.kind === 'save'
  const bouncing = fx?.kind === 'bounce' && age < 300
  const releasing = fx?.kind === 'release' && age < 200
  const holding = panel.holdingKey
  const stopped = holding || saving || bouncing || releasing
  const opening = 1 - outExpo((ms - nav.focusAt) / 300)
  const offset = 1 - outExpo((ms - nav.focusAt) / 400)
  const enteringList = outExpo((ms - panel.floatAt) / 300)
  const background = active ? (panel.floatAt === nav.focusAt ? 0 : 1 - enteringList) : enteringList
  const restarted = fx?.kind === 'release' ? fx.at + 200 : fx?.kind === 'bounce' ? fx.at + 300 : -Infinity
  const { dy, flap } = hover(ms - Math.max(panel.floatAt, restarted))
  const x = active ? panel.position(ms).x : slotX(panel.floatingSlot)
  const cx = mix(x, 180, opening) - 21 * offset
  let cy = floatingY + (591 + nav.layout.pointOffset - floatingY) * opening - 3 * offset + 40 * background
  if (holding) cy += 80 + 20 * panel.holdProgress
  else if (releasing) cy += (80 + 20 * fx.progress) * (1 - outSine(age / 200))
  else if (bouncing) cy += (540 - 126 - floatingY) * (age < 100 ? inExpo(age / 100) : 1 - outSine((age - 100) / 200))
  else if (saving) cy = mix(floatingY + (fx.card ? 100 : 0), 540, outSine(age / panel.saveDropMs))
  else cy += dy
  return { x: cx, y: cy, flap, stopped, active, saving }
}

function largePoint(ctx: Context, art: Art, point: SuspendPoint | SavedPoint, ms: number, nav: Navigation, scale = 1) {
  const { x, y, flap, stopped, active, saving } = listPointPose(nav, ms)
  ctx.save()
  ctx.translate(x, y)
  if (scale !== 1) ctx.scale(scale, scale)
  art.sprite(ctx, 'resume_card_float', -102, -90, 204, 180)
  if (active) art.sprite(ctx, 'resume_card_active', -96, -84, 192, 168)
  thumbnail(ctx, art, point.image, 'L')
  playtime(ctx, art, point.seconds, 65)
  if (active && !saving) drawCursor(ctx, art, 0, 0, 192, 168, true)
  if (active && !stopped && scale === 1) {
    registration(ctx, art)
    arrows(ctx, art, ms - nav.panel.floatAt, false)
  }
  if (!saving) wings(ctx, art, 'L', active && !stopped ? flap : -1)
  ctx.restore()
}

function moveCard(ctx: Context, art: Art, panel: SlotPanel, ms: number) {
  const { effect: fx, slot } = panel
  const age = ms - (fx?.at ?? -Infinity)
  const picking = ms - panel.moveAt
  const deleting = fx?.kind === 'delete'
  const dropping = fx?.kind === 'moveSlot' || fx?.kind === 'return'
  const from = panel.source ?? fx?.from
  if (from === undefined) return
  const card = fx?.card ?? panel.slots?.[from]
  if (!card) return
  const to = deleting || dropping ? fx.to : slot
  const opened = ms - (fx?.fallFrom?.openedAt ?? panel.slotAt)
  const bin = deleting && age >= 200 ? art.animation('trash_in', Math.min(666, age - 200))
    : to === trash ? art.animation('trash_open', Math.min(199, opened))
    : panel.previousSlot === trash ? art.animation('trash_close', Math.min(299, opened)) : 'icon_trash_0'
  const size = deleting && age >= 200 ? 1.2 - 0.2 * clamp((age - 250) / 50) : 1
  const drawBin = () => art.sprite(ctx, bin, 1158 - 48 * size, 588 - 72 * size, 96 * size, 144 * size)
  // Clover raises the bin to z=30 above the falling card and keeps the
  // card's floating frame enabled until the node disappears at impact.
  if (deleting && age >= 200) return drawBin()
  if (!deleting) drawBin()
  const { x, y, scale } = fx?.fallFrom ?? (dropping ? dragTarget(to) : panel.position(ms))
  ctx.save()
  if (deleting) {
    const fall = 1 - Math.cos(clamp(age / 200) * Math.PI / 2)
    ctx.translate(mix(x, 1158, fall), mix(y, 564, fall))
    const k = mix(scale, 0.2, fall)
    ctx.scale(k, k)
  } else if (dropping) {
    const cancel = fx.kind === 'return'
    const drop = cancel ? clamp(age / 50) : outSine(age / 20)
    const k = !cancel && age >= 20 ? 1.1 - 0.1 * clamp((age - 40) / 50) : mix(scale, 1, drop)
    ctx.translate(mix(x, slotX(cancel ? from : to) - 30, drop), mix(y, 540, drop))
    ctx.scale(k, k)
  } else {
    const slide = 1 - clamp(picking / 80)
    ctx.translate(x + slide * 30, y + slide * 20)
    ctx.scale(scale, scale)
    arrows(ctx, art, picking, true)
  }
  savedCard(ctx, art, card, from, panel, ms, false, !dropping)
  ctx.restore()
  if (deleting) drawBin()
}

function deleteDialog(ctx: Context, art: Art, nav: Navigation, ms: number, drawBox: typeof box) {
  const { panel, layout } = nav
  // Start just below the viewport. If cancelled mid-slide, return from
  // the current position instead of jumping to the centre first.
  const open = panel.mode === 'confirm'
  const entered = outSine(((open ? ms : panel.dialogOutAt) - panel.dialogAt) / 200)
  const progress = open ? entered : entered * outSine(1 - (ms - panel.dialogOutAt) / 200)
  const hiddenY = layout.height + 374 / 2 + 12
  ctx.save()
  ctx.translate(640, Math.round(mix(hiddenY, layout.centerY, progress)))
  drawBox(ctx, art, 646, 374)
  art.sprite(ctx, 'icon_exclamation', -36, -168, 72, 72)
  const text = local(art, 'sys_resume_1_select_delete_dialog_Confitm',
    'Delete this suspend point?\nOnce deleted, it cannot be restored.')
  const lines = art.fonts.wrap('m', text, 528)
  for (const [i, line] of lines.entries()) {
    art.fonts.draw(ctx, 'm', line, 0, -96 + i * art.fonts.lineHeight('m'), { align: 'center', valign: 'top' })
  }
  for (const yes of [false, true]) {
    const x = yes ? 144 : -144
    const focused = (panel.effect?.kind === 'delete' || panel.confirmYes) === yes
    const label = local(art, 'sys_resume_select_delete_dialog_cm_' + (yes ? 'Yes' : 'No'), yes ? 'Delete' : 'Cancel')
    art.sprite(ctx, focused ? 'btn_dialog_on' : 'btn_dialog_off', x - 120, 108, 240, 48)
    art.fonts.draw(ctx, 'm', label, x, 132, { ...centre, color: '#000', maxWidth: 216 })
  }
  ctx.restore()
}

export function drawSlots(ctx: Context, art: Art, nav: Navigation, ms: number, resume: number,
                          point: SuspendPoint | undefined, slots: Slots | undefined,
                          drawHints: typeof help, drawBox: typeof box, launchScale = 1) {
  const { panel } = nav
  const { slot, effect: fx } = panel
  const landed = panel.landedSlot(ms)
  const mode = landed === undefined ? panel.mode : 'list'
  const age = ms - (fx?.at ?? -Infinity)
  const returning = fx?.kind === 'return'
  const swapping = fx?.kind === 'moveSlot'
  const deleting = fx?.kind === 'delete'
  const settle = returning ? 50 : swapping ? (fx.other ? 230 : 90) : deleting ? deleteMs : 0
  const moving = mode === 'move' || mode === 'confirm' || age < settle
  const shift = moving ? clamp((ms - panel.moveAt) / 80) : settle ? 1 - clamp((age - settle) / 80) : 0
  const saving = fx?.kind === 'save' && age < panel.saveDropMs
  // Keep the entire tray, including the floating card, anchored to the bottom.
  ctx.save()
  ctx.translate(0, nav.layout.extra)
  ctx.save()
  ctx.translate(0, Math.round(720 * (1 - resume)))
  art.sprite(ctx, 'resumebg', -2, 369, 1284, 354)
  art.sprite(ctx, 'resumebg_tail', 592 + nav.offset * nav.layout.stride, 324, 96, 54)
  if (!point || landed !== undefined) {
    const title = local(art, 'sys_resume_Title', 'Suspend Point List')
    const x = 640 - (76 + art.fonts.measure('l', title)) / 2
    art.sprite(ctx, 'icon_Resume', x, 366, 72, 72)
    art.fonts.draw(ctx, 'l', title, x + 76, 399, {
      color: art.model === 'nes' ? '#db2b00' : '#fff', valign: 'middle',
    })
  }
  ctx.save()
  ctx.translate(-30 * shift, 0)
  const expanding = mode === 'list' && launchScale > 1 ? slots?.[slot] : undefined
  const cursor = mode === 'list' && !moving && !saving && !expanding && nav.focus === 'slots'
  const locks: LockIcon[] | undefined = cursor ? [] : undefined
  for (let i = 0; i < 4; i++) {
    const cx = slotX(i)
    art.sprite(ctx, 'icon_numer_' + (i + 1), cx - 144, 456, 39, 39)
    const item = i === landed ? panel.preview?.point ?? point : slots?.[i]
    if (expanding && i === slot) continue
    const lifted = moving && (i === (panel.source ?? fx?.from) || (swapping && i === fx.to))
    if (lifted || !item || (saving && fx.from === i)) {
      art.sprite(ctx, 'resume_card_empty', cx - 102, 450, 204, 180)
      art.fonts.draw(ctx, 'm', slots ? local(art, 'sys_resume_Empty', 'NO DATA') : '...', cx, 540, { ...centre, color: '#000' })
      continue
    }
    const active = !moving && mode === 'list' && nav.focus === 'slots' && i === slot
    ctx.save()
    ctx.translate(cx, 540)
    if (panel.holdingKey && slot === i) {
      const elapsed = ms - panel.holdAt
      const x = elapsed < 150 ? 0 : shake((elapsed - 150) % 100, 50, [0, -3, 3])
      ctx.translate(x, 20 * panel.holdProgress)
    } else if (fx?.kind === 'save' && fx.from === i && fx.card && age < 90) {
      const k = 1.1 - 0.1 * clamp((age - 40) / 50)
      ctx.scale(k, k)
    }
    savedCard(ctx, art, item, i, panel, ms, active, false, locks)
    ctx.restore()
  }
  if (locks) {
    const cx = panel.position(ms).x
    drawCursor(ctx, art, cx, 540, 192, 168, true)
    // defaultscene.scn: cursor_component z=6, lock_icon z=7. Include
    // neighbouring icons while the cursor is travelling between cards.
    for (const icon of locks) drawLock(ctx, art, icon)
  }
  if (swapping && moving && fx.other) {
    const rise = clamp(age / 10), slide = clamp((age - 10) / 100), drop = outSine((age - 110) / 50)
    ctx.save()
    ctx.translate(mix(slotX(fx.to), slotX(fx.from), slide), 540 - 80 * (rise - drop))
    const k = age < 160 ? 1 : 1.1 - 0.1 * clamp((age - 180) / 50)
    ctx.scale(k, k)
    savedCard(ctx, art, fx.other, fx.to, panel, ms)
    ctx.restore()
  }
  if (fx?.kind === 'save' && fx.card && age < 210) {
    ctx.save()
    ctx.translate(slotX(fx.from), 560 + 280 * outSine((age - 10) / 200))
    if (age >= 10) ctx.rotate(Math.PI / 18)
    savedCard(ctx, art, fx.card, fx.from, panel, ms)
    ctx.restore()
  }
  ctx.restore()
  if (moving) moveCard(ctx, art, panel, ms)
  const targets = drawHints(ctx, art, hints[moving ? 'move' : mode], 'sys_resume_hud_', 669, 'resume')
  const elapsed = ms - nav.focusAt
  if (slots && mode === 'empty' && !moving && nav.focus === 'slots' && elapsed < 3000) {
    ctx.save()
    ctx.globalAlpha *= clamp(3 - elapsed / 1000)
    ctx.translate(640, 615)
    drawBox(ctx, art, 800, 48, true)
    art.fonts.draw(ctx, 'm', local(art, 'sys_resume_explanation',
      'Press RESET during a game to create a suspend point.'), 0, 0, { ...centre, maxWidth: 775 })
    ctx.restore()
  }
  ctx.restore()
  const current = point ?? (saving ? panel.preview?.point ?? slots?.[fx.from] : undefined)
  if (current && nav.focus === 'slots' && (fx?.kind !== 'save' || saving)) {
    largePoint(ctx, art, current, ms, nav, mode === 'floating' ? launchScale : 1)
  }
  // sys_resume_card moves the selected save in front of the entire panel.
  if (expanding) {
    ctx.save()
    ctx.translate(slotX(slot), 540 + Math.round(720 * (1 - resume)))
    ctx.scale(launchScale, launchScale)
    savedCard(ctx, art, expanding, slot, panel, ms, true)
    drawCursor(ctx, art, 0, 0, 192, 168, true)
    ctx.restore()
  }
  ctx.restore()
  if (mode === 'confirm' || ms - panel.dialogOutAt < 200) deleteDialog(ctx, art, nav, ms, drawBox)
  return targets
}
