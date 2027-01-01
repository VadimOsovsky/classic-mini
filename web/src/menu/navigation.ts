import type { Game, Model } from './types.ts'
import type { Slots } from './suspend.ts'
import { slotMask, SlotPanel, type SlotAction } from './slots.ts'
import { menuLayout } from './layout.ts'
import { topButtons, topX } from './hud.ts'
import type { CarouselScroll } from './carouselScroll.ts'
import { motionEnabled } from './motion.ts'

export type Focus = 'games' | 'top' | 'slots'
export type Action = 'move' | 'sort' | 'top' | 'slots' | 'back' | 'launch' | 'open' | SlotAction
export interface Selection {
  code?: string
  sort?: number
  offset?: number
}

// gui_custom.lua overrides the generic GUI repeat timings for each screen.
const horizontal = {
  games: { delay: 240, rate: 90 },
  top: { delay: 500, rate: 200 },
  slots: { delay: 500, rate: 200 },
}
const clip = 1.5
const clampOffset = (offset: number) => Math.max(-clip, Math.min(clip, offset))
const wrap = (index: number, size: number) => ((index % size) + size) % size
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const players = (game: Game) => Math.min(2, Math.floor(game.players))

// position_changer, slide_in and sys_menubar_cm use 0.2 s. sys_cursor
// has its own 0.3 s duration. Both exponents come from tween_ease.lua.
const progress = (ms: number) => Math.max(0, Math.min(1, ms / 200))
const outExpo = (t: number) => t >= 1 ? 1 : Math.min(1, 1.001 * (1 - 2 ** (-10 * t)))
const inExpo = (t: number) => t >= 1 ? 1 : Math.max(0, 2 ** (10 * (t - 1)) - 0.001)
const mix = (from: number, to: number, t: number) => from + (to - from) * t
type Fade = { at: number, from: number, to: number }

// data_gamelist.lua compares raw sort keys. A locale-aware collation would
// reorder kana, spaces and punctuation in the supplied title keys.
const byTitle = (a: Game, b: Game) => compare(a.title, b.title)
const sortRules: ((a: Game, b: Game) => number)[] = [
  byTitle,
  (a, b) => players(b) - players(a) || Number(b.simultaneous) - Number(a.simultaneous),
  (a, b) => (b.recent ?? 0) - (a.recent ?? 0),
  (a, b) => (b.playCount ?? 0) - (a.playCount ?? 0),
  (a, b) => compare(a.releaseDate, b.releaseDate),
  (a, b) => compare(a.publisher, b.publisher),
]

export class Navigation {
  layout: ReturnType<typeof menuLayout>
  readonly games: Game[]
  readonly topCount = topButtons.length
  private readonly headerBaseY: number
  index: number
  scroll?: CarouselScroll
  previousIndex = -1
  offset: number
  sort: number
  focus: Focus = 'games'
  previousFocus: Focus = 'games'
  top = 0
  pointCode?: string
  readonly panel = new SlotPanel()
  get slot() { return this.panel.slot }
  get previousSlot() { return this.panel.previousSlot }
  get slotAt() { return this.panel.slotAt }
  get holdProgress() { return this.panel.holdProgress }
  get slots() { return this.panel.slots }
  sortAt = -Infinity
  focusAt = -Infinity
  topAt = -Infinity
  movedAt = -Infinity
  direction = 0
  duration = 0

  private from: number
  private thumbnails?: { from: number, at: number }
  private cursorFrom: { x: number, y: number, width: number, height: number }
  private cursorAt = -Infinity
  private headerFrom = 0
  private liftFrom = 0
  private slideFrom = 0
  private buttons = new Map<number, Fade & { caption: number, visible: boolean }>()
  private cards = new Map<number, Fade>()
  private pressed = new Set<string>()
  get hasInput() { return this.pressed.size > 0 }
  private directions = new Map<string, string>()
  private repeatAt = Infinity
  private repeats = 0
  private lastInput = 0

