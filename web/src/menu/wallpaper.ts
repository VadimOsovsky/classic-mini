import type { menuLayout } from './layout.ts'

type Context = CanvasRenderingContext2D
type Picture = { rows: string[], direction: string }
export interface WallpaperArt {
  characters: HTMLImageElement
  palette: string[]
  groups: Record<string, Picture[]>
  mask: string[]
}

const random = (n: number) => Math.floor(Math.random() * n)
const chance = (n: number) => random(n) === 0
const pause = () => (1 + random(2)) * 32
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const ease = (x: number) => x >= 1 ? 1 : 1 - Math.cos(clamp(x) * Math.PI / 2)
const slide = (x: number) => ease(ease(x))
const red = '#af4a46', green = '#527e20'

// Clover's character commands advance one frame at a time at 60 Hz.
const jump = [12, 10, 8, 8, 8, 8, 8, 8, 8, 8, 7, 7, 7, 7, 6, 6, 6, 5, 5, 0,
  0, -5, -5, -6, -6, -6, -7, -7, -7, -7, -8, -8, -8, -8, -8, -8, -8, -8, -10, -12]
const bump = [4, 16, 24, 28, 28, 28, 28, 24, 20, 12, 4, 0, -4, 0]
const walk = [1, 2, 3, 2]
const back = [2, 3, 1, 2]
const block = [0, 0, 0, 1, 2, 1]

class Runner {
  x = 0
  y = 0
  previousX: number
  previousY = 0
  wait: number
  direction: number
  steps: number
  laps = 0
  jumps = 0
  private airborne = 0
  private pose = 0
  private ticks = 0

  private readonly side: number
  constructor(side: number, wait: number) {
    this.side = side
    this.previousX = this.x = side * 640
    this.direction = -side
    this.steps = -side * 4
    this.wait = wait
  }

  get hidden() { return this.wait > 0 && Math.abs(this.x) === 640 }
  get sprite() {
    if (this.airborne) return 4
    if (this.wait || !this.pose) return 0
    if (this.pose === 0.8) return back[Math.floor(this.ticks / 14) % 4]
    return walk[Math.floor(this.ticks / (this.laps ? 3 : 4)) % 4]
  }

  advance() {
    const speed = this.laps ? 8 : this.steps
    if (speed !== this.pose || this.wait) this.ticks = 0
    else this.ticks++
    this.pose = speed
    if (this.wait) return
    if (speed) this.direction = speed === 0.8 ? -1 : Math.sign(speed)
    this.x += speed
    if (Math.abs(this.x) <= 640) return
    if (this.laps && --this.laps) {
      // Wrap without interpolating across the whole screen.
      this.previousX = this.x = -640
      return
    }
    this.x = this.side * 640
    this.steps = -this.side * 4
    this.wait = (1 + random(8)) * 60
  }

  leap() {
    this.y += jump[this.airborne++]
    if (this.airborne === jump.length) {
      this.airborne = this.y = 0
      this.jumps--
    }
    return this.y >= 138 && this.airborne <= 19
  }
}

// Enter from opposite sides, take turns hitting the switch, then chase
// across the screen three times if the two come within 32 sprite pixels.
export class Chase {
  mario = new Runner(-1, (6 + random(4)) * 60)
  luigi = new Runner(1, 60)
  private on = true
  private hit = -Infinity
  private frame = 0
  color = ''
  previous = ''
  get sinceHit() { return this.frame - this.hit }
  get blockY() { return bump[this.sinceHit] ?? 0 }
  get blockFrame() {
    const age = this.sinceHit
    return age < 26 ? [1, 2, 1, 0][Math.floor(age / 2) % 4] :
      block[Math.floor((Number.isFinite(age) ? age - 26 : this.frame) / 8) % 6]
  }

