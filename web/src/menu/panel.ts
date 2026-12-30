import type { Art, Game, Language } from './types.ts'
import { box, entries, help, local } from './home.ts'
import { displayNames, languageChoices, languageName, nesLabels, type Region } from './language.ts'
import { Notices } from './notices.ts'
import { duration, enter, exit, motionEnabled } from './motion.ts'

const settings = [
  ['AutoPlayDemo', 'Auto-Play Demo'],
  ['AutoShutdown', 'Auto Shutdown'],
  ['Burn-inPrevention', 'Screen Burn-In Reduction'],
]
const video = [
  { mode: { nes: 'av', famicom: 'rf' }, preview: 'analog', x: 448 },
  { mode: { nes: 'rgb', famicom: 'rgb' }, preview: 'pixel', x: 832 },
] as const
export type DisplayMode = typeof video[number]['mode'][Art['model']]
type Context = CanvasRenderingContext2D
type Effect = 'cursor' | 'click' | 'cancel' | 'ng' | 'close' | 'region' | undefined
const center = { align: 'center', valign: 'middle' } as const
const titles: Record<string, [string, number]> = {
  btn_display: ['sys_display_Title', 173.5],
  btn_option: ['sys_option_Title', 172],
  btn_language: ['sys_language_hud_Title', 168.5],
  btn_copyright: ['sys_copyright_Title', 169.5],
}
const holdTime = 5000

const languageY = { nes: [312, 408], famicom: [264, 360, 456] }

export class Panel {
  readonly art: Art
  readonly icon: string
  private readonly fallbackTitle: string
  private readonly languages?: readonly Language[]
  readonly start: number
  readonly options: { display: DisplayMode, toggles: boolean[], region?: Region }
  private hints: ReturnType<typeof help> = []
  private notices?: Notices
  private leaving?: number
  private confirmedAt = -Infinity
  private repeat?: { button: string, at: number }
  private holding?: number
  private dialog?: { start: number, yes: boolean, leaving?: number }
  index = 0

  constructor(art: Art, games: Game[], top: number, start: number, options: Panel['options']) {
    this.art = art
    this.start = start
    this.options = options
    const [icon, , english] = entries(art.model)[top]
    this.icon = icon
    this.fallbackTitle = english
    if (icon === 'btn_display') this.index = Math.max(0, video.findIndex(item => item.mode[art.model] === options.display))
    if (icon === 'btn_language') {
      this.languages = languageChoices(art.model)
      if (art.model === 'famicom') this.index = Math.max(0, this.languages.indexOf(art.language))
    }
    if (icon === 'btn_copyright') this.notices = new Notices(art, games)
  }

  get label() {
    return local(this.art, titles[this.icon][0], this.fallbackTitle)
  }

  closed(ms: number) {
    return this.leaving !== undefined && ms - this.leaving >= duration
  }

  transitioning(ms: number) {
    return this.leaving !== undefined ? !this.closed(ms) : ms - this.start < duration
  }

  idleFrame(ms: number) {
    const elapsed = ms - this.start
    if (this.transitioning(ms) || this.holding !== undefined ||
        elapsed < this.confirmedAt + duration ||
        (this.dialog && ms < (this.dialog.leaving ?? this.dialog.start) + duration)) return
    if (this.icon === 'btn_option' && this.index === settings.length) return 'reset'
    return this.art.animation(this.icon === 'btn_display' ? 'cursor_v' : 'cursor_h', elapsed)
  }

  tick(ms: number): Exclude<Effect, 'close'> {
    if (this.leaving !== undefined) return
    if (this.dialog?.leaving !== undefined && ms - this.dialog.leaving >= duration) this.dialog = undefined
    if (this.holding !== undefined && ms - this.holding >= holdTime) {
      this.holding = undefined
      this.dialog = { start: ms, yes: false }
      return 'click'
    }
    if (this.repeat && ms >= this.repeat.at) {
      this.repeat.at = ms + 200
      return this.move(this.repeat.button)
    }
  }

  release() {
    this.repeat = undefined
    this.holding = undefined
  }

  private move(button: string) {
    const horizontal = this.icon === 'btn_display'
    const step = button === (horizontal ? '←' : '↑') ? -1 : button === (horizontal ? '→' : '↓') ? 1 : 0
    if (!step || (!horizontal && !this.languages && this.icon !== 'btn_option')) return
    this.holding = undefined
    const count = this.languages ? languageY[this.art.model].length : horizontal ? video.length : settings.length + 1
    this.index = (this.index + step + count) % count
    return 'cursor' as const
  }

