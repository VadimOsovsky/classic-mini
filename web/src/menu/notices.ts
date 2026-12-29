import type { Art, Game } from './types.ts'
import type { FontSize } from './fonts.ts'
import { local } from './home.ts'

type Line = { text: string, font: FontSize }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

// sys_copyright sorts independently of the carousel. Multiple games can
// share the exact same notice (including any embedded line breaks).
function gameNotices(art: Art, games: Game[]) {
  const sorted = [...games].sort((a, b) => compare(a.publisher, b.publisher)
    || compare(a.releaseDate, b.releaseDate) || compare(a.title, b.title))
  const notices = new Set(sorted.map(g => g.copyright).filter(Boolean))
  const lines: Line[] = []
  function append(text: string, font: FontSize) {
    if (!text) return
    for (const line of art.fonts.wrap(font, text, 923)) lines.push({ text: line, font })
  }
  append(local(art, 'sys_copyright_games_HeadText', ''), 's')
  append([...notices].join('\n'), 'copyright')
  append(local(art, 'sys_copyright_games_FootText', ''), 's')
  return lines
}

export class Notices {
  private readonly art: Art
  private readonly games: Line[]
  private licenses: string[] = []
  private page = 0
  private offset = 0
  private extraHeight = 0

  constructor(art: Art, games: Game[]) {
    this.art = art
    this.games = gameNotices(art, games)
  }

  private get height() {
    return this.art.fonts.lineHeight(this.page ? 'copyright' : 's')
  }

  private get count() {
    return this.page ? this.licenses.length : this.games.length
  }

  // The scene puts the scrollbar arrows 384 px apart. The original creates
  // two extra labels and steps by the visible rows plus one.
  private get rows() { return Math.floor((384 + this.extraHeight) / this.height) }
  private get limit() { return Math.max(0, this.count - this.rows) }

  input(button: string) {
    if (button === '←' || button === '→') {
      if (!this.licenses.length) {
        const key = 'sys_copyright_oss_Text'
        const text = this.art.text(key)
        if (!text || text === key) return 'ng'
        this.licenses = text.split(/\r?\n/)
      }
      this.page = 1 - this.page
      this.offset = 0
      return 'cursor'
    }
    if (button === '↑' || button === '↓') {
      const step = (this.rows + 1) * (button === '↑' ? -1 : 1)
      this.offset = Math.max(0, Math.min(this.limit, this.offset + step))
    }
  }

  tap(x: number, y: number) {
    if (y >= 114 && y < 174 && x >= 172 && x <= 1072) {
      if ((x >= 628) !== Boolean(this.page)) return x >= 628 ? '→' : '←'
    }
    if (x >= 138 && x < 1170 && y >= 210 && y < 660 + this.extraHeight) {
      return y < 432 + this.extraHeight / 2 ? '↑' : '↓'
    }
  }

  draw(ctx: CanvasRenderingContext2D, elapsed: number, extraHeight = 0) {
    this.extraHeight = extraHeight
    this.offset = Math.min(this.offset, this.limit)
    const { art, page, offset, count, rows, height } = this
    const { sprite, fonts } = art
    sprite(ctx, 'dialog_line', 73, 174, 1134, 12)
    for (const [i, label] of [
      local(art, 'sys_copyright_games_Title', 'Intellectual Property Notices'),
      local(art, 'sys_copyright_oss_Title', 'Open Source Software'),
    ].entries()) {
      const x = 184 + 456 * i
      const off = i ? 'tab_OSS_off' : 'tab_copyright_off'
      if (page === i) sprite(ctx, 'cursor_option', x + 24, 114, 408, 60)
      sprite(ctx, page === i ? art.animation('cursor_h', elapsed) : off, x - 12, 132, 24, 24)
      fonts.draw(ctx, 'm', label, x + 228, 144, { align: 'center', valign: 'middle', maxWidth: 384 })
    }

    // The supplied licence file is already typeset into thousands of lines.
    // Resolve only the visible subset against the bitmap atlas per frame.
    for (let i = offset; i < Math.min(offset + rows + 1, count); i++) {
      const y = 228 + (i - offset) * height
      if (page) fonts.draw(ctx, 'copyright', this.licenses[i], 168, y, { maxWidth: 923 })
      else fonts.draw(ctx, this.games[i].font, this.games[i].text, 168, y)
    }
    // sys_copyright_text compresses the travel near the end of the track.
    // The thumb stops growing at a full track and never shrinks below 32 px.
    const fraction = Math.min(1, (rows + 1) / Math.max(1, count))
    const progress = Math.min(1, offset / Math.max(1, count - rows - 1))
    const track = 336 + extraHeight
    const size = track * fraction
    const extra = Math.max(0, 32 - size)
    const bar = Math.round(size + extra)
    const top = 264 + Math.round(progress * (track - size * Math.min(1, progress + fraction) - extra))
    sprite(ctx, 'scrollbar_Area', 1141, 264, 6, track)
    sprite(ctx, 'scrollbar_full', 1129, top, 30, bar)
    sprite(ctx, 'scrollbar_allowup_' + (offset > 0 ? 'on' : 'off'), 1120, 216, 48, 48)
    sprite(ctx, 'scrollbar_allowdown_' + (offset < this.limit ? 'on' : 'off'), 1120, 600 + extraHeight, 48, 48)
  }
}
