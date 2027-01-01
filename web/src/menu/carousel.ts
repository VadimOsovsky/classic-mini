import type { Navigation } from './navigation.ts'
import type { Art, Game } from './types.ts'

const cx = 640
const wrap = (index: number, size: number) => ((index % size) + size) % size

// sys_cursor moves nine sprites together. Its 32 px corners sit on the
// target edges. The centre strips overlap the corners by one pixel.
export function drawCursor(ctx: CanvasRenderingContext2D, art: Art, x: number, y: number,
                           width: number, height: number, rounded = false) {
  const left = [x - width / 2 - 16, x - width / 2 + 16, x + width / 2 - 16]
  const top = [y - height / 2 - 16, y - height / 2 + 16, y + height / 2 - 16]
  const prefix = rounded ? 'cursor_game_' : 'cursor_'
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      art.sprite(ctx, `${prefix}${row * 3 + col + 1}.png`, left[col], top[row],
        col === 1 ? width - 31 : 32, row === 1 ? height - 31 : 32)
    }
  }
}

function cardCursor(ctx: CanvasRenderingContext2D, art: Art, layout: Navigation['layout'],
                    x: number, y: number, width = layout.cardWidth, height = layout.cardHeight) {
  // Choose the corners from the destination, even on the first frame of the descent.
  if (layout.cardWidth > 240) {
    art.sprite(ctx, 'game_card_cursor', x - width / 2 - 6, y - height / 2 - 6, width + 12, height + 12)
  } else drawCursor(ctx, art, x, y, width, height, true)
}

function card(ctx: CanvasRenderingContext2D, art: Art, game: Game, layout: Navigation['layout'], x: number, y: number,
              active: number, mask: number, floating: boolean, focused: boolean) {
  const { cardWidth, cardHeight } = layout
  const left = x - cardWidth / 2, right = x + cardWidth / 2
  const top = y - cardHeight / 2, bottom = y + cardHeight / 2
  const players = game.players === 1 ? '1P' : game.simultaneous ? '2P_simultaneous' : '1P-2P'
  function layer(suffix: string) {
    art.sprite(ctx, `game_card${suffix}.png`, left, top, cardWidth + 6, cardHeight + 6, !focused)
    art.sprite(ctx, `icon_${players}${suffix}.png`, right - 72, bottom - 45, 57, 33)
    for (let i = 0; i < 4; i++) {
      const state = mask & (16 << i) ? 'lock' : mask & (1 << i) ? 'on' : 'off'
      art.sprite(ctx, `icon_Resume_${state}${suffix}.png`, left + 23 + i * 24, bottom - 33, 18, 18)
    }
  }
  // sys_game_card fades only the active overlay. The box art doesn't fade.
  if (active < 1) layer('')
  if (active > 0) {
    const alpha = ctx.globalAlpha
    ctx.globalAlpha *= active
    layer('_active')
    ctx.globalAlpha = alpha
  }
  const cover = art.cover(game)
  // The cover area excludes the 6 px top edge and the 54 px footer.
  // A disk sleeve (140 × 156) keeps the width of a 140 × 204 cartridge box.
  const maxHeight = (cardHeight - 60) * (game.disk ? 156 / 204 : 1)
  const scale = Math.min((cardWidth - 12) / cover.naturalWidth, maxHeight / cover.naturalHeight)
  const w = cover.naturalWidth * scale, h = cover.naturalHeight * scale
  // The cover TextureComponent is filtered during subpixel movement, unlike
  // the pixel-aligned SpriteComponents that form its frame.
  const smoothing = ctx.imageSmoothingEnabled
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(cover, x - w / 2, y - 24 - h / 2, w, h)
  ctx.imageSmoothingEnabled = smoothing
  if (floating && active < 1) art.sprite(ctx, 'icon_resume_wing.png', right - 78, top, 78, 54)
}

export function expandGame(ctx: CanvasRenderingContext2D, art: Art, nav: Navigation, ms: number, scale: number) {
  const game = nav.games[nav.index]
  const { stride, cardY, cardLift } = nav.layout
  ctx.save()
  ctx.translate(cx + (nav.index - nav.position(ms)) * stride, cardY - cardLift * nav.lift(ms))
  ctx.scale(scale, scale)
  card(ctx, art, game, nav.layout, 0, 0, 1, game.saveMask ?? 0, false, true)
  cardCursor(ctx, art, nav.layout, 0, 0)
  ctx.restore()
}

// sys_thumbnail_icon uses actual PNG widths and 1 px horizontal spacing.
// The Famicom set has several different box proportions in the same row.
function thumbnails(art: Art, nav: Navigation, ms: number) {
  const { thumbBottom } = nav.layout
  let x = 0
  const strip = nav.games.map(game => {
    const image = art.cover(game, true)
    const item = { image, x, y: thumbBottom - image.naturalHeight }
    x += image.naturalWidth + 1
    return item
  })
  const width = x - 1
  // Interpolate between image centres, since adjacent covers may differ
  // in both width and height. Drawing and hit testing use the same offset.
  const position = nav.thumbnailPosition(ms)
  const left = strip[Math.floor(position)], right = strip[Math.ceil(position)]
  const t = position - Math.floor(position)
  const a = left.x + left.image.naturalWidth / 2
  const b = right.x + right.image.naturalWidth / 2
  const center = a + (b - a) * t
  // Keep short catalogues centred. Pan long ones with the selection, stopping
  // at either end with enough room for the arrow over the outermost cover.
  const margin = 24
  const offset = width <= 1280 - 2 * margin ? cx - width / 2
    : Math.max(1280 - margin - width, Math.min(margin, cx - center))
  for (const item of strip) item.x += offset
  return { strip, arrowX: center + offset, arrowY: left.y + (right.y - left.y) * t }
}