  private move(r: Runner, other: Runner) {
    r.previousX = r.x
    r.previousY = r.y
    const mario = r === this.mario
    if (r.wait && --r.wait) return
    if (!r.laps && !r.jumps) {
      if (!other.hidden && Math.abs(r.x - other.x) < 128) {
        other.wait = 0
        r.laps = other.laps = 3
      } else if (r.x === 0 && mario !== this.on && (mario || other.hidden)) {
        r.jumps = mario && chance(4) ? 3 : 1
      } else if (mario) {
        if (other.hidden && this.on && r.steps > 0 && (r.x > -320 || chance(32))) r.steps = -4
        if (!other.hidden && chance(64)) r.wait = pause()
        if (!other.hidden && r.steps < 0 && chance(64)) r.steps = 4
      } else if (other.hidden) {
        if (!this.on && r.x < 480) r.steps = 0
      } else if (chance(32) || (r.steps < 0 && (r.x - other.x < 256 || r.x < 160))) {
        r.steps = [0, 4, 0.8][random(3)]
        if (!r.steps) r.wait = pause()
      }
    }
    if (r.jumps) {
      if (r.leap() && this.sinceHit > 26) {
        this.previous = this.color
        this.color = mario ? red : green
        this.hit = this.frame
      }
      if (!r.y) {
        this.on = mario
        if (mario) r.wait = r.jumps ? 1 : 30
        else r.laps = 1
      }
      return
    }
    r.advance()
    if (!mario && r.x === 0 && r.laps === 1 && this.on && chance(4)) r.jumps = 1
  }

  tick() {
    this.frame++
    this.move(this.mario, this.luigi)
    this.move(this.luigi, this.mario)
  }
}

const angles: Record<string, number> = { 1: 225, 2: 270, 3: 315, 4: 180, 6: 0, 7: 135, 8: 90, 9: 45 }
function heading(directions: string) {
  const d = directions[random(directions.length)]
  const degrees = d === 'A' ? 90 - random(181) : d === 'B' ? 90 + random(181)
    : d === 'L' ? 135 + random(91) : d === 'R' ? 45 - random(91) : angles[d] ?? random(360)
  return degrees * Math.PI / 180
}

// Include the entire console catalogue, even before the first game is played.
export class Pictures {
  private remaining: Picture[] = []
  private last?: Picture
  next(groups: WallpaperArt['groups']) {
    if (!this.remaining.length) this.remaining = Object.values(groups).flat()
    let i = random(this.remaining.length)
    if (this.remaining[i] === this.last) i = (i + 1) % this.remaining.length
    this.last = this.remaining.splice(i, 1)[0]
    return this.last
  }
}

function drift(picture: Picture, palette: string[]) {
  const angle = heading(picture.direction), speed = 50 + random(21)
  const vx = speed * Math.cos(angle), vy = -speed * Math.sin(angle)
  const distanceX = 250 + random(101), distanceY = 100 + random(101)
  const duration = 2.5 + Math.min(distanceX / Math.abs(vx), distanceY / Math.abs(vy))
  const dots = picture.rows.flatMap((row, y) => Array.from(row, (pixel, x) => ({
    color: palette[pixel.charCodeAt(0) - 32],
    x: x - row.length / 2, y: y - picture.rows.length / 2,
    delay: random(257) / 512,
  })).filter(dot => dot.color))
  return {
    age: 0, duration: duration + 1,
    draw(ctx: Context, layout: ReturnType<typeof menuLayout>, shake: number, closing: number) {
      const { centerY, height, footerY, headerInset } = layout
      const scaleX = ctx.canvas.width / 1280, scaleY = ctx.canvas.height / height
      const available = footerY - 95 - headerInset
      const pitch = Math.min(16, (available - 32) / picture.rows.length)
      const range = (available - pitch * picture.rows.length) / 2
      // Snap the moving origin once. The entire grid then travels together,
      // with shared edges fixed in device pixels even at fractional scales.
      const dx = Math.round((640 + (this.age - 2.5) * vx) * scaleX)
      const dy = Math.round((centerY + Math.max(-range, Math.min(range, (this.age - 2.5) * vy)) - shake) * scaleY)
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, dx, dy)
      for (const dot of dots) {
        const t = this.age - dot.delay
        const volume = clamp(2 * Math.min(t, duration - t, 0.5 + dot.delay - closing))
        if (!volume) continue
        const size = volume === 1 ? 1 : 1.23 * 24 / 26 * (1 - Math.cos(volume * 1.2 * Math.PI)) / 2
        const inset = (1 - size) / 2
        const left = Math.round((dot.x + inset) * pitch * scaleX)
        const top = Math.round((dot.y + inset) * pitch * scaleY)
        const right = Math.round((dot.x + 1 - inset) * pitch * scaleX)
        const bottom = Math.round((dot.y + 1 - inset) * pitch * scaleY)
        ctx.fillStyle = dot.color
        ctx.fillRect(left, top, right - left, bottom - top)
      }
      ctx.restore()
    },
  }
}

export const idleDelay = 60_000
const halfSlide = 400
const firstPicture = 204

export class Wallpaper {
  private start: number
  private pictures: Pictures
  private exit = Infinity
  private frame = 0
  private chase = new Chase()
  private picture?: ReturnType<typeof drift>
  private introLayout?: ReturnType<typeof menuLayout>

