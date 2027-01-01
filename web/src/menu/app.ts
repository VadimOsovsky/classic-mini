import type { Art, Game } from './types.ts'
import { regionalTitle, regions, returnToMenu, type Region } from './language.ts'
import { Navigation, type Action } from './navigation.ts'
import { loadMenuState, saveMenuState } from './storage.ts'
import type { Settings } from './settings.ts'
import { drawHome, drawPlaying, drawReturnButton, manualHit } from './home.ts'
import { topButtons, type HintArea } from './hud.ts'
import { pointErasure, pointHit, slotTarget, type Slots, type SuspendPoint } from './suspend.ts'
import { deleteMs } from './slots.ts'
import { carouselHit, expandGame } from './carousel.ts'
import { CarouselScroll } from './carouselScroll.ts'
import { blackOutMs, motionEnabled } from './motion.ts'
import { activeDisplay, Panel } from './panel.ts'
import { sound } from './audio.ts'
import { menuLayout } from './layout.ts'
import { idleDelay, Pictures, Wallpaper } from './wallpaper.ts'

type PlayCommand =
  | { type: 'launch' | 'resumePoint' }
  | { type: 'resume', slot: number, id: string }

export type GameCommand =
  | PlayCommand
  | { type: 'slots', verifyHold?: boolean }
  | { type: 'save' | 'lock' | 'delete', slot: number, id: string }
  | { type: 'move', slot: number, id: string, dest: number, other: string }