  input(button: string, down = true, now = performance.now()): Effect {
    if (this.leaving !== undefined) return
    if (!down) {
      if (this.repeat?.button === button) this.repeat = undefined
      if (button === 'A') this.holding = undefined
      return
    }
    if (button === 'A' || button === 'B') this.repeat = undefined
    if (this.dialog && this.dialog.leaving === undefined) {
      if (button === '←' || button === '→') {
        this.dialog.yes = !this.dialog.yes
        return 'cursor'
      }
      if (button === 'A' || button === 'B') {
        this.dialog.leaving = now
        // Preview the original dialog only. Never erase settings or saves.
        return button === 'B' ? 'cancel' : this.dialog.yes ? 'ng' : 'click'
      }
      return
    }
    if (button === 'B') {
      this.leaving = now
      this.holding = undefined
      return 'close'
    }
    if (this.notices) return this.notices.input(button)
    if (this.languages && this.art.model === 'nes' && ['←', '→', 'A'].includes(button)) {
      this.repeat = undefined
      if (this.index === 1) return 'region'
      const current = this.languages.indexOf(this.art.language)
      const count = this.languages.length
      this.art.setLanguage(this.languages[(current + (button === '←' ? -1 : 1) + count) % count])
      return 'click'
    }
    if (this.languages && button === 'A') {
      this.art.setLanguage(this.languages[this.index])
      if (motionEnabled()) this.confirmedAt = now - this.start
      return 'click'
    }
    if (this.icon === 'btn_display' && button === 'A') {
      this.options.display = video[this.index].mode[this.art.model]
      if (motionEnabled()) this.confirmedAt = now - this.start
      return 'click'
    }
    if (this.icon === 'btn_option') {
      const current = this.options.toggles[this.index]
      if (this.index === settings.length) {
        if (button === 'A') this.holding ??= now
      } else if (button === 'A' || button === '→' || button === '←') {
        const next = button === 'A' ? !current : button === '→'
        if (current === next) return
        this.options.toggles[this.index] = next
        return 'click'
      }
    }
    const moved = this.move(button)
    if (moved) this.repeat = { button, at: now + 500 }
    return moved
  }

  beginTouch(x: number, y: number, extra = 0) {
    y -= extra / 2
    if (this.icon !== 'btn_option' || this.dialog || this.leaving !== undefined ||
        x < 424 || x >= 856 || y < 552 || y >= 624) return false
    this.index = settings.length
    return true
  }

  tap(x: number, y: number, extra = 0) {
    if (this.leaving !== undefined) return
    if (this.dialog && this.dialog.leaving === undefined) {
      y -= extra / 2
      if (y >= 456 && y <= 528 && Math.abs(x - 640) <= 276) {
        this.dialog.yes = x > 640
        return 'A'
      }
      return y < 161 || y > 559 ? 'B' : undefined
    }
    if (y < 110) {
      const i = y < 44 ? -1 : this.hints.findIndex(hint => x >= hint.start - 10 && x <= hint.end + 10)
      if (i < 0) return 'B'
      if (this.notices) return ['↓', '→', 'B'][i]
      return [this.icon === 'btn_display' ? '→' : '↓', 'B', 'A'][i]
    }
    if (this.notices) return this.notices.tap(x, y)
    y -= extra / 2
    if (this.icon === 'btn_display' && y >= 216 && y <= 576) {
      const i = video.findIndex(item => Math.abs(x - item.x) <= 180)
      if (i < 0) return
      this.index = i
      return 'A'
    }
    if (this.languages) {
      const nes = this.art.model === 'nes'
      if (nes ? x < 220 || x > 1060 : x < 376 || x > 856) return
      const index = languageY[this.art.model].findIndex(row => Math.abs(y - row) <= 36)
      if (index < 0) return
      this.index = index
      return nes ? (x < 840 ? '←' : '→') : 'A'
    }
    if (this.icon === 'btn_option' && x >= 352 && x <= 880) {
      const index = settings.findIndex((_, i) => Math.abs(y - (228 + i * 72)) <= 30)
      if (index >= 0) {
        this.index = index
        return 'A'
      }
    }
  }

