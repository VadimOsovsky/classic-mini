import type { Art, Game, Language } from './types.ts'
import { menuLanguage, regionalTitle, regions, returnToMenu, type Region } from './language.ts'
import { Navigation, type Action, type Selection } from './navigation.ts'
import { drawHome, drawPlaying, drawReturnButton, entries, manualHit, pointHit, type Slots, type SuspendPoint } from './home.ts'
import { pointErasure, slotTarget } from './suspend.ts'
import { deleteMs } from './slots.ts'
import { carouselHit, expandGame } from './carousel.ts'
import { blackOutMs } from './motion.ts'
import { Panel, type DisplayMode } from './panel.ts'
import { sound } from './audio.ts'
import { menuLayout } from './layout.ts'
import { idleDelay, Pictures, Wallpaper } from './wallpaper.ts'

type History = Record<string, { playCount: number, recent: number }>
export type Settings = { language: Language, display: DisplayMode, toggles: boolean[], sort: number }
export type MenuCommand = { type: 'manual' } | { type: 'region', region: Region } | { type: 'slots', verifyHold?: boolean } |
  { type: 'settings' } |
  { type: 'launch' | 'resumePoint' } |
  { type: 'save' | 'resume' | 'lock' | 'delete', slot: number, id: string } |
  { type: 'move', slot: number, id: string, dest: number, other: string }

export class Menu {
  private ctx: CanvasRenderingContext2D
  private art: Art
  private nav: Navigation
  private panel?: Panel
  private leavingPanel?: Panel
  private point?: SuspendPoint
  private erasure?: ReturnType<typeof pointErasure>
  private launch?: { blackAt: number, onBlack: () => void }
  private request: (command: MenuCommand) => void
  editPending = false
  private saving?: { slot: number, point: SuspendPoint, before: Slots }
  get savePending() { return !!this.saving }
  private options: Panel['options'] = { display: 'rgb', toggles: [true, false, false] }
  private frame?: number
  private lastIdleFrame?: string
  private idleSince = 0
  private wallpaper?: Wallpaper
  private pictures = new Pictures()
  private touching = false
  private previewWallpaper = false
  private hints: ReturnType<typeof drawHome> = []
  private saveTimer?: number
  private storageKey: string
  private onMini = false
  private originals: Map<string, Game>

  constructor(canvas: HTMLCanvasElement, art: Art, games: Game[], request: (command: MenuCommand) => void) {
    this.request = request
    this.ctx = canvas.getContext('2d', { alpha: false })!
    this.ctx.imageSmoothingEnabled = false
    this.art = art
    this.originals = new Map(games.map(game => [game.code, game]))
    this.storageKey = 'classic-mini.' + art.model
    // Match the observed Famicom catalogue order until the user chooses another.
    let initial: Selection & { history?: History, display?: DisplayMode, language?: Language, toggles?: boolean[],
      cursors?: Record<string, number> } = { sort: art.model === 'famicom' ? 1 : 0 }
    try {
      const saved = localStorage.getItem(this.storageKey)
      if (saved) initial = { ...initial, ...JSON.parse(saved) }
    } catch { /* Storage may be disabled in a private tab. */ }
    art.setLanguage(menuLanguage(art.model, initial.language))
    canvas.lang = art.language
    // Earlier clients stored both consoles' analog setting as 'rf'.
    if (art.model === 'nes' && (initial.display === 'av' || initial.display === 'rf')) this.options.display = 'av'
    if (art.model === 'famicom' && initial.display === 'rf') this.options.display = 'rf'
    if (initial.toggles?.length === 3 && Array.isArray(initial.toggles) &&
      initial.toggles.every(v => typeof v === 'boolean')) this.options.toggles = initial.toggles
    const catalogue = games.map(game => {
      const saved = initial.history?.[game.code]
      return {
        ...game,
        playCount: saved && Number.isSafeInteger(saved.playCount) && saved.playCount > 0 ? saved.playCount : 0,
        recent: saved && Number.isSafeInteger(saved.recent) && saved.recent > 0 ? saved.recent : 0,
      }
    })
    this.nav = new Navigation(art.model, catalogue, initial, menuLayout(canvas.width, canvas.height))
    if (initial.cursors) {
      for (const { code } of games) {
        const n = initial.cursors[code]
        if (Number.isInteger(n) && n >= 0 && n < 4) this.nav.panel.cursors[code] = n
      }
    }
    this.describe()
  }