export type MenuCommand =
  | GameCommand
  | { type: 'manual' }
  | { type: 'settings' }
  | { type: 'region', region: Region }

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
  pendingEdit?: { code: string, type: 'lock' | 'delete' | 'move', id: string }
  private saving?: { slot: number, point: SuspendPoint, before: Slots }
  get savePending() { return !!this.saving }
  private options: Panel['options']
  private frame?: number
  private lastIdleFrame?: string
  private idleSince = 0
  private wallpaper?: Wallpaper
  private pictures = new Pictures()
  private touching = false
  private previewWallpaper = false
  private hints: HintArea[] = []
  private saveTimer?: number
  private onMini?: 'all' | 'exceptDendy'
  private originals: Map<string, Game>

  constructor(canvas: HTMLCanvasElement, art: Art, games: Game[], request: (command: MenuCommand) => void) {
    this.request = request
    this.ctx = canvas.getContext('2d', { alpha: false })!
    this.ctx.imageSmoothingEnabled = false
    this.art = art
    this.originals = new Map(games.map(game => [game.code, game]))
    const initial = loadMenuState(art.model, games)
    this.options = initial.options
    art.setLanguage(initial.language)
    canvas.lang = art.language
    this.nav = new Navigation(art.model, initial.catalogue, initial.selection, menuLayout(canvas.width, canvas.height))
    this.nav.panel.cursors = initial.cursors
    this.describe()
  }

  private describe() {
    this.ctx.canvas.setAttribute('aria-label', this.nav.games[this.nav.index].name)
  }

  get code() { return this.nav.games[this.nav.index].code }
  get display() { return activeDisplay(this.options) }
  get region() { return this.options.region ?? regions[this.art.model][0] }

  get settings(): Settings {
    const { display, dendyDisplay, toggles } = this.options
    return { display, dendyDisplay, language: this.art.language, toggles: [...toggles], sort: this.nav.sort }
  }

  applySettings(settings: Settings) {
    const { display, dendyDisplay, language, toggles, sort } = settings
    this.options.display = display
    if (dendyDisplay) this.options.dendyDisplay = dendyDisplay
    this.options.toggles = [...toggles]
    this.art.setLanguage(language)
    this.ctx.canvas.lang = this.art.language
    if (sort !== this.nav.sort) {
      this.nav.sort = sort
      this.nav.refreshTitles()
    }
    this.lastIdleFrame = undefined
    const onMini = this.art.model === 'famicom' && !dendyDisplay ? 'exceptDendy' : 'all'
    if (this.onMini !== onMini) {
      this.onMini = onMini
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
    const local = this.onMini === 'exceptDendy' ? { dendyDisplay: this.options.dendyDisplay } : undefined
    saveMenuState(this.art.model, this.nav, this.onMini ? local : this.settings)
  }

  private resetNavigation(code?: string) {
    const { games, sort, offset, layout, panel } = this.nav
    if (!code || !games.some(game => game.code === code)) code = this.code
    this.nav = new Navigation(this.art.model, games, { code, sort, offset }, layout)
    this.nav.panel.cursors = panel.cursors
  }

  played(code: string) {
    const { games, sort } = this.nav
    const game = games.find(item => item.code === code)
    if (!game) return
    game.playCount = (game.playCount ?? 0) + 1
    game.recent = Math.max(...games.map(item => item.recent ?? 0)) + 1
    // focusGame re-sorts when the new scene is shown. Keep the outgoing
    // card in its original position if the core answered during expansion.
    if (!this.launch && (sort === 2 || sort === 3)) this.resetNavigation()
    this.save()
  }

  // Close any open panel even if an existing session has no known game ID.
  focusGame(code?: string) {
    this.wallpaper = undefined
    this.idleSince = performance.now()
    this.panel = this.leavingPanel = undefined
    this.resetNavigation(code)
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
    this.finishScroll()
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
      this.hints = drawHome(ctx, art, nav, ms, {
        point: this.erasure ? undefined : this.point,
        launchScale: scale,
        wallpaper: this.wallpaper,
      })
      this.erasure?.(ctx, art, ms)
    }
    panel?.draw(ctx, ms, nav.layout.extra, !!this.point)
  }

  // Continuous motion follows every display refresh. Once everything has
  // settled, redraw only when the authored pointer sprite actually changes.
  private idleFrame(ms: number) {
    const { nav, panel } = this
    if (this.launch || this.leavingPanel || this.wallpaper || nav.scroll) return
    if (panel) return panel.idleFrame(ms)
    if (this.point || nav.thumbnailPosition(ms) !== nav.index ||
        ms < Math.max(nav.topAt, nav.movedAt, nav.focusAt) + 300 || ms < nav.sortAt + 2000) return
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
        this.pendingEdit || this.saving || this.touching || this.nav.hasInput) {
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
    if (nav.scroll?.moving) {
      nav.scroll.tick(ms)
      if (!nav.scroll.moving) this.finishScroll()
    }
    if (this.panel) this.panelEffect(this.panel.tick(ms))
    else if (!this.pendingEdit && !this.wallpaper) this.action(nav.tick(ms), ms)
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
    if (topButtons[index].icon === 'manual') this.request({ type: 'manual' })
    else this.panel = new Panel(this.art, this.nav.games, index, now, this.options)
  }

  private play(command: PlayCommand) {
    if (this.saving) return
    this.save()
    sound('click_game')
    this.request(command)
  }

  private editSlot(action: 'lock' | 'moveSlot' | 'delete') {
    const { nav } = this
    const slot = action === 'lock' ? nav.slot : nav.panel.source
    if (slot === undefined) return
    const entry = nav.slots?.[slot]
    if (!entry || (action === 'delete' && entry.locked)) return
    if (action !== 'moveSlot') return this.request({ type: action, slot, id: entry.id })

    const dest = nav.slot
    if (dest < 0 || dest > 3 || dest === slot) return
    this.request({ type: 'move', slot, id: entry.id, dest, other: nav.slots?.[dest]?.id ?? '-' })
  }

  private selectionChanged(sorted: boolean) {
    this.describe()
    if (sorted) this.request({ type: 'settings' })
    this.request({ type: 'slots' })
    window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(this.save, 350)
  }

  private action(action: Action, now: number) {
    if (!action) return
    this.lastIdleFrame = undefined
    const { nav } = this
    switch (action) {
      case 'open': return this.openEntry(nav.top, now)
      case 'verifyHold': return this.request({ type: 'slots', verifyHold: true })
      case 'save': {
        const entry = nav.slots?.[nav.slot]
        // A null slot is empty. Undefined means we still need its revision.
        if (entry === undefined || !this.activePoint || entry?.locked) return
        return this.request({ type: 'save', slot: nav.slot, id: entry?.id ?? '-' })
      }
      case 'lock':
      case 'moveSlot':
      case 'delete': return this.editSlot(action)
      case 'resume': {
        const entry = nav.slots?.[nav.slot]
        if (entry) this.play({ type: 'resume', slot: nav.slot, id: entry.id })
        return
      }
      case 'resumePoint':
        if (this.activePoint) this.play({ type: action })
        return
      case 'launch': return this.play({ type: action })
      case 'move':
      case 'sort':
        if (nav.focus === 'games') this.selectionChanged(action === 'sort')
        return sound(action === 'sort' ? 'click' : 'cursor')
      case 'slots':
        if (!nav.slots) this.request({ type: 'slots' })
        return sound('click')
      case 'back':
      case 'cancel': return sound('cancel')
      case 'click':
      case 'push': return sound(action)
      case 'top': return sound('cursor')
      case 'empty': return sound('ng')
      case 'bounce': return sound('bounce', nav.panel.mode === 'floating' ? 100 : 0)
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
    if (down) this.finishScroll()
    this.idleSince = now
    if (this.wallpaper) {
      if (down) this.wallpaper.wake(now)
      return
    }
    if (this.pendingEdit && down) return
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

  focusLanguageRow(x: number, y: number) {
    const panel = this.panel
    if (!panel) return
    const before = panel.index
    if (panel.focusLanguageRow(x, y, this.nav.layout.extra) && panel.index !== before) this.lastIdleFrame = undefined
  }

  // Capture an overwrite from pointerdown. Its pointerup must never become
  // a second tap (possibly a resume if the server already confirmed it).
  beginTouch(x: number, y: number, time: number) {
    this.touching = true
    this.idleSince = performance.now()
    if (this.wallpaper) {
      this.wallpaper.wake(this.idleSince)
      return true
    }
    if (this.pendingEdit) return true
    this.focusLanguageRow(x, y)
    if (this.panel?.beginTouch(x, y, this.nav.layout.extra)) {
      this.input('A', true, 4)
      return true
    }
    const { nav } = this
    // Freeze the last painted frame for hit testing or another drag.
    if (nav.scroll) nav.scroll = new CarouselScroll(nav.scroll.position, time)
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

  startCarousel(y: number, time: number) {
    const { nav, panel } = this
    if (panel || nav.focus === 'slots' || nav.hasInput ||
        y <= 102 + nav.layout.headerInset || y > nav.layout.thumbBottom) return false
    if (nav.focus === 'top') this.press('B')
    nav.scroll ??= new CarouselScroll(nav.position(performance.now()), time)
    return true
  }

  dragCarousel(dx: number, time: number) {
    this.nav.scroll?.drag(-dx / this.nav.layout.stride, time)
  }

  releaseCarousel() {
    const { scroll } = this.nav
    if (!scroll) return
    scroll.release(performance.now(), !!motionEnabled())
    if (!scroll.moving) this.finishScroll()
  }

  finishScroll(index?: number) {
    if (!this.nav.scroll && index === undefined) return
    this.lastIdleFrame = undefined
    const now = performance.now()
    this.action(this.nav.selectGame(index, now), now)
  }

  tap(x: number, y: number) {
    if (this.pendingEdit) return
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
      this.finishScroll()
      if (nav.focus === 'top') this.press('B')
      this.press(this.activePoint ? '↓' : 'B')
      return
    }
    // Hit-test the painted row before snapping a stopped glide. Braking
    // and returning from the toolbar both select without launching.
    const index = carouselHit(this.art, nav, ms, x, y)
    if (index !== undefined) {
      const launch = !nav.scroll && nav.focus === 'games' && index === nav.index &&
        y < nav.layout.cardY + nav.layout.cardHeight / 2
      if (nav.focus === 'top') this.press('B')
      if (launch) this.press('A')
      else this.finishScroll(index)
      return
    }
    this.finishScroll()
    if (y >= nav.layout.hintsY - 32 && y < nav.layout.hintsY + 24) {
      const i = this.hints.findIndex(hint => x >= hint.start - 10 && x <= hint.end + 10)
      if (i !== -1) this.press((nav.focus === 'top' ? ['↓', '→', 'B', 'A'] : ['↑', '↓', 'SELECT', 'START'])[i])
      return
    }
    if (y <= 102 + nav.layout.headerInset) {
      const i = Math.floor((x - 640) / 96 + nav.topCount / 2)
      if (i < 0 || i >= nav.topCount) return
      if (nav.focus === 'top') nav.selectTop(i, ms)
      return this.openEntry(i, ms)
    }
    if (nav.focus === 'top') this.press('B')
  }

  swipe(axis: 'horizontal' | 'vertical', delta: number) {
    this.finishScroll()
    if (Math.abs(delta) <= 40) return
    this.press(axis === 'horizontal' ? (delta < 0 ? '→' : '←') : (delta < 0 ? '↑' : '↓'))
  }

  release() {
    this.nav.scroll = undefined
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