  private header(ctx: Context, extra: number) {
    const { art, icon } = this
    const display = icon === 'btn_display'
    ctx.save()
    // Match the integer sprite grid so the rotated edges meet the corners.
    const offset = Math.round(extra / 2)
    ctx.translate(640, 360 + offset)
    box(ctx, art, 1128, 624 + offset * 2)
    ctx.restore()
    art.sprite(ctx, 'dialog_line', 73, 102, 1134, 12)
    art.sprite(ctx, icon, 92, 39, 72, 72)
    art.fonts.draw(ctx, 'l', this.label, titles[icon][1], 72, { valign: 'middle', maxWidth: 450 })
    if (display || icon === 'btn_option' || this.languages) {
      const direction = this.languages ? 'direction' : display ? 'direction_lateral' : 'direction_Lengthwise'
      const prefix = this.languages ? 'sys_language_hud_' : 'sys_option_hud_'
      this.hints = help(ctx, art, [[direction, 'Select', 'Select'], ['B', 'Return', 'Back'],
        ['A', 'Decide', 'OK']], prefix, 74, 'dark')
    } else if (this.notices) {
      this.hints = help(ctx, art, [['direction_Lengthwise', 'Scroll', 'Scroll'],
        ['direction_lateral', 'Page', 'Select'], ['B', 'Return', 'Back']], 'sys_copyright_hud_', 74, 'dark')
    }
  }

  private radio(ctx: Context, elapsed: number, selected: boolean, x: number, y: number) {
    // Scale continuously while settling back onto the original sprite grid.
    const age = elapsed - this.confirmedAt
    const extra = selected && age >= 0 ? 9 * (1 - enter(age)) : 0
    const half = 18 + extra
    this.art.sprite(ctx, selected ? 'radiobtn_on' : 'radiobtn_off', x - half, y - half, half * 2, half * 2)
  }

  private language(ctx: Context, elapsed: number, choices: readonly Language[]) {
    const { art, index } = this
    if (art.model === 'nes') {
      const labels = nesLabels[art.language === 'ja' ? 'en' : art.language]
      const values = [languageName(art.language), labels[this.options.region === 'eu' ? 3 : 2]]
      languageY.nes.forEach((y, i) => {
        if (index === i) {
          art.sprite(ctx, 'cursor_option', 220, y - 36, 840, 72)
          art.sprite(ctx, art.animation('cursor_h', elapsed), 172, y - 12, 24, 24)
        }
        art.fonts.draw(ctx, 'm', labels[i], 250, y, { valign: 'middle', maxWidth: 350 })
        art.fonts.draw(ctx, 'm', values[i], 840, y, { ...center, maxWidth: 306 })
        // Draw each arrow in one pass so fractional scaling cannot expose seams.
        const row = index === i ? 0 : 9
        ctx.drawImage(art.optionArrows, 0, row, 5, 9, 642, y - 13, 15, 27)
        ctx.drawImage(art.optionArrows, 5, row, 5, 9, 1023, y - 13, 15, 27)
      })
      return
    }
    choices.forEach((language, i) => {
      const x = 424, y = languageY.famicom[i]
      if (index === i) {
        art.sprite(ctx, 'cursor_option', x, y - 36, 432, 72)
        art.sprite(ctx, art.animation('cursor_h', elapsed), x - 48, y - 12, 24, 24)
      }
      this.radio(ctx, elapsed, language === art.language, x + 36, y)
      art.fonts.draw(ctx, 'm', languageName(language), x + 96, y, { valign: 'middle', maxWidth: 318 })
    })
  }

  private display(ctx: Context, elapsed: number) {
    const { art, index } = this
    const { sprite, fonts } = art
    for (const [i, { mode, preview, x }] of video.entries()) {
      if (index === i) {
        sprite(ctx, 'cursor_option', x - 180, 216, 360, 360)
        sprite(ctx, art.animation('cursor_v', elapsed), x - 24, 180, 48, 24)
      }
      sprite(ctx, 'tv_frame', x - 159, 270, 318, 192)
      // The RGB capture includes eight extra lines above and below the
      // 224-line AV picture. Show the same field of view in both TVs.
      const frame = art.previews[preview]
      ctx.save()
      ctx.imageSmoothingEnabled = preview === 'analog'
      ctx.drawImage(frame, 0, (frame.naturalHeight - 224) / 2, frame.naturalWidth, 224,
        x - 120, 276, 240, 180)
      ctx.restore()
      const label = displayNames[art.language][preview]
      fonts.draw(ctx, 'm', label, x, 493, { ...center, maxWidth: 330 })
      this.radio(ctx, elapsed, this.options.display === mode[art.model], x, 540)
    }
  }

