import type { SavedPoint, Slots, SuspendPoint } from './suspend.ts'

export type SlotAction = 'move' | 'click' | 'cancel' | 'back' | 'save' | 'resume' | 'resumePoint' |
  'empty' | 'lock' | 'moveSlot' | 'delete' | 'push' | 'bounce' | 'verifyHold' | undefined

type Mode = 'empty' | 'floating' | 'list' | 'move' | 'confirm'
type Effect = 'save' | 'bounce' | 'release' | 'moveSlot' | 'return' | 'delete'
type LockMotion = { kind: 'toggle', at: number, locked: boolean } | { kind: 'shake', at: number }

export const trash = 4
// sys_resume_changemode.deleteAnimation: fall, wait, shrink, wait.
export const deleteMs = 200 + 50 + 50 + 800
export const slotX = (slot: number) => 250 + 260 * slot
export const dragTarget = (slot: number) => slot === trash
  ? { x: 1106, y: 494, scale: 2 / 3 } : { x: slotX(slot) - 36, y: 520, scale: 1 }

// Match slots.masks on MiSTer. Each position sets exactly one bit, with
// protected points in the high nibble and ordinary points in the low one.
export function slotMask(slots: Slots) {
  return slots.reduce((mask, point, i) => point ? mask | ((point.locked ? 16 : 1) << i) : mask, 0)
}

const overwriteMs = 400
const isSlot = (i: number) => Number.isInteger(i) && i >= 0 && i < trash

// The panel never edits the server snapshot. Keep the two original cards
// for the short drop/swap animation even if the reply arrives mid-frame.
export class SlotPanel {
  mode: Mode = 'empty'
  slots?: Slots
  preview?: { slot: number, point: SuspendPoint }
  cursors: Record<string, number> = {}
  slot = 0
  previousSlot = 0
  slotAt = -Infinity
  private slideFrom?: ReturnType<typeof dragTarget>
  floatingSlot = 0
  floatAt = -Infinity
  source?: number
  moveAt = -Infinity
  confirmYes = false
  dialogAt = -Infinity
  dialogOutAt = -Infinity
  holdAt = -Infinity
  holdProgress = 0
  // Clover gives each card its own lock tween. Moving the cursor must not
  // cut off a previous card's animation or move it to the next position.
  readonly locks = new Map<number, LockMotion>()
  lockUntil = -Infinity
  effect?: {
    kind: Effect, at: number, from: number, to: number,
    card?: SavedPoint, other?: SavedPoint, progress: number
    fallFrom?: ReturnType<typeof dragTarget> & { openedAt: number }
  }
  private code = ''
  private hasPoint = false
  private holding?: { key: string, slot: number, id: string, check?: 'armed' | 'waiting' }

  get holdingKey() { return this.holding !== undefined }

  get saveDropMs() { return this.effect?.card ? 20 : 100 }

  // A second direction may arrive before the first slide has finished.
  // Keep the visual position separate from the selected save's identity.
  position(now: number) {
    const moving = this.mode === 'move' || this.mode === 'confirm'
    const to = moving ? dragTarget(this.slot) : { x: slotX(this.slot), y: 540, scale: 1 }
    const from = this.slideFrom
    const t = (now - this.slotAt) / (moving ? 500 : 300)
    if (!from || t >= 1) return to
    const p = Math.min(1, 1.001 * (1 - 2 ** (-10 * Math.max(0, t))))
    return {
      x: from.x + (to.x - from.x) * p,
      y: from.y + (to.y - from.y) * p,
      scale: from.scale + (to.scale - from.scale) * p,
    }
  }

  // The preview remains selectable across closing and reopening the tray.
  // It never supplies a revision for a command to MiSTer.
  landedSlot(now: number) {
    const fx = this.effect
    if (fx?.kind === 'save' && now - fx.at < this.saveDropMs) return
    return this.preview?.slot ?? (this.hasPoint && fx?.kind === 'save' ? fx.from : undefined)
  }

  private remember() {
    if (this.code && isSlot(this.slot)) this.cursors[this.code] = this.slot
  }

  occupied(slot: number) {
    return !!this.slots?.[slot] || slot === this.preview?.slot
  }