  constructor(model: Model, games: readonly Game[], initial: Selection = {}, layout = menuLayout()) {
    this.layout = layout
    if (!games.length) throw new RangeError('Classic Mini needs a game list')
    this.games = [...games]
    this.headerBaseY = model === 'famicom' ? 61 : 62
    const sort = initial.sort ?? 0
    this.sort = Number.isInteger(sort) && sort >= 0 && sort < sortRules.length ? sort : 0
    this.reorder()
    this.index = Math.max(0, this.games.findIndex(game => game.code === initial.code))
    const offset = initial.offset ?? -clip
    this.offset = [-1.5, -0.5, 0.5, 1.5].includes(offset) ? offset : -clip
    this.from = this.index - this.offset
    this.cursorFrom = { x: 640 + this.offset * layout.stride, y: layout.cardY,
      width: layout.cardWidth, height: layout.cardHeight }
  }

  private reorder() {
    const compareKey = sortRules[this.sort]
    this.games.sort((a, b) => compareKey(a, b) || byTitle(a, b))
  }

  refreshTitles() {
    this.scroll = undefined
    this.thumbnails = undefined
    const game = this.games[this.index]
    this.reorder()
    this.index = this.games.indexOf(game)
    this.previousIndex = -1
    this.duration = 0
    this.cards.clear()
  }

  // Fractional index at screen centre. The cards move only after focus has
  // crossed the four inner positions. The outer cards loop around the list.
  position(now: number): number {
    if (this.scroll) return this.scroll.position
    const end = this.index - this.offset
    if (!this.duration || now >= this.movedAt + this.duration) return end
    return this.from + (end - this.from) * Math.max(0, now - this.movedAt) / this.duration
  }

  // Preview the nearest card without changing which game owns the loaded slots.
  get highlighted() {
    return this.scroll ? wrap(Math.round(this.scroll.position + this.offset), this.games.length) : this.index
  }

  // The strip has ends, unlike the looping row. Follow fractional drags
  // directly and never sweep the entire catalogue on a wrap.
  thumbnailPosition(now: number) {
    if (this.scroll) {
      const position = this.scroll.position + this.offset
      const fraction = position - Math.round(position)
      return Math.max(0, Math.min(this.games.length - 1, this.highlighted + fraction))
    }
    if (!this.thumbnails) return this.index
    const { from, at } = this.thumbnails
    const t = Math.max(0, (now - at) / 160)
    return t >= 1 ? this.index : mix(from, this.index, 1 - (1 - t) ** 2)
  }

  private thumbnailMotion(next: number, now: number) {
    const from = this.thumbnailPosition(now)
    if (from !== next && Math.abs(next - from) <= this.games.length / 2 && motionEnabled()) {
      return { from, at: now }
    }
  }

  // The card row and title rise linearly. The panel itself uses a different
  // motion, from 720 px below the screen, with inExpo on the return trip.
  lift(now: number) {
    return mix(this.liftFrom, Number(this.focus === 'slots'), progress(now - this.focusAt))
  }

  slide(now: number) {
    const t = progress(now - this.focusAt)
    return this.focus === 'slots' ? mix(this.slideFrom, 1, outExpo(t)) : mix(this.slideFrom, 0, inExpo(t))
  }

  header(now: number) {
    return mix(this.headerFrom, Number(this.focus === 'top'), progress(now - this.focusAt))
  }

  headerY(now: number) {
    // Keep hvc_position's original height even with the language button.
    return this.headerBaseY + this.layout.headerInset + 5 * this.header(now)
  }

  private buttonMotion(i: number, now: number) {
    const state = this.buttons.get(i)
    if (!state) return { zoom: 0, caption: 1, visible: false }
    const age = now - state.at
    const t = state.to ? outExpo(progress(age)) : inExpo(progress(age))
    // worldNodeEnabledTo and scaleTo run in parallel. On a quick reversal
    // stopping the tween preserves both the current scale and visibility.
    const visible = age >= (state.to ? 50 : 150) ? !!state.to : state.visible
    return {
      zoom: mix(state.from, state.to, t),
      caption: mix(state.caption, state.to, t),
      visible,
    }
  }

  button(i: number, now: number) {
    const motion = this.buttonMotion(i, now)
    return { scale: 1 + 0.2 * motion.zoom, caption: motion.visible ? motion.caption : 0 }
  }

  private animateButton(i: number, on: boolean, now: number) {
    const { zoom, caption, visible } = this.buttonMotion(i, now)
    this.buttons.set(i, { at: now, from: zoom, to: Number(on), caption, visible })
  }