  private describe() {
    this.ctx.canvas.setAttribute('aria-label', this.nav.games[this.nav.index].name)
  }

  get code() { return this.nav.games[this.nav.index].code }
  get display() { return this.region === 'dendy' ? 'av' : this.options.display }
  get region() { return this.options.region ?? regions[this.art.model][0] }

  get settings(): Settings {
    // Dendy forces AV for playback without changing the saved Japanese display mode.
    const { display, toggles } = this.options
    return { display, language: this.art.language, toggles: [...toggles], sort: this.nav.sort }
  }

  applySettings(settings: Settings) {
    const { display, language, toggles, sort } = settings
    this.options.display = display
    this.options.toggles = [...toggles]
    this.art.setLanguage(language)
    this.ctx.canvas.lang = this.art.language
    if (sort !== this.nav.sort) {
      this.nav.sort = sort
      this.nav.refreshTitles()
    }
    this.lastIdleFrame = undefined
    if (!this.onMini) {
      this.onMini = true
      this.save()
    }
  }

  setRegion(region: Region) {
    if (this.region === region || !regions[this.art.model].some(choice => choice === region)) return
    this.options.region = region
    // Both Famicom regions use the same Japanese catalogue and instruction booklets.
    if (this.art.model === 'famicom') return this.setSlots()
    for (const game of this.nav.games) {
      const stock = this.originals.get(game.code)!
      const name = regionalTitle(game.code, region, stock.europeanName)
      game.name = name ?? stock.name
      game.title = name?.toLowerCase() ?? stock.title
      game.useEuropeanCover = region === 'eu'
    }
    this.nav.refreshTitles()
    this.setSlots()
    this.describe()
  }
  manual() {
    const game = this.nav.games[this.nav.index]
    return { code: game.code, title: game.name, region: this.region, palBooklets: game.palBooklets,
      manual: game.manual, europeanManuals: game.europeanManuals,
      language: this.art.language, back: this.art.text('sys_manual_hud_Back') }
  }

  get activePoint() { return this.point?.code === this.code ? this.point : undefined }

  beginLaunch(onBlack: () => void) {
    // sys_home_floating_cards leaves 200 ms for the smoke before fadeOut.
    this.launch = { blackAt: performance.now() + (this.erasure ? 200 : 0) + blackOutMs, onBlack }
    this.lastIdleFrame = undefined
    this.visible(true)
  }

  cancelLaunch() {
    this.launch = undefined
    this.lastIdleFrame = undefined
  }

  // Hide only the visual. If launch fails the paused game is still valid.
  discardOnLaunch() {
    if (!this.point) return
    this.erasure = pointErasure(this.nav, this.point, performance.now())
    if (this.erasure) sound('smoke')
    this.lastIdleFrame = undefined
  }

  setPoint(point?: SuspendPoint) {
    if (this.saving) return
    this.erasure = undefined
    this.point = point
    this.nav.pointCode = point?.code
    this.setSlots(this.nav.slots)
  }

  setMasks(masks: Record<string, number>) {
    for (const game of this.nav.games) {
      const pending = this.saving?.point.code === game.code ? 1 << this.saving.slot : 0
      game.saveMask = (masks[game.code] ?? 0) | pending
    }
    this.lastIdleFrame = undefined
  }

  beginSave(slot: number) {
    const point = this.activePoint, before = this.nav.slots
    if (!point || !before) return
    this.saving = { slot, point, before }
    // Keep the rollback data outside navigation. Back now works exactly
    // like Back from the normal list, even during the first drop frame.
    this.point = undefined
    this.nav.pointCode = undefined
    this.setSlots(before)
  }