  constructor(ms: number, pictures = new Pictures()) {
    this.start = ms
    this.pictures = pictures
  }

  wake(ms: number) {
    // Retrace an unfinished entrance from its current position.
    if (!Number.isFinite(this.exit)) this.exit = ms - Math.max(0, 2 * halfSlide - (ms - this.start))
  }

  finished(ms: number) { return ms >= this.exit + 2 * halfSlide }

  // Between the slide and the first picture only the block and Luigi move.
  // Leave the static menu intact. A resize replaces the layout and clears the canvas.
  clearIntro(ctx: Context, layout: ReturnType<typeof menuLayout>, ms: number) {
    if (this.introLayout !== layout || ms >= this.exit ||
        ms - this.start >= halfSlide + firstPicture * 1000 / 60) return false
    ctx.fillRect(606, layout.footerY - 258, 68, 68)
    // Clear across the fractional top edge of the footer before repainting it.
    ctx.fillRect(0, layout.footerY - 66, 1280, 68)
    return true
  }

  draw(ctx: Context, art: WallpaperArt, layout: ReturnType<typeof menuLayout>, ms: number) {
    const elapsed = ms - this.start
    const phase = Math.min(elapsed, 2 * halfSlide - (ms - this.exit)) / halfSlide
    const { extra, footerY, headerInset } = layout
    const travel = 600 + extra / 2
    const chase = this.chase
    // Sample between adjacent 60 Hz commands. Flooring a slightly early
    // refresh used to leave a runner still, then move it twice on the next one.
    const time = (Math.min(ms, this.exit + halfSlide) - this.start - halfSlide) * 60 / 1000
    const target = Math.ceil(time - 1e-8)
    const lag = clamp(target - time)
    // Skip suspended time if the browser stopped delivering frames.
    this.frame = Math.max(this.frame, target - 600)
    while (this.frame < target) {
      this.frame++
      chase.tick()
      if (this.picture) {
        this.picture.age += (chase.sinceHit < 26 ? 0.65 : 1) / 60
        if (this.picture.age >= this.picture.duration) this.picture = undefined
      }
      if (!this.picture && this.frame >= firstPicture && ms < this.exit)
        this.picture = drift(this.pictures.next(art.groups), art.palette)
    }

    this.introLayout = phase >= 2 && this.frame < firstPicture ? layout : undefined
    ctx.save()
    ctx.beginPath()
    const top = 95 + headerInset
    ctx.rect(0, top, 1280, footerY - top + 1)
    ctx.clip()
    const closing = Math.max(0, (ms - this.exit - halfSlide) / 1000)
    ctx.globalAlpha = 1 - clamp(closing / 0.25)
    if (chase.color) {
      const switching = chase.sinceHit < 15
      const base = switching ? chase.previous : chase.color
      if (base) {
        ctx.fillStyle = base
        ctx.fillRect(0, 0, 1280, layout.height)
      }
      if (switching) {
        ctx.fillStyle = chase.color
        const index = Math.floor(chase.sinceHit / 15 * 13)
        const cell = Math.max(64, Math.ceil((footerY - top) / 9))
        for (let y = 0; y < 9; y++) {
          const row = art.mask[index * 9 + y]
          for (let x = 0; x < 21; x++) {
            if (row[x] !== ' ') ctx.fillRect(640 + (x - 10.5) * cell, footerY - (9 - y) * cell, cell, cell)
          }
        }
      }
    }
    ctx.globalAlpha = 1
    this.picture?.draw(ctx, layout, chase.blockY / 2, closing)
    const floor = footerY + travel * slide(2 - phase)
    if (phase > 1) {
      ctx.drawImage(art.characters, chase.blockFrame * 18, 35, 16, 16,
        608, floor - 256 - chase.blockY, 64, 64)
      for (const runner of [chase.luigi, chase.mario]) {
        if (runner.hidden) continue
        const x = 640 + Math.round(runner.x - (runner.x - runner.previousX) * lag)
        const y = Math.round(runner.y - (runner.y - runner.previousY) * lag)
        ctx.save()
        ctx.translate(x, floor - y)
        ctx.scale(runner.direction, 1)
        ctx.drawImage(art.characters, runner.sprite * 18, runner === chase.mario ? 1 : 18,
          16, 16, -32, -64, 64, 64)
        ctx.restore()
      }
    }
    ctx.restore()
    return travel * slide(phase)
  }
}