  selectTop(i: number, now: number): Action {
    if (this.focus !== 'top' || i === this.top || i < 0 || i >= this.topCount) return
    this.startCursor(now)
    this.animateButton(this.top, false, now)
    this.top = i
    this.topAt = now
    this.animateButton(i, true, now)
    return 'move'
  }

  // sys_cursor moves all nine sprite centres and the lengths of its four
  // strips in parallel. The new parent moves with the header or card row.
  cursorFrame(now: number) {
    const top = this.focus === 'top'
    const t = outExpo(Math.max(0, (now - this.cursorAt) / 300))
    const from = this.cursorFrom
    const { stride, cardY, cardWidth, cardHeight, cardLift } = this.layout
    const x = top ? topX(this.top) : 640 + this.offset * stride
    const y = top ? this.headerY(now) : cardY - cardLift * this.lift(now)
    const width = top ? 96 : cardWidth, height = top ? 70 : cardHeight
    if (t >= 1 || this.focus === 'slots') return { x, y, width, height }
    const startY = top ? this.headerY(this.cursorAt) : cardY - cardLift * this.lift(this.cursorAt)
    return {
      x: mix(from.x, x, t),
      y: y + (from.y - startY) * (1 - t),
      width: mix(from.width, width, t),
      height: mix(from.height, height, t),
    }
  }

  cursor(now: number) { return (this.cursorFrame(now).x - 640) / this.layout.stride }

  private startCursor(now: number) {
    this.cursorFrom = this.cursorFrame(now)
    this.cursorAt = now
  }

  // Record transitions on the input event itself: two moves can arrive
  // between paints, especially while reversing a held direction.
  cardAlpha(index: number, now: number) {
    const fade = this.cards.get(index)
    return fade ? mix(fade.from, fade.to, progress(now - fade.at)) : Number(index === this.index)
  }

  private distanceTo(index: number, from: number) {
    const size = this.games.length
    let delta = wrap(index, size) - from
    if (Math.abs(delta) > size / 2) delta -= Math.sign(delta) * size
    if (Math.abs(delta) === size / 2) delta = Math.sign(index - from) * Math.abs(delta)
    return delta
  }

  selectGame(index = this.highlighted, now = performance.now()): Action {
    if (this.focus !== 'games') return
    const changed = index !== this.index
    const offset = clampOffset(this.offset + this.distanceTo(index, this.highlighted))
    const motion = this.thumbnailMotion(index, now)
    this.jumpTo(index, offset)
    this.thumbnails = motion
    if (changed) return 'move'
  }

  moveTo(index: number, now: number, repeating = false): Action {
    if (this.focus !== 'games' || !Number.isInteger(index)) return
    const next = wrap(index, this.games.length)
    if (next === this.index) return
    const delta = this.distanceTo(index, this.index)
    this.thumbnails = this.thumbnailMotion(next, now)
    // On wrap, translate both ends of the in-flight tween by one list length.
    this.from = this.position(now) + (next - this.index - delta)
    this.startCursor(now)
    this.cards.set(this.index, { at: now, from: this.cardAlpha(this.index, now), to: 0 })
    this.cards.set(next, { at: now, from: this.cardAlpha(next, now), to: 1 })
    this.offset = clampOffset(this.offset + delta)
    this.previousIndex = this.index
    this.index = next
    this.movedAt = now
    this.direction = Math.sign(delta)
    this.duration = repeating ? horizontal.games.rate : horizontal.games.delay
    return 'move'
  }

  private nextSort(now: number): Action {
    this.sort = (this.sort + 1) % sortRules.length
    this.reorder()
    this.jumpTo(0)
    this.sortAt = now
    return 'sort'
  }

  // setSort and Cancel (return to the temporary point) both set noScroll.
  private jumpTo(index: number, offset = -clip) {
    this.scroll = undefined
    this.thumbnails = undefined
    this.index = index
    this.previousIndex = -1
    this.offset = offset
    this.from = index - offset
    this.cursorAt = -Infinity
    this.cards.clear()
    this.direction = this.duration = 0
    this.movedAt = -Infinity
  }