  finishSave() {
    const pending = this.saving
    this.saving = undefined
    this.nav.panel.preview = undefined
    this.lastIdleFrame = undefined
    return pending
  }

  restoreSave(point: SuspendPoint, slot: number, before?: Slots) {
    this.focusGame(point.code)
    this.nav.panel.cursors[point.code] = slot
    this.setPoint(point)
    this.setSlots(before)
    this.press('↓')
  }

  failed() {
    const pending = this.finishSave()
    if (pending) return this.restoreSave(pending.point, pending.slot, pending.before)
    this.nav.panel.failed()
    this.lastIdleFrame = undefined
  }

  setSlots(slots?: Slots) {
    const preview = this.saving?.point.code === this.code ? this.saving : undefined
    this.nav.panel.preview = preview
    this.nav.setSlots(slots ?? preview?.before, !!this.activePoint)
    this.lastIdleFrame = undefined
  }

  receiveSlots(slots: Slots) {
    this.setSlots(slots)
    this.nav.panel.receivedSnapshot()
  }

  save = () => {
    window.clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    const { games, offset } = this.nav
    const history: History = {}
    for (const { code, playCount, recent } of games) {
      if (playCount && recent) history[code] = { playCount, recent }
    }
    try {
      const { cursors } = this.nav.panel
      localStorage.setItem(this.storageKey, JSON.stringify({ code: this.code, offset, history, cursors,
        ...(this.onMini ? {} : this.settings) }))
    } catch { /* Keep selection in memory. */ }
  }

  played(code: string) {
    const { games, sort, offset } = this.nav
    const game = games.find(item => item.code === code)
    if (!game) return
    game.playCount = (game.playCount ?? 0) + 1
    game.recent = Math.max(...games.map(item => item.recent ?? 0)) + 1
    // focusGame re-sorts when the new scene is shown. Keep the outgoing
    // card in its original position if the core answered during expansion.
    if (!this.launch && (sort === 2 || sort === 3)) {
      const { cursors } = this.nav.panel
      this.nav = new Navigation(this.art.model, games, { code: this.code, sort, offset }, this.nav.layout)
      this.nav.panel.cursors = cursors
    }
    this.save()
  }

  // Close any open panel even if an existing session has no known game ID.
  focusGame(code?: string) {
    this.wallpaper = undefined
    this.idleSince = performance.now()
    const { games, sort, offset } = this.nav
    if (!games.some(game => game.code === code)) code = this.code
    this.panel = this.leavingPanel = undefined
    const { cursors } = this.nav.panel
    this.nav = new Navigation(this.art.model, games, { code, sort, offset }, this.nav.layout)
    this.nav.panel.cursors = cursors
    this.describe()
    this.lastIdleFrame = undefined
  }

  visible(on: boolean) {
    if (on && this.frame === undefined) {
      this.idleSince = performance.now()
      this.lastIdleFrame = undefined
      this.render(performance.now())
    } else if (!on && this.frame !== undefined) {
      this.wallpaper = undefined
      cancelAnimationFrame(this.frame)
      this.frame = undefined
      this.release()
    }
  }

  get height() { return this.nav.layout.height }

  manualHit(x: number, y: number) {
    return manualHit(x, y - this.nav.layout.headerInset)
  }

  resize(width: number, height: number) {
    const { canvas } = this.ctx
    if (!width || !height || (canvas.width === width && canvas.height === height)) return false
    canvas.width = width
    canvas.height = height
    this.nav.layout = menuLayout(width, height)
    this.ctx.setTransform(width / 1280, 0, 0, height / this.height, 0, 0)
    this.ctx.imageSmoothingEnabled = false
    this.lastIdleFrame = undefined
    // Resizing clears the bitmap. ResizeObserver runs after the animation
    // frame, so repaint now without ticking input or starting a second loop.
    if (this.frame !== undefined && !this.launch) this.drawMenu(performance.now())
    return true
  }

