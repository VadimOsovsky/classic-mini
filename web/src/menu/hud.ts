import type { Art } from './types.ts'

type Context = CanvasRenderingContext2D
export type Hint = [icon: string, key: string, english: string, width?: number]
export type HintArea = { start: number, end: number }

export const topButtons = [
  { icon: 'btn_display', key: 'Display', english: 'Display' },
  { icon: 'btn_option', key: 'Option', english: 'Settings' },
  { icon: 'btn_language', key: 'Language', english: 'Language' },
  { icon: 'btn_copyright', key: 'Copyright', english: 'Legal Notices' },
  { icon: 'manual', key: 'Manual', english: 'Manuals' },
] as const

export const topX = (index: number) => 640 + (index - (topButtons.length - 1) / 2) * 96

export function local(art: Art, key: string, en: string) {
  const text = art.text(key)
  return !text || text === key ? en : text
}

export function help(ctx: Context, art: Art, items: Hint[], prefix: string, y: number,
                     mode: 'light' | 'dark' | 'resume' = 'light', pointVisible = false): HintArea[] {
  const color = mode === 'dark' ? '#fff' : art.model === 'nes' ? '#db2b00'
    : mode === 'resume' ? '#000' : '#a70000'
  const groups = items.map(([name, label, english, w = 30]) => {
    const text = local(art, prefix + label, english)
    const suffix = mode === 'dark' && name === 'direction_lateral' ? 'darkt' : mode
    const icon = name === 'direction' || name === 'direction_Lengthwise' ? 'Icon_' : 'icon_'
    const textWidth = art.fonts.labelWidth?.('s', text) ?? art.fonts.measure('s', text)
    return { name: icon + name + '_' + suffix, text, w, textWidth }
  })
  // Keep the 30 px gaps and native icon sizes. Long translations only
  // compress horizontally, and the same bounds drive touch hit testing.
  const left = mode === 'dark' ? 640 : pointVisible ? 252 : 76
  const right = mode === 'dark' ? 1180 : 1204
  const fixed = groups.reduce((sum, group) => sum + group.w + 4 + 30, -30)
  const labels = groups.reduce((sum, group) => sum + group.textWidth, 0)
  const scale = Math.min(1, (right - left - fixed) / Math.max(1, labels))
  const width = fixed + labels * scale
  let x = mode === 'dark' ? right - width : Math.max(left, 640 - width / 2)
  return groups.map(group => {
    // sys_hud floors the group centre and the child icon separately. Odd
    // label widths can therefore put the first glyph 5 px after the icon.
    const textWidth = group.textWidth * scale
    const groupWidth = textWidth + 4 + group.w
    const middle = Math.floor(x + groupWidth / 2)
    const start = middle + Math.floor((group.w - groupWidth) / 2) - group.w / 2
    const textX = Math.round(middle + group.w / 2 + 2 - textWidth / 2)
    const h = group.w > 30 ? 24 : 30
    art.sprite(ctx, group.name, start, y - h / 2, group.w, h)
    const maxWidth = scale < 1 ? art.fonts.measure('s', group.text) * scale : undefined
    art.fonts.draw(ctx, 's', group.text, textX, y, { color, valign: 'middle', maxWidth })
    x += groupWidth + 30
    return { start, end: textX + textWidth }
  })
}

// Clover uses the same corner and edge tiles for notices and full windows.
export function box(ctx: Context, art: Art, width: number, height: number, slim = false) {
  const w = width / 2, h = height / 2
  const suffix = slim ? '_slim' : ''
  ctx.fillStyle = '#000'
  ctx.fillRect(-w, -h, width, height)
  for (const sign of [-1, 1]) {
    ctx.save()
    ctx.scale(1, sign)
    art.sprite(ctx, 'dialog_line' + suffix, -w + 24, -h - 12, width - 48, 12)
    for (const side of [-1, 1]) {
      ctx.save()
      ctx.scale(side, 1)
      art.sprite(ctx, 'dialog_corner' + suffix, -w - 12, -h - 12, 36, 36)
      ctx.restore()
    }
    ctx.restore()
    if (height > 48) {
      ctx.save()
      ctx.rotate(sign * Math.PI / 2)
      art.sprite(ctx, 'dialog_line' + suffix, -h + 24, -w - 12, height - 48, 12)
      ctx.restore()
    }
  }
}