  private settings(ctx: Context, ms: number) {
    const { art, index } = this
    const { sprite, fonts } = art
    fonts.draw(ctx, 'l', local(art, 'sys_option_settings_Title', 'System Settings'), 640, 144, center)
    for (const [i, [key, text]] of settings.entries()) {
      const y = 228 + i * 72
      if (i === index) {
        sprite(ctx, 'cursor_option', 400, y - 30, 480, 60)
        sprite(ctx, art.animation('cursor_h', ms - this.start), 340, y - 12, 24, 24)
      }
      const lines = fonts.wrap('m', local(art, 'sys_option_settings_' + key, text), 318)
      lines.forEach((line, n) => fonts.draw(ctx, 'm', line, 424,
        y + (n - (lines.length - 1) / 2) * fonts.lineHeight('m'), { valign: 'middle' }))
      sprite(ctx, this.options.toggles[i] ? 'switch_on' : 'switch_off', 766, y - 24, 90, 48)
    }
    sprite(ctx, 'dialog_line', 73, 462, 1134, 12)
    const focused = index === settings.length && !this.dialog
    if (focused) sprite(ctx, 'btn_init_on', 412, 540, 456, 96)
    else sprite(ctx, 'btn_init_off', 424, 552, 432, 72)
    if (this.holding !== undefined) {
      const w = Math.round(213 * Math.max(0, Math.min(1, (ms - this.holding) / holdTime)))
      sprite(ctx, 'meter_gauge', 640 - w, 552, w * 2, 72)
      for (const x of [637 - w, 640 + w]) sprite(ctx, 'meter_gauge_edge', x, 555, 3, 66)
    }
    const label = local(art, 'sys_option_init_cm_Decide', 'Reset to Factory Settings')
    const lines = fonts.wrap('m', label, 390)
    lines.forEach((line, i) => fonts.draw(ctx, 'm', line,
      640, 588 + (i - (lines.length - 1) / 2) * fonts.lineHeight('m'), { ...center, color: focused ? '#fff' : '#000' }))
    if (this.dialog) this.confirm(ctx, ms, this.dialog)
  }

  private confirm(ctx: Context, ms: number, dialog: NonNullable<Panel['dialog']>) {
    const { art } = this
    const { sprite, fonts } = art
    const entered = enter((dialog.leaving ?? ms) - dialog.start)
    const shift = 1 - entered * (dialog.leaving === undefined ? 1 : 1 - exit(ms - dialog.leaving))
    ctx.save()
    ctx.translate(640, 360 + Math.round(720 * shift))
    box(ctx, art, 646, 374)
    sprite(ctx, 'icon_exclamation', -36, -168, 72, 72)
    const warning = local(art, 'sys_option_init_dialog_Confirm', 'Reset to factory settings?').replace(/[ \t]+$/gm, '')
    fonts.wrap('m', warning, 528).forEach((line, i) =>
      fonts.draw(ctx, 'm', line, 0, -96 + i * fonts.lineHeight('m'), { align: 'center' }))
    for (const yes of [false, true]) {
      const focused = dialog.yes === yes
      const x = yes ? 144 : -144
      if (focused) sprite(ctx, 'btn_dialog_on', x - 132, 96, 264, 72)
      else sprite(ctx, 'btn_dialog_off', x - 120, 108, 240, 48)
      const label = local(art, 'sys_option_init_dialog_cm_' + (yes ? 'Yes' : 'No'), yes ? 'Reset' : 'Cancel')
      fonts.draw(ctx, 'm', label, x, 132, { ...center, color: focused ? '#fff' : '#000', maxWidth: 216 })
    }
    ctx.restore()
  }

  draw(ctx: Context, ms: number, extra = 0) {
    const { art, icon, start, leaving } = this
    const progress = leaving === undefined ? enter(ms - start) : enter(leaving - start) * (1 - exit(ms - leaving))
    if (progress <= 0) return
    ctx.save()
    ctx.translate(0, -Math.round((720 + extra) * (1 - progress)))
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, 1280, 720 + extra)
    this.header(ctx, extra)
    if (!this.notices) ctx.translate(0, extra / 2)
    if (icon === 'btn_display') this.display(ctx, ms - start)
    else if (icon === 'btn_option') this.settings(ctx, ms)
    else if (this.languages) this.language(ctx, ms - start, this.languages)
    else if (this.notices) this.notices.draw(ctx, ms - start, extra)
    ctx.restore()
  }
}