  get isDisk() {
    return this.art.model === 'famicom' && !!this.nav.games[this.nav.index].disk
  }

  showPlaying(button: HTMLButtonElement, disk: HTMLButtonElement) {
    this.visible(false)
    drawPlaying(this.ctx, this.art, this.nav)
    button.lang = this.art.language
    button.querySelector('.label')!.textContent = button.ariaLabel = returnToMenu[this.art.language]
    drawReturnButton(button.querySelector('canvas')!.getContext('2d')!, this.art)
    if (this.isDisk) {
      const frame = disk.querySelector('canvas')!
      drawReturnButton(frame.getContext('2d')!, this.art, frame.width)
    }
  }

  private drawMenu(ms: number, scale = 1) {
    const { ctx, art, nav } = this
    const panel = this.panel ?? this.leavingPanel
    if (!panel || panel.transitioning(ms)) {
      this.hints = drawHome(ctx, art, nav, ms, undefined, this.erasure ? undefined : this.point, nav.slots, scale,
        this.wallpaper)
      this.erasure?.(ctx, art, ms)
    }
    panel?.draw(ctx, ms, nav.layout.extra)
  }

  // Continuous motion follows every display refresh. Once everything has
  // settled, redraw only when the authored pointer sprite actually changes.
  private idleFrame(ms: number) {
    const { nav, panel } = this
    if (this.launch || this.leavingPanel || this.wallpaper) return
    if (panel) return panel.idleFrame(ms)
    if (this.point || ms < Math.max(nav.topAt, nav.movedAt, nav.focusAt) + 300 ||
        ms < nav.sortAt + 2000) return
    if (nav.focus === 'slots') {
      const slots = nav.panel
      if (slots.mode === 'move' || slots.mode === 'confirm' ||
          ms < slots.slotAt + 300 || ms < slots.lockUntil ||
          (slots.mode === 'empty' && ms < nav.focusAt + 3000) ||
          (slots.effect && ms < slots.effect.at + (slots.effect.kind === 'delete' ? deleteMs + 80 : 320))) return
    }
    return this.art.animation('cursor_thumbnails', ms)
  }

  previewSaver() { this.previewWallpaper = true }

  private updateWallpaper(ms: number) {
    if (this.wallpaper) {
      if (this.wallpaper.finished(ms)) {
        this.wallpaper = undefined
        this.idleSince = ms
      }
      return
    }
    if (this.panel || this.leavingPanel || this.nav.focus === 'slots' || this.launch ||
        this.editPending || this.saving || this.touching || this.nav.hasInput) {
      this.idleSince = ms
    } else if (this.art.wallpaper && (this.previewWallpaper || ms - this.idleSince >= idleDelay)) {
      this.previewWallpaper = false
      this.wallpaper = new Wallpaper(ms, this.pictures)
    }
  }