  private focus(floating: boolean, from: number) {
    // sys_resumedatalist.resetCurrent breaks ties in favour of the lower index.
    let saved = -1
    for (let i = 0; i < trash; i++) {
      if (this.occupied(i) && (saved < 0 || Math.abs(i - from) < Math.abs(saved - from))) saved = i
    }
    this.mode = this.hasPoint && (floating || saved < 0) ? 'floating' : saved < 0 ? 'empty' : 'list'
    this.previousSlot = this.slot = this.mode === 'list' ? saved : from
    this.slideFrom = undefined
    this.slotAt = -Infinity
    if (this.mode === 'floating') this.floatingSlot = from
    if (this.mode !== 'empty' && this.slots) this.remember()
    this.source = undefined
    this.confirmYes = false
  }

  setSlots(slots: Slots | undefined, hasPoint: boolean, active: boolean, code = '') {
    const newGame = this.code !== code
    const changedAt = (s: SavedPoint | null, i: number) =>
      s?.id !== this.slots?.[i]?.id || !!s?.locked !== !!this.slots?.[i]?.locked
    const changed = !slots || !this.slots || slots.some(changedAt)
    const newPoint = hasPoint !== this.hasPoint
    if (!active || !slots || newGame) {
      this.locks.clear()
    } else if (changed) {
      // Keep the original clock across the acknowledgement. On a replacement
      // or a conflicting change, the incoming snapshot wins.
      for (const [i, motion] of this.locks) {
        const card = slots[i]
        if (!changedAt(card, i)) continue
        if (!card || motion.kind !== 'toggle' || !!card.locked !== motion.locked) this.locks.delete(i)
      }
    }
    this.hasPoint = hasPoint
    this.slots = slots
    this.code = code
    if (!active) {
      this.effect = undefined
      this.release()
      return
    }
    if (newGame) {
      this.enter(Number.isFinite(this.floatAt) ? this.floatAt : 0)
      return
    }
    if (!changed && !newPoint) return
    this.release()
    const to = this.effect?.kind === 'moveSlot' ? this.effect.to : this.source ?? this.slot
    const floating = this.mode === 'floating' || newPoint
    if (!slots || (newPoint && hasPoint)) this.effect = undefined
    this.focus(floating, to)
    if (this.effect?.kind !== 'delete') this.dialogAt = this.dialogOutAt = -Infinity
  }

  enter(now: number) {
    this.release()
    this.locks.clear()
    this.effect = undefined
    this.floatAt = now
    this.dialogAt = this.dialogOutAt = -Infinity
    const index = this.cursors[this.code]
    this.focus(true, isSlot(index) ? index : 0)
  }

  leave(_now: number) {
    this.release()
  }

  release() {
    this.holding = undefined
    this.holdProgress = 0
    this.confirmYes = false
  }

  failed() {
    this.release()
    this.locks.clear()
    this.effect = undefined
    this.dialogAt = this.dialogOutAt = -Infinity
    this.focus(this.mode === 'floating', this.source ?? this.slot)
  }

  private animate(kind: Effect, at: number) {
    const from = this.source ?? this.slot, to = this.slot
    if (kind === 'bounce') {
      // The floating card hits after 100 ms. At the trash the hit is immediate.
      const impact = at + (to === trash ? 0 : 100)
      this.locks.set(from, { kind: 'shake', at: impact })
      this.lockUntil = Math.max(this.lockUntil, impact + 550)
    }
    this.effect = {
      kind, at, from, to, progress: this.holdProgress,
      fallFrom: kind === 'delete' ? { ...this.position(at), openedAt: this.slotAt } : undefined,
      card: this.slots?.[from] ?? undefined, other: this.slots?.[to] ?? undefined,
    }
  }

  private busy(now: number) {
    const fx = this.effect
    if (fx?.kind === 'delete') return now - fx.at < deleteMs
    return this.mode === 'floating' && fx?.kind === 'bounce' && now - fx.at < 300
  }

  select(slot: number, now: number): SlotAction {
    if (!this.slots || this.busy(now) || this.mode === 'empty' || this.mode === 'confirm' ||
        (!isSlot(slot) && !(this.mode === 'move' && slot === trash))) return
    if (this.mode === 'list' && !this.occupied(slot)) return 'empty'
    if (this.slot === slot) return
    this.release()
    this.effect = undefined
    this.slideFrom = this.position(now)
    this.previousSlot = this.slot
    this.slot = slot
    this.slotAt = now
    if (this.mode === 'floating') this.floatingSlot = slot
    if (this.mode !== 'move') this.remember()
    return 'move'
  }

  private direction(step: number, now: number): SlotAction {
    const count = this.mode === 'move' ? 5 : 4
    for (let i = 1; i < count; i++) {
      const next = (this.slot + count + i * step) % count
      if (this.mode !== 'list' || this.occupied(next)) return this.select(next, now)
    }
  }

