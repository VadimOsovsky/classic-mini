// Distances are in card strides. Keep the centre unwrapped through a drag
// so crossing the end of the catalogue never changes the finger's anchor.
export class CarouselScroll {
  position: number
  private readonly origin: number
  private lastTime: number
  private velocity = 0
  private glide?: { from: number, to: number, start: number, duration: number }

  constructor(position: number, time: number) {
    this.position = this.origin = position
    this.lastTime = time
  }

  drag(distance: number, time: number) {
    const next = this.origin + distance
    const dt = time - this.lastTime
    // Smooth noisy motion samples, including a stationary release after a pause.
    if (dt > 100) this.velocity = 0
    else if (dt > 0) {
      const weight = 1 - Math.exp(-dt / 40)
      this.velocity += weight * ((next - this.position) / dt - this.velocity)
    }
    this.lastTime = time
    this.position = next
  }

  release(now: number, animate: boolean) {
    const speed = Math.abs(this.velocity)
    const drag = this.position - this.origin
    // A short flick advances one card. Limit extra travel on very fast,
    // short movements and don't extrapolate when reduced motion is enabled.
    const travel = !animate || speed < 0.001 ? 0 :
      Math.sign(this.velocity) * Math.min(6, speed * 180, Math.abs(drag) * 2.5)
    // All four cursor positions are half-integers. Land on the same grid
    // regardless of speed, display refresh rate or dropped frames.
    let to = Math.floor(this.position + travel) + 0.5
    if (Math.abs(drag) >= 0.25 && to === this.origin && drag * this.velocity >= 0) to += Math.sign(drag)
    const distance = Math.abs(to - this.position)
    if (!animate || distance < 0.001) {
      this.position = to
      return
    }
    const duration = Math.max(140, Math.min(600, 3 * distance / Math.max(speed, 0.006)))
    this.glide = { from: this.position, to, start: now, duration }
  }

  get moving() { return !!this.glide }

  tick(now: number) {
    if (!this.glide) return
    const { from, to, start, duration } = this.glide
    const t = Math.max(0, Math.min(1, (now - start) / duration))
    this.position = to + (from - to) * (1 - t) ** 3
    if (t === 1) this.glide = undefined
  }
}