  private render = (ms: number) => {
    const { ctx, art, nav } = this
    if (this.leavingPanel?.closed(ms)) {
      this.leavingPanel = undefined
      this.lastIdleFrame = undefined
    }
    this.updateWallpaper(ms)
    if (this.panel) this.panelEffect(this.panel.tick(ms))
    else if (!this.editPending && !this.wallpaper) this.action(nav.tick(ms), ms)
    const idle = this.idleFrame(ms)
    if (idle === undefined || idle !== this.lastIdleFrame) {
      this.lastIdleFrame = idle
      const progress = this.launch ? Math.max(0, 1 - Math.max(0, this.launch.blackAt - ms) / blackOutMs) : 0
      this.drawMenu(ms, 1 + progress)
      if (this.launch && progress > 0) {
        if (nav.focus === 'games') expandGame(ctx, art, nav, ms, 1 + progress)
        ctx.save()
        ctx.globalAlpha = progress
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, 1280, this.height)
        ctx.restore()
        if (progress === 1) {
          const { onBlack } = this.launch
          this.launch = undefined
          this.visible(false)
          onBlack()
          return
        }
      }
    }
    this.frame = requestAnimationFrame(this.render)
  }

  private openEntry(index: number, now: number) {
    this.nav.release()
    this.leavingPanel = undefined
    this.lastIdleFrame = undefined
    sound('click')
    if (entries(this.art.model)[index][0] === 'manual') this.request({ type: 'manual' })
    else this.panel = new Panel(this.art, this.nav.games, index, now, this.options)
  }

  private action(action: Action, now: number) {
    if (!action) return
    if (this.saving && (action === 'launch' || action === 'resume')) return
    const { nav } = this
    this.lastIdleFrame = undefined
    if (action === 'open') {
      this.openEntry(nav.top, now)
    } else if (action === 'verifyHold') {
      this.request({ type: 'slots', verifyHold: true })
    } else if (action === 'save' || action === 'resume') {
      const entry = nav.slots?.[nav.slot]
      if (entry === undefined || (action === 'resume' ? !entry : !this.activePoint || entry?.locked)) return
      if (action === 'resume') {
        this.save()
        sound('click_game')
      }
      this.request({ type: action, slot: nav.slot, id: entry?.id ?? '-' })
    } else if (action === 'lock' || action === 'moveSlot' || action === 'delete') {
      const slot = action === 'lock' ? nav.slot : nav.panel.source
      if (slot === undefined) return
      const entry = nav.slots?.[slot]
      if (!entry || (action === 'delete' && entry.locked)) return
      if (action === 'moveSlot') {
        const dest = nav.slot
        if (dest < 0 || dest > 3 || dest === slot) return
        this.request({ type: 'move', slot, id: entry.id, dest, other: nav.slots?.[dest]?.id ?? '-' })
      } else this.request({ type: action, slot, id: entry.id })
    } else if (action === 'launch' || action === 'resumePoint') {
      if (action === 'resumePoint' && !this.activePoint) return
      this.save()
      sound('click_game')
      this.request({ type: action })
    } else if (action === 'empty') {
      sound('ng')
    } else if (action === 'bounce') {
      sound('bounce', nav.panel.mode === 'floating' ? 100 : 0)
    } else {
      if (nav.focus === 'games' && (action === 'move' || action === 'sort')) {
        this.describe()
        if (action === 'sort') this.request({ type: 'settings' })
        this.request({ type: 'slots' })
        window.clearTimeout(this.saveTimer)
        this.saveTimer = window.setTimeout(this.save, 350)
      }
      if (action === 'slots' && !nav.slots) this.request({ type: 'slots' })
      sound(action === 'back' || action === 'cancel' ? 'cancel' :
        action === 'push' ? action :
        action === 'sort' || action === 'slots' || action === 'click' ? 'click' : 'cursor')
    }
  }

  private panelEffect(effect: ReturnType<Panel['input']>) {
    if (!effect) return
    if (effect === 'region') {
      const [first, second] = regions[this.art.model]
      this.request({ type: 'region', region: this.region === first ? second : first })
      return
    }
    if (effect === 'click') {
      this.ctx.canvas.lang = this.art.language
      this.request({ type: 'settings' })
      this.save()
    }
    if (effect === 'close') {
      this.leavingPanel = this.panel
      this.panel = undefined
      sound('cancel')
    } else sound(effect)
    this.lastIdleFrame = undefined
  }

  input(button: string, down: boolean, player = 1) {
    const now = performance.now()
    this.idleSince = now
    if (this.wallpaper) {
      if (down) this.wallpaper.wake(now)
      return
    }
    if (this.editPending && down) return
    if (this.saving && down && this.nav.focus === 'slots' && !['B', '↑', '←', '→'].includes(button)) return
    if (this.panel) {
      this.lastIdleFrame = undefined
      this.panelEffect(this.panel.input(button, down, now))
      return
    }
    const action = this.nav.input(button, down, now, player)
    if (action === 'push' && player <= 2) this.nav.panel.guardRemoteHold()
    this.action(action, now)
  }

  private press(button: string) {
    this.input(button, true, 4)
    this.input(button, false, 4)
  }

  // A controller or a second tablet can change the selected slot while a
  // finger is down. In particular a new trash dialog needs a new gesture.
  touchTarget(x: number, y: number) {
    if (this.nav.focus !== 'slots') return
    const { mode, source, slot, slots, dialogAt } = this.nav.panel
    const target = slotTarget(this.nav, x, y, this.hints)
    const dest = typeof target === 'number' ? target : slot
    return [this.code, mode, dialogAt, source, slots?.[source ?? slot]?.id, slot, target, slots?.[dest]?.id].join('/')
  }

  // Capture an overwrite from pointerdown. Its pointerup must never become
  // a second tap (possibly a resume if the server already confirmed it).
  beginTouch(x: number, y: number) {
    this.touching = true
    this.idleSince = performance.now()
    if (this.wallpaper) {
      this.wallpaper.wake(this.idleSince)
      return true
    }
    if (this.editPending) return true
    if (this.panel?.beginTouch(x, y, this.nav.layout.extra)) {
      this.input('A', true, 4)
      return true
    }
    const { nav } = this
    if (nav.focus !== 'slots') return false
    const target = slotTarget(nav, x, y, this.hints)
    if (typeof target !== 'number') return false
    if (!nav.slots) return true
    if (nav.panel.mode !== 'floating' || !this.activePoint || !nav.slots[target]) return false
    const now = performance.now()
    this.action(nav.selectSlot(target, now), now)
    this.input('A', true, 4)
    return true
  }

  endTouch() {
    this.touching = false
    this.idleSince = performance.now()
  }

  tap(x: number, y: number) {
    if (this.editPending) return
    const { nav, panel } = this
    const ms = performance.now()
    if (panel) {
      const button = panel.tap(x, y, nav.layout.extra)
      if (button) this.press(button)
      return
    }
    if (nav.focus === 'slots') {
      const target = slotTarget(nav, x, y, this.hints)
      if (target === undefined) return
      if (typeof target === 'number') {
        this.action(nav.selectSlot(target, ms), ms)
        if (target === nav.slot && nav.panel.mode !== 'confirm') this.press('A')
      } else this.press(target)
      return
    }
    if (this.point && pointHit(x, y - nav.layout.extra - nav.layout.pointOffset, !!this.activePoint)) {
      if (nav.focus === 'top') this.press('B')
      this.press(this.activePoint ? '↓' : 'B')
      return
    }
    if (y >= nav.layout.hintsY - 32 && y < nav.layout.hintsY + 24) {
      const i = this.hints.findIndex(hint => x >= hint.start - 10 && x <= hint.end + 10)
      if (i !== -1) this.press((nav.focus === 'top' ? ['↓', '→', 'B', 'A'] : ['↑', '↓', 'SELECT', 'START'])[i])
      return
    }
    if (y <= 102 + nav.layout.headerInset) {
      const i = Math.floor((x - 640) / 96 + nav.topCount / 2)
      if (i < 0 || i >= nav.topCount) return
      if (entries(this.art.model)[i][0] === 'manual' || (nav.focus === 'top' && nav.top === i)) {
        return this.openEntry(i, ms)
      }
      if (nav.focus === 'games') this.press('↑')
      this.action(nav.selectTop(i, ms), ms)
      return
    }
    if (nav.focus === 'top') this.press('B')
    const index = carouselHit(this.art, nav, ms, x, y)
    if (index === undefined) return
    if (index === nav.index && y < nav.layout.cardY + nav.layout.cardHeight / 2) this.press('A')
    else this.action(nav.moveTo(index, ms), ms)
  }

  swipe(dx: number, dy: number) {
    this.press(Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? '→' : '←') : (dy < 0 ? '↑' : '↓'))
  }

  release() {
    this.endTouch()
    this.lastIdleFrame = undefined
    this.nav.release()
    this.panel?.release()
  }

  destroy() {
    this.visible(false)
    if (this.saveTimer !== undefined) this.save()
  }
}