  private changeFocus(focus: Focus, now: number): Action {
    this.startCursor(now)
    this.liftFrom = this.lift(now)
    this.slideFrom = this.slide(now)
    this.headerFrom = this.header(now)
    if (focus === 'slots') this.panel.enter(now)
    if (this.focus === 'slots') this.panel.release()
    if (this.focus === 'top' || focus === 'top') this.animateButton(this.top, focus === 'top', now)
    this.previousFocus = this.focus
    this.focus = focus
    this.focusAt = now
    this.repeatAt = Infinity
    if (focus === 'top') this.topAt = now
    return focus === 'games' ? 'back' : focus
  }

  // Undefined means the server has not yet told us which positions are free.
  setSlots(slots: Slots | undefined, hasPoint: boolean) {
    // A drag may highlight a neighbour before the selection changes.
    // Record the snapshot on its owner, independently of the next paint.
    const game = this.games[this.index]
    if (slots && !this.panel.preview) game.saveMask = slotMask(slots)
    this.panel.setSlots(slots, hasPoint, this.focus === 'slots', game.code)
  }

  selectSlot(slot: number, now: number): Action {
    if (this.focus !== 'slots') return
    this.lastInput = now
    return this.panel.select(slot, now)
  }

  private navigate(button: string, now: number, repeating = false, key = ''): Action {
    const axis = button === '←' || button === '→'
    if (axis) {
      const timing = horizontal[this.focus]
      this.repeatAt = now + (repeating ? timing.rate : timing.delay)
    }
    if (this.focus === 'slots') {
      const action = this.panel.press(button, now, key, repeating)
      return action === 'back' ? this.changeFocus('games', now) : action
    }
    if (axis) {
      const step = button === '←' ? -1 : 1
      if (this.focus === 'games') return this.moveTo(this.index + step, now, repeating)
      const next = this.top + step
      // gui_container pauses at the end of a held traversal before wrapping.
      if (repeating && (next < 0 || next === this.topCount) && this.repeats > 1) {
        this.repeats = 0
        this.repeatAt = now
        return
      }
      return this.selectTop(wrap(next, this.topCount), now)
    }
    if (this.focus === 'top') {
      if (button === '↓' || button === 'B') return this.changeFocus('games', now)
      if (button === 'A') return 'open'
      return
    }
    if (button === '↑') return this.changeFocus('top', now)
    if (button === '↓') return this.changeFocus('slots', now)
    if (button === 'SELECT') return this.nextSort(now)
    if (button === 'B' && this.pointCode) {
      const index = this.games.findIndex(game => game.code === this.pointCode)
      if (index >= 0) {
        this.jumpTo(index)
        return 'move'
      }
    }
    if (button === 'A' || button === 'START') return 'launch'
  }

  input(button: string, down: boolean, now: number, player = 1): Action {
    const key = player + ':' + button
    this.lastInput = now
    if (down) {
      if (this.pressed.has(key)) return
      this.pressed.add(key)
      if (!['←', '→', '↑', '↓'].includes(button)) return this.navigate(button, now, false, key)
      this.directions.set(key, button)
      // Keep the first direction until release, even on a diagonal press.
      if (this.directions.size > 1) return
    } else {
      this.pressed.delete(key)
      if (this.focus === 'slots') this.panel.up(key, now)
      const active = this.directions.keys().next().value
      this.directions.delete(key)
      if (key !== active) return
    }
    this.repeatAt = Infinity
    this.repeats = 0
    const direction = this.directions.values().next().value
    if (direction) return this.navigate(direction, now)
  }

  tick(now: number): Action {
    if (this.focus === 'slots') {
      const action = this.panel.tick(now)
      if (action) return action === 'back' ? this.changeFocus('games', now) : action
    }
    if (this.focus === 'slots' && !this.pressed.size && now - this.lastInput >= 300_000) {
      return this.changeFocus('games', now)
    }
    // gui_custom compares elapsed > delay, at most once per GUI frame.
    if (now <= this.repeatAt) return
    const direction = this.directions.values().next().value
    if (direction) {
      this.repeats++
      return this.navigate(direction, now, true)
    }
  }

  release() {
    this.panel.release()
    this.pressed.clear()
    this.directions.clear()
    this.repeatAt = Infinity
  }
}