export function carouselHit(art: Art, nav: Navigation, ms: number, x: number, y: number) {
  const { stride, cardWidth, cardHeight, cardY, thumbBottom } = nav.layout
  if (Math.abs(y - cardY) < cardHeight / 2) {
    const center = nav.position(ms)
    const index = Math.round(center + (x - cx) / stride)
    if (Math.abs(x - cx - (index - center) * stride) < cardWidth / 2) {
      return wrap(index, nav.games.length)
    }
  } else if (y >= thumbBottom - 40 && y < thumbBottom) {
    const { strip } = thumbnails(art, nav, ms)
    const index = strip.findIndex(t => x >= t.x && x < t.x + t.image.naturalWidth && y >= t.y)
    if (index >= 0) return index
  }
}

// The core restores cartridge RAM as part of the state. Only show this
// warning when a registered point actually has focus in the list.
function backupWarning(ctx: CanvasRenderingContext2D, art: Art, game: Game, x: number, y: number) {
  const icon = art.model === 'nes' ? 'icon_casette_nes' : game.disk ? 'icon_disk' : 'icon_casette_hvc'
  art.sprite(ctx, 'popup_warning', x - 210, y - 195, 420, 108)
  art.sprite(ctx, icon, x - 192, y - 180, 60, 60)
  const label = art.text('sys_resume_attention')
  const text = label && label !== 'sys_resume_attention' ? label :
    'Resuming from a suspend point\nwill overwrite in-game save data.'
  const rows = text.split('\n')
  rows.forEach((line, i) => {
    art.fonts.draw(ctx, 's', line, x - 126, y - 150 + (i - (rows.length - 1) / 2) * 24,
      { color: '#000', valign: 'middle', maxWidth: 320 })
  })
}

export function drawCarousel(ctx: CanvasRenderingContext2D, art: Art, nav: Navigation,
                             ms: number, pointFocused = false, slide = 0) {
  const { games, highlighted: index } = nav
  const resumeProgress = nav.lift(ms)
  const landed = nav.panel.landedSlot(ms)
  const titleY = nav.layout.titleY - 52 * resumeProgress - slide
  const { stride, cardLift } = nav.layout
  const cardY = nav.layout.cardY - cardLift * resumeProgress - slide
  art.sprite(ctx, 'caption_title.png', cx - 513, titleY - 33, 1026, 66)
  art.fonts.draw(ctx, 'title', games[index].name, cx, titleY - 2, {
    color: art.model === 'famicom' ? '#000' : '#fff',
    align: 'center', valign: 'middle', maxWidth: 1000,
  })

  const center = nav.position(ms)
  const focus = center + nav.offset
  const showCursor = nav.focus !== 'top' && !pointFocused
  for (let i = Math.ceil(center - 3); i <= center + 3; i++) {
    const slot = wrap(i, games.length)
    const x = cx + (i - center) * stride
    const game = games[slot]
    const pending = slot === nav.index && landed !== undefined ? 1 << landed : 0
    // Crossfade the two neighbouring frames with the finger. A stationary
    // cursor would cut across both covers midway through a drag.
    const active = nav.scroll ? Math.max(0, 1 - Math.abs(i - focus)) : nav.cardAlpha(slot, ms)
    card(ctx, art, game, nav.layout, x, cardY, active, (game.saveMask ?? 0) | pending,
      game.code === nav.pointCode, showCursor && i === (nav.scroll ? Math.round(focus) : index))
    if (nav.scroll && active > 0) {
      ctx.save()
      ctx.globalAlpha *= active
      cardCursor(ctx, art, nav.layout, x, cardY)
      ctx.restore()
    }
  }
  if (showCursor && !nav.scroll) {
    const frame = nav.cursorFrame(ms)
    cardCursor(ctx, art, nav.layout, frame.x, frame.y - slide, frame.width, frame.height)
  }
  if (nav.focus === 'slots' && (nav.panel.mode === 'list' || landed !== undefined) && games[index].saveCount > 0) {
    backupWarning(ctx, art, games[index], cx + nav.offset * stride, cardY)
  }

  const { strip, arrowX, arrowY } = thumbnails(art, nav, ms)
  // An odd-width strip starts on a half-pixel. Clover filters the texture
  // images here but uses nearest-neighbour sampling for its animated arrow.
  ctx.save()
  if (slide) ctx.translate(0, slide)
  ctx.imageSmoothingEnabled = true
  for (const { image, x, y } of strip) {
    if (x + image.naturalWidth > 0 && x < 1280) ctx.drawImage(image, x, y)
  }
  ctx.imageSmoothingEnabled = false
  ctx.translate(Math.floor(arrowX), Math.round(arrowY))
  ctx.scale(1, -1)
  art.sprite(ctx, art.animation('cursor_thumbnails', ms), -18, 0, 36, 24)
  ctx.restore()
}
