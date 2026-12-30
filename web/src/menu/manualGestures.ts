type Point = { x: number, y: number }
type Contact = Point & { time: number }
type View = Point & { scale: number }

const center = { x: 0, y: 0 }
const fit = { ...center, scale: 1 }
const clamp = (n: number, limit: number) => limit === 0 ? 0 : Math.max(-limit, Math.min(n, limit))
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

// Coordinates are CSS pixels relative to the centre of the reading area.
// The canvas resolution is independent of the page geometry.
export class ManualGestures {
  view = fit
  width = 0
  height = 0
  private stageWidth = 0
  private stageHeight = 0
  private contacts = new Map<number, Contact>()
  private pinch?: { focus: Point, span: number, view: View }
  private drag?: { start: Contact, view: View, moved: boolean }
  private tap?: Contact
  private velocity = center

  get active() { return this.contacts.size > 0 }
  get zoomed() { return this.view.scale > 1 }
  has(id: number) { return this.contacts.has(id) }

  private limits(scale: number) {
    return {
      x: Math.max(0, (this.width * scale - this.stageWidth) / 2),
      y: Math.max(0, (this.height * scale - this.stageHeight) / 2),
    }
  }

  bounded({ x, y, scale }: View): View {
    const limit = this.limits(scale)
    return { x: clamp(x, limit.x), y: clamp(y, limit.y), scale }
  }

  layout(width: number, height: number, ratio: number, newPage: boolean) {
    this.cancel()
    const oldHeight = this.height
    this.stageWidth = width
    this.stageHeight = height
    this.height = Math.min(width / ratio, height)
    this.width = this.height * ratio
    const factor = this.height / (oldHeight || 1)
    const { x, y, scale } = this.view
    // Keep the reading position on rotation. New pages start at the top.
    this.view = newPage ? this.bounded({ x: Infinity, y: Infinity, scale })
      : this.bounded({ x: x * factor, y: y * factor, scale })
  }

  pan(dx: number, dy: number) {
    const { x, y, scale } = this.view
    this.view = this.bounded({ x: x + dx, y: y + dy, scale })
  }

  // Keep the same point on the paper under the moving midpoint, even when
  // one finger stays still. Always measure from the start of this pinch.
  zoom(scale: number, focus: Point, target = focus, from = this.view) {
    scale = Math.min(5, Math.max(1, scale))
    this.view = this.bounded({
      scale,
      x: target.x + (from.x - focus.x) * scale / from.scale,
      y: target.y + (from.y - focus.y) * scale / from.scale,
    })
  }

  toggle(focus?: Point) {
    if (this.zoomed) this.view = fit
    else if (focus) this.zoom(2, focus)
    else this.view = this.bounded({ ...fit, scale: 2, y: Infinity })
  }

  cancel() {
    this.contacts.clear()
    this.tap = this.drag = this.pinch = undefined
    this.velocity = center
    this.view = this.bounded(this.view)
  }

  private beginPinch() {
    const [a, b] = this.contacts.values()
    this.drag = this.tap = undefined
    this.velocity = center
    this.view = this.bounded(this.view)
    this.pinch = { focus: midpoint(a, b), span: Math.max(12, distance(a, b)), view: this.view }
  }

  down(id: number, p: Contact) {
    this.contacts.set(id, p)
    if (this.contacts.size >= 2) return this.beginPinch()
    this.velocity = center
    this.drag = { start: p, view: this.view, moved: false }
  }

  move(id: number, p: Contact) {
    const last = this.contacts.get(id)
    if (!last) return
    this.contacts.set(id, p)
    if (this.pinch) {
      const [a, b] = this.contacts.values()
      const { view, span, focus } = this.pinch
      this.zoom(view.scale * Math.max(12, distance(a, b)) / span, focus, midpoint(a, b), view)
      return
    }
    const dx = p.x - last.x, dy = p.y - last.y
    const dt = p.time - last.time
    if (dt > 80) this.velocity = center
    else if (dx || dy || dt > 16) {
      const interval = Math.max(8, dt)
      const weight = Math.min(1, interval / 40)
      this.velocity = {
        x: clamp(this.velocity.x * (1 - weight) + weight * dx / interval, 3),
        y: clamp(this.velocity.y * (1 - weight) + weight * dy / interval, 3),
      }
    }
    // After lifting one finger, continue panning without arming a swipe.
    if (!this.drag) return this.pan(dx, dy)
    const { start, view } = this.drag
    const x = p.x - start.x, y = p.y - start.y
    if (distance(p, start) > 8) this.drag.moved = true
    // Incremental deltas let the page follow a reversal immediately at a stop.
    this.pan(dx, dy)
    if (this.atEdge(view, x)) {
      // Give a page turn some resistance, then spring back on release.
      const pull = Math.max(0, Math.abs(x) - Math.abs(y))
      this.view.x = view.x + Math.sign(x) * 88 * Math.tanh(pull / 180)
    }
  }

  private atEdge(view: View, dx: number) {
    return this.limits(view.scale).x - Math.sign(dx) * view.x < 1
  }

  up(id: number, p: Contact) {
    if (!this.contacts.has(id)) return
    this.move(id, p)
    this.contacts.delete(id)
    if (this.contacts.size >= 2) return this.beginPinch()
    this.pinch = undefined
    if (this.active) return
    const drag = this.drag
    this.drag = undefined
    const released = this.view
    this.view = this.bounded(released)
    const tap = this.tap
    this.tap = undefined
    if (drag) {
      const { start, view, moved } = drag
      if (!moved && p.time - start.time < 280) {
        if (tap && p.time - tap.time < 320 && distance(tap, p) < 32) this.toggle(p)
        else this.tap = p
        return
      }
      const dx = p.x - start.x, dy = p.y - start.y
      const flick = Math.abs(dx) >= 26 && this.velocity.x * Math.sign(dx) > 0.55
      const threshold = Math.min(100, Math.max(48, this.stageWidth * 0.1))
      if (this.atEdge(view, dx) && Math.abs(dx) > 1.5 * Math.abs(dy) &&
          (Math.abs(dx) >= threshold || (!this.zoomed && flick))) {
        return { turn: -Math.sign(dx) }
      }
    }
    if (this.view.scale < 1.04) this.view = fit
    else if (released.x === this.view.x && Math.hypot(this.velocity.x, this.velocity.y) > 0.15) {
      return { velocity: this.velocity }
    }
  }
}