  private confirm(button: string, now: number, repeating: boolean): SlotAction {
    // A held arrow from the trip to the trash must not select Delete.
    if (repeating) return
    if (button === '←' || button === '→') {
      this.confirmYes = !this.confirmYes
      return 'move'
    }
    if (button === 'B' || button === 'no' || (button === 'A' && !this.confirmYes)) {
      this.mode = 'move'
      this.dialogOutAt = now
      return 'cancel'
    }
    if (button !== 'A' && button !== 'yes') return
    // A second touch must land on the visible button, after the slide-in.
    if (button === 'yes' && now - this.dialogAt < 200) return
    const card = this.source !== undefined && this.slots?.[this.source]
    if (!card || card.locked || this.slot !== trash) return 'empty'
    this.animate('delete', now)
    this.dialogOutAt = now
    this.mode = 'move'
    return 'delete'
  }

  private drop(button: string, now: number): SlotAction {
    const from = this.source
    if (from === undefined || !this.slots?.[from]) return
    if (button === 'B' || button === 'SELECT' || (button === 'A' && this.slot === from)) {
      this.animate('return', now)
      this.focus(false, from)
      return button === 'A' ? 'click' : 'cancel'
    }
    if (button !== 'A') return
    if (this.slot !== trash) {
      this.animate('moveSlot', now)
      return 'moveSlot'
    }
    if (this.slots[from].locked) {
      this.animate('bounce', now)
      return 'bounce'
    }
    this.confirmYes = false
    this.dialogOutAt = -Infinity
    this.dialogAt = now
    this.mode = 'confirm'
    return 'click'
  }

  press(button: string, now: number, key = button, repeating = false): SlotAction {
    if (this.busy(now)) return
    if (this.mode === 'confirm') return this.confirm(button, now, repeating)
    if (button === '←' || button === '→') return this.direction(button === '←' ? -1 : 1, now)
    if (this.mode === 'move') return this.drop(button, now)
    if (button === 'B' || button === '↑') {
      this.release()
      if (this.mode !== 'list' || !this.hasPoint) return 'back'
      this.focus(true, this.floatingSlot)
      this.floatAt = now
      return 'cancel'
    }
    if (this.mode === 'floating') {
      if (button === '↓' && this.slots?.some(Boolean)) {
        this.release()
        this.focus(false, this.slot)
        this.floatAt = now
        return 'move'
      }
      if (this.holding) return
      if (button === 'START') return 'resumePoint'
      if (button !== 'A') return
      if (!this.slots) return 'empty'
      const card = this.slots[this.slot]
      if (!card || card.locked) {
        const action = card ? 'bounce' : 'save'
        this.animate(action, now)
        return action
      }
      this.effect = undefined
      this.holding = { key, slot: this.slot, id: card.id }
      this.holdAt = now
      return 'push'
    }
    const card = this.slots?.[this.slot]
    if (button === 'A' || button === 'START') return card ? 'resume' : 'empty'
    if (!card) return
    if (button === '↓') {
      this.effect = undefined
      this.locks.set(this.slot, { kind: 'toggle', at: now, locked: !card.locked })
      this.lockUntil = Math.max(this.lockUntil, now + 250)
      return 'lock'
    }
    if (button === 'SELECT') {
      this.effect = undefined
      this.mode = 'move'
      this.source = this.previousSlot = this.slot
      this.slideFrom = undefined
      this.moveAt = this.slotAt = now
      return 'click'
    }
  }

  up(key: string, now: number) {
    if (this.holding?.key !== key) return
    this.animate('release', now)
    this.release()
  }

  // A stalled connection can delay key-up beyond the overwrite timer. For
  // remote pads require a fresh, ordered snapshot after the threshold.
  guardRemoteHold() {
    if (this.holding) this.holding.check = 'armed'
  }

  receivedSnapshot() {
    if (this.holding?.check === 'waiting') this.holding.check = undefined
  }

  tick(now: number): SlotAction {
    if (!this.holding) return
    const card = this.slots?.[this.slot]
    if (this.mode !== 'floating' || this.slot !== this.holding.slot ||
        card?.id !== this.holding.id || card.locked) {
      this.release()
      return
    }
    this.holdProgress = Math.min(1, Math.max(0, now - this.holdAt) / overwriteMs)
    if (this.holdProgress === 1) {
      if (this.holding.check === 'waiting') return
      if (this.holding.check === 'armed') {
        this.holding.check = 'waiting'
        return 'verifyHold'
      }
      this.animate('save', now)
      this.release()
      return 'save'
    }
  }
}
