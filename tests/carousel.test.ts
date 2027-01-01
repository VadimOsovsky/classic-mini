import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { carouselHit, drawCarousel, expandGame } from '../web/src/menu/carousel.ts'
import { CarouselScroll } from '../web/src/menu/carouselScroll.ts'
import { Fonts, parseFont } from '../web/src/menu/fonts.ts'
import { Navigation } from '../web/src/menu/navigation.ts'
import { menuLayout } from '../web/src/menu/layout.ts'
import { drawHome, drawPlaying, drawReturnButton } from '../web/src/menu/home.ts'
import { help, local } from '../web/src/menu/hud.ts'
import { Panel } from '../web/src/menu/panel.ts'
import { arrowHit, floatingHit, pointHit, slotHit, slotTarget } from '../web/src/menu/suspend.ts'

function scene(model: 'famicom' | 'nes' = 'famicom') {
  const games = Array.from({ length: 30 }, (_, i) => ({
    code: String(i), title: String(i).padStart(2, '0'), players: 1,
  }))
  const nav = new Navigation(model, games)
  const sprites = []
  const images = []
  const ctx = {
    globalAlpha: 1, translate() {}, scale() {}, rotate() {}, save() {}, restore() {}, fillRect() {},
    drawImage(image, x, y) { images.push([image.code, x, y]) },
  }
  const art = {
    model, fonts: { draw() {}, measure: () => 10 }, animation: name => name, text: key => key,
    sprite(context, name, x, y) { sprites.push([name, x, y, context.globalAlpha]) },
    cover({ code }, small) {
      if (!small) return { code, naturalWidth: 228, naturalHeight: 156 }
      const naturalWidth = Number(code) < 21 ? 40 : Number(code) < 26 ? 28 : 26
      return { code, naturalWidth, naturalHeight: 26 }
    },
  }
  function draw(now) {
    sprites.length = images.length = 0
    drawCarousel(ctx, art, nav, now)
  }
  return { ctx, nav, art, sprites, images, draw }
}

test('drag tracks the finger across the seam and keeps slots with their game', () => {
  const { nav, art, ctx, sprites } = scene()
  nav.setSlots([{ id: '0123456789abcdef', seconds: 5 }, null, null, null], false)
  assert.equal(nav.games[0].saveMask, 1)
  nav.scroll = new CarouselScroll(nav.position(0), 0)
  nav.scroll.drag(-0.75, 50)
  drawCarousel(ctx, art, nav, 50)
  assert.equal(nav.index, 0)
  assert.equal(nav.highlighted, 29)
  assert.equal(nav.games[0].saveMask, 1)
  assert.equal(nav.games[29].saveMask, undefined)
  assert.equal(carouselHit(art, nav, 50, 192, 360), 29)
  assert.deepEqual(sprites.filter(([name]) => name === 'cursor_game_1.png').map(([, x]) => x), [56, 312])
  assert.equal(nav.selectGame(), 'move')
  assert.equal(nav.index, 29)
  assert.equal(nav.position(50), 30.5)
  assert.equal(nav.input('→', true, 51), 'move')
  assert.equal(nav.index, 0)
  assert.equal(nav.tick(291), undefined)
  assert.equal(nav.tick(292), 'move')
})

test('flicks coast by speed, snap exactly and do not depend on frame rate', () => {
  for (const sign of [-1, 1]) {
    for (const interval of [8, 16, 80]) {
      const scroll = new CarouselScroll(1.5, 0)
      for (let t = interval; t <= 80; t += interval) scroll.drag(sign * t / 80, t)
      scroll.release(80, true)
      assert.ok(scroll.moving)
      let previous = scroll.position
      for (let t = 80 + interval; t <= 720; t += interval) {
        scroll.tick(t)
        assert.ok(sign * (scroll.position - previous) >= 0)
        previous = scroll.position
      }
      assert.equal(scroll.position, 1.5 + sign * 3)
      assert.equal(scroll.moving, false)
    }
  }
})

test('a pause drops momentum, a reversal changes direction and reduced motion skips the glide', () => {
  const paused = new CarouselScroll(1.5, 0)
  paused.drag(1.1, 60)
  paused.drag(1.1, 220)
  paused.release(220, true)
  paused.tick(900)
  assert.equal(paused.position, 2.5)
  const reversed = new CarouselScroll(1.5, 0)
  reversed.drag(2, 60)
  reversed.drag(1, 120)
  reversed.release(120, true)
  reversed.tick(900)
  assert.ok(reversed.position < 2.5)
  const reduced = new CarouselScroll(1.5, 0)
  reduced.drag(1.1, 60)
  reduced.release(60, false)
  assert.equal(reduced.position, 2.5)
  assert.equal(reduced.moving, false)
})

test('only registered points for games with backup data warn, using the disk or cartridge icon', () => {
  const { sprites, nav, art, draw } = scene()
  nav.games[0].saveCount = 1
  nav.setSlots([{ id: '0123456789abcdef', seconds: 5 }, null, null, null], true)
  nav.input('↓', true, 0)
  nav.input('↓', false, 1)
  draw(400)
  assert.ok(!sprites.some(([name]) => name === 'popup_warning'))
  nav.input('↓', true, 500)
  draw(900)
  assert.ok(sprites.some(([name]) => name === 'popup_warning'))
  assert.ok(sprites.some(([name]) => name === 'icon_casette_hvc'))
  nav.games[0].disk = true
  draw(1000)
  assert.ok(sprites.some(([name]) => name === 'icon_disk'))
  nav.games[0].saveCount = 0
  draw(1100)
  assert.ok(!sprites.some(([name]) => name === 'popup_warning'))
})

test('Famicom layout keeps the two clipped neighbours and native thumbnail spacing', () => {
  const { sprites, nav, art, images, draw } = scene()
  draw(0)
  assert.deepEqual(images.slice(0, 6).map(([code]) => code), ['29', '0', '1', '2', '3', '4'])
  assert.deepEqual(images[1], ['0', 142, 258])
  assert.deepEqual(images[6], ['0', 83.5, 540])
  assert.deepEqual(sprites.find(([name]) => name === 'cursor_game_1.png'),
    ['cursor_game_1.png', 120, 212, 1])
  assert.equal(carouselHit(art, nav, 0, 12, 360), 29)
  assert.equal(carouselHit(art, nav, 0, 384, 360), undefined)
  assert.equal(carouselHit(art, nav, 0, 141, 550), 1)
})

test('thumbnails keep the same baseline and touch targets across launch, Reset and late point updates', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { ctx, art, images, nav, draw } = scene(model)
    for (const [w, h] of [[1280, 720], [1180, 730], [1180, 776], [1180, 800], [1180, 820], [1194, 834], [1024, 768]]) {
      nav.layout = menuLayout(w, h)
      images.length = 0
      drawPlaying(ctx, art, nav)
      const strip = images.slice(6)
      assert.equal(strip.length, nav.games.length)
      for (const code of [nav.games[0].code, nav.games[1].code, undefined]) {
        nav.pointCode = code
        draw(150)
        assert.deepEqual(images.slice(6), strip)
        strip.forEach(([, x, y], i) => assert.equal(carouselHit(art, nav, 150, x + 1, y + 1), i))
      }
    }
  }
})

test('the strip follows fractional drags and taps hit the visible thumbnail during easing', t => {
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => Reflect.deleteProperty(globalThis, 'matchMedia'))
  const { ctx, art, images } = scene()
  const games = Array.from({ length: 100 }, (_, i) => ({
    code: String(i), title: String(i).padStart(3, '0'), players: 1,
  }))
  const nav = new Navigation('nes', games, { code: '50' })
  function center(ms: number) {
    images.length = 0
    drawCarousel(ctx, art, nav, ms)
    const [, x, y] = images.find(([code, , y]) => code === '50' && y === nav.layout.thumbBottom - 26)
    assert.equal(carouselHit(art, nav, ms, x + 1, y + 1), 50)
    return x + 13
  }
  assert.equal(center(0), 640)
  nav.scroll = new CarouselScroll(nav.position(0), 0)
  nav.scroll.drag(0.25, 30)
  assert.equal(nav.highlighted, 50)
  assert.equal(center(30), 640 - 27 / 4)
  nav.selectGame(54, 30)
  assert.equal(nav.index, 54)
  assert.equal(center(30), 640 - 27 / 4)
  const midway = center(110)
  assert.ok(midway < 640 - 27 / 4 && midway > 640 - 4 * 27)
  nav.input('←', true, 110)
  assert.equal(center(110), midway)
  assert.equal(center(270), 640 - 3 * 27)
})

test('thumbnail arrow crosses unequal widths smoothly and stays at the ends on wrap', () => {
  const { nav, ctx, draw } = scene()
  const arrows: number[] = []
  ctx.translate = x => arrows.push(x)
  nav.selectGame(20)
  nav.scroll = new CarouselScroll(nav.position(0), 0)
  for (const fraction of [0, 0.5, 1]) {
    nav.scroll.drag(fraction, 100 * fraction)
    draw(100 * fraction)
  }
  assert.equal(arrows[1], Math.floor((arrows[0] + arrows[2] + 1) / 2))
  assert.equal(arrows[2] - arrows[0], 35)
  nav.scroll.drag(9.4, 200)
  assert.equal(nav.thumbnailPosition(200), 29)
  nav.scroll.drag(9.6, 220)
  assert.equal(nav.thumbnailPosition(220), 0)
})

test('a long thumbnail strip follows the selection without scaling or losing touch targets', () => {
  const { ctx, art, images } = scene()
  const games = Array.from({ length: 120 }, (_, i) => ({
    code: String(i), title: String(i).padStart(3, '0'), players: 1,
  }))
  const nav = new Navigation('famicom', games, {}, menuLayout(1180, 820))
  const { thumbBottom: bottom } = nav.layout
  ctx.fillRect = () => assert.fail('the thumbnail strip has no frame or background')
  for (const index of [0, 60, 119, 0]) {
    nav.moveTo(index, 0)
    images.length = 0
    drawCarousel(ctx, art, nav, 500)
    const visible = images.filter(([, , y]) => y === bottom - 26)
    assert.ok(visible.length < games.length)
    const [, x] = visible.find(([code]) => code === String(index))
    const width = art.cover(nav.games[index], true).naturalWidth
    assert.equal(x + width / 2, index === 0 ? 24 + width / 2 : index === 119 ? 1256 - width / 2 : 640)
    assert.equal(carouselHit(art, nav, 500, x + width / 2, bottom - 10), index)
    assert.equal(carouselHit(art, nav, 500, x + width, bottom - 10), undefined)
  }
})

test('landscape covers fill the card width and keep footer controls aligned', () => {
  const { ctx, art, nav, sprites } = scene()
  for (const [width, height, growth] of [[1280, 720, 0], [1180, 820, 30]]) {
    nav.layout = menuLayout(width, height)
    const frame = nav.cursorFrame(0)
    assert.equal(frame.width, 240 + growth)
    assert.equal(frame.height, 264 + growth)
    const left = frame.x - frame.width / 2, bottom = frame.y + frame.height / 2
    const covers = []
    ctx.drawImage = (image, ...args) => { if (image.code === '0') covers.push(args) }
    sprites.length = 0
    drawCarousel(ctx, art, nav, 0)
    const coords = name => sprites.find(s => s[0] === name).slice(1, 3)
    assert.deepEqual(coords('game_card_active.png'), [left, frame.y - frame.height / 2])
    if (growth) assert.deepEqual(coords('game_card_cursor'), [left - 6, frame.y - frame.height / 2 - 6])
    assert.deepEqual(coords('icon_1P_active.png'), [left + frame.width - 72, bottom - 45])
    assert.deepEqual(coords('icon_Resume_off_active.png'), [left + 23, bottom - 33])
    const [x, y, w, h] = covers[0]
    assert.equal(w, frame.width - 12)
    assert.equal(x, left + 6)
    assert.equal(y + h / 2, frame.y - 24)
    assert.ok(Math.abs(w / h - 228 / 156) < 1e-10)
    assert.equal(carouselHit(art, nav, 0, left + 1, bottom - 1), 0)
    assert.equal(carouselHit(art, nav, 0, left - 1, bottom - 1), undefined)
  }
})

test('the cursor uses the destination card corners throughout the descent from the toolbar', () => {
  for (const model of ['nes', 'famicom'] as const) {
    for (const [width, height] of [[1920, 1080], [2360, 1460], [2048, 1536]]) {
      const { nav, art, draw } = scene(model)
      nav.layout = menuLayout(width, height)
      nav.input('↑', true, 0)
      nav.input('↑', false, 1)
      nav.input('↓', true, 400)
      const cursors = []
      art.sprite = (_, name, ...bounds) => {
        if (name === 'game_card_cursor' || name === 'cursor_game_1.png') cursors.push([name, ...bounds])
      }
      for (const ms of [400, 416, 480, 550, 690, 700]) {
        cursors.length = 0
        draw(ms)
        const { x, y, width: w, height: h } = nav.cursorFrame(ms)
        assert.deepEqual(cursors, [nav.layout.cardWidth > 240
          ? ['game_card_cursor', x - w / 2 - 6, y - h / 2 - 6, w + 12, h + 12]
          : ['cursor_game_1.png', x - w / 2 - 16, y - h / 2 - 16, 32, 32]])
      }
    }
  }
})

test('only the card under the cursor loses its shadow, including both layers during a fade', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { ctx, art, nav } = scene(model)
    const cards = []
    art.sprite = (_, name, x, y, width, height, shadow) => {
      if (name.startsWith('game_card') && name.endsWith('.png')) cards.push({ x, shadow })
    }
    nav.moveTo(1, 0)
    for (const [w, h] of [[1280, 720], [1180, 730], [1180, 820], [1024, 768]]) {
      nav.layout = menuLayout(w, h)
      const { cardWidth, stride } = nav.layout
      const left = 640 + nav.offset * stride - cardWidth / 2
      for (const ms of [100, 500]) {
        cards.length = 0
        drawCarousel(ctx, art, nav, ms)
        const selected = cards.filter(card => card.x === left)
        assert.equal(selected.length, ms === 100 ? 2 : 1)
        for (const card of cards) assert.equal(card.shadow, card.x !== left)
      }
    }
  }
})

test('portrait boxes fill the available height while FDS sleeves keep their smaller proportions', () => {
  const { ctx, art, nav } = scene()
  const original = art.cover
  art.cover = (game, small) => small ? original(game, small) :
    { code: game.code, naturalWidth: 140, naturalHeight: game.disk ? 156 : 204 }
  for (const [width, height, expected] of [[1280, 720, 204], [1180, 730, 210], [1180, 820, 234]]) {
    nav.layout = menuLayout(width, height)
    const frame = nav.cursorFrame(0)
    for (const disk of [false, true]) {
      nav.games[0].disk = disk
      const covers = []
      ctx.drawImage = (image, ...args) => { if (image.code === '0') covers.push(args) }
      drawCarousel(ctx, art, nav, 0)
      const [x, y, w, h] = covers[0]
      assert.ok(Math.abs(w - expected * 140 / 204) < 1e-10)
      assert.ok(Math.abs(h - expected * (disk ? 156 / 204 : 1)) < 1e-10)
      assert.equal(x + w / 2, frame.x)
      assert.ok(Math.abs(y + h / 2 - (frame.y - 24)) < 1e-10)
      assert.ok(y + h <= frame.y + frame.height / 2 - 54 + 1e-10)
    }
  }
})

test('landscape tablets use the full height and keep carousel and slot touches aligned', () => {
  const { ctx, art, nav, sprites, images } = scene()
  for (const [width, height] of [[1180, 820], [1194, 834], [1180, 730], [1024, 768], [1280, 720]]) {
    const layout = nav.layout = menuLayout(width, height)
    assert.ok(Math.abs(layout.height * width / 1280 - height) < 0.001)
    assert.equal(nav.cursorFrame(0).y, layout.cardY)
    sprites.length = images.length = 0
    drawHome(ctx, art, nav, 0)
    const header = sprites.find(([name]) => name === 'menubar_U')[2]
    const footer = sprites.find(([name]) => name === 'menubar_L')[2]
    assert.ok(header >= -24 && header <= -15)
    assert.ok(footer <= layout.height - 90 && footer >= layout.height - 99)
    assert.equal(images[1][2], layout.cardY - 24 - (layout.cardWidth - 12) / 228 * 78)
    assert.equal(carouselHit(art, nav, 0, 256, layout.cardY + 120), 0)
    assert.equal(carouselHit(art, nav, 0, 141, images[6][2] + 13), 1)
  }
  nav.layout = menuLayout(1180, 820)
  nav.pointCode = nav.games[0].code
  images.length = 0
  drawCarousel(ctx, art, nav, 0)
  assert.ok(images[6][2] + 26 < nav.layout.extra + nav.layout.pointOffset + 588 - 95)
  assert.equal(carouselHit(art, nav, 0, 141, images[6][2] + 13), 1)
  nav.setSlots([null, null, null, null], true)
  nav.input('↓', true, 0)
  assert.equal(slotTarget(nav, 510, nav.layout.extra + 540, []), 1)
  assert.equal(slotTarget(nav, 394, nav.layout.extra + 330, []), '→')
  nav.panel.mode = 'confirm'
  assert.equal(slotTarget(nav, 784, nav.layout.centerY + 132, []), 'yes')
  assert.equal(slotTarget(nav, 784, 492, []), undefined)
})

test('reversing a move continues the active-card fade at its current opacity', () => {
  const { nav, draw, sprites } = scene()
  const alpha = () => sprites.filter(([name]) => name === 'game_card_active.png').map(s => s[3])
  nav.moveTo(1, 0)
  draw(50)
  assert.deepEqual(alpha(), [0.75, 0.25])
  nav.moveTo(0, 50)
  draw(150)
  assert.deepEqual(alpha(), [0.875, 0.125])
  draw(250)
  assert.deepEqual(alpha(), [1])
})

test('active layers continue between frames, even when two inputs arrive before the first paint', () => {
  const { nav, draw, sprites } = scene()
  nav.moveTo(1, 0)
  nav.moveTo(2, 50)
  draw(150)
  const layers = sprites.filter(([name]) => name === 'game_card_active.png')
  assert.deepEqual(layers.map(([, x, , alpha]) => [x, alpha]), [[136, 0.25], [392, 0.125], [648, 0.5]])
})

test('visible cards use the MiSTer mask for ordinary and protected positions across selections', () => {
  const { nav, draw, sprites, art, ctx } = scene()
  nav.games[1].saveMask = 0x41
  nav.pointCode = nav.games[1].code
  const slot = { id: '0123456789abcdef', seconds: 4 }
  nav.setSlots([null, { ...slot, locked: true }, null, slot], false)
  drawHome(ctx, art, nav, 0)
  assert.equal(nav.games[0].saveMask, 0x28)
  assert.deepEqual(sprites.filter(([name]) => name.includes('Resume_lock')).map(s => s.slice(0, 3)),
    [['icon_Resume_lock_active.png', 183, 459], ['icon_Resume_lock.png', 463, 459]])
  assert.deepEqual(sprites.find(([name]) => name === 'icon_resume_wing.png').slice(1, 3), [554, 228])
  nav.moveTo(1, 10)
  draw(300)
  assert.equal(sprites.some(([name]) => name === 'icon_resume_wing.png'), false)
  assert.deepEqual(sprites.filter(([name]) => name.includes('Resume_lock')).map(s => s.slice(0, 3)),
    [['icon_Resume_lock.png', 183, 459], ['icon_Resume_lock_active.png', 463, 459]])
})

test('gameplay dims the background and adds scanlines in the same frame on both consoles', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { ctx, art, nav } = scene(model)
    const fills = []
    ctx.fillRect = (...rect) => fills.push([...rect, ctx.globalAlpha, ctx.globalCompositeOperation])
    drawPlaying(ctx, art, nav)
    assert.deepEqual(fills.shift(), [0, 0, 1280, 720, 1, undefined])
    assert.deepEqual(fills.shift(), [0, 0, 1280, 720, 0.65, 'saturation'])
    assert.deepEqual(fills.shift(), [0, 0, 1280, 720, 0.61, 'source-over'])
    assert.deepEqual(fills, Array.from({ length: 180 }, (_, i) => [0, i * 4, 1280, 2, 0.2, 'source-over']))
  }
})

test('return button shadow follows each console’s card corners', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { ctx, art } = scene(model)
    const fills = []
    ctx.clearRect = () => {}
    ctx.fillRect = (x, y, w, h) => fills.push({ color: ctx.fillStyle, x, y, w, h })
    drawReturnButton(ctx, art)
    const shadow = fills.filter(r => r.color === '#000')
    const face = fills.filter(r => r.color === '#122345')
    assert.equal(face.find(r => r.y === 6).x, model === 'nes' ? 9 : 18)
    assert.deepEqual(shadow, face.map(r => ({ ...r, color: '#000', x: r.x + 6, y: r.y + 6 })))
  }
})

test('launch enlarges the selected card around its own centre without blending sprites', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { ctx, art, nav, sprites } = scene(model)
    const transforms = []
    ctx.translate = (x, y) => transforms.push([x, y])
    ctx.scale = (x, y) => transforms.push([x, y])
    expandGame(ctx, art, nav, 100, 2)
    assert.deepEqual(transforms, [[256, 360], [2, 2]])
    assert.ok(sprites.some(([name]) => name === 'game_card_active.png'))
    assert.ok(sprites.every(([, , , alpha]) => alpha === 1))
  }
})

test('five toolbar icons preserve the Famicom row height and both measured Japanese HUD rows', () => {
  const { ctx, art, nav, sprites } = scene()
  // Widths measured from the supplied Japanese S bitmap font, including the
  // last glyph's ink rather than the pen advance to a hypothetical next glyph.
  const widths = [73, 162, 54, 126, 180, 73, 55, 38]
  art.fonts.labelWidth = () => widths.shift() ?? 10
  const labels = []
  art.fonts.draw = (_, size, text, x, y) => { if (size === 's' && y === 612) labels.push(x) }
  const icons = () => sprites.filter(([name]) => ['btn_display', 'btn_language', 'manual'].includes(name))
    .map(([, x, y]) => [Math.round(x), Math.round(y)])
  assert.deepEqual(drawHome(ctx, art, nav, 0).map(hint => hint.start), [265, 402, 628, 806])
  assert.deepEqual(labels, [300, 436, 722, 888])
  assert.deepEqual(icons(), [[412, 25], [604, 25], [796, 25]])
  nav.input('↑', true, 0)
  sprites.length = labels.length = 0
  widths.unshift(36) // caption of the display icon
  assert.deepEqual(drawHome(ctx, art, nav, 300).map(hint => hint.start), [354, 597, 734, 854])
  assert.deepEqual(labels, [388, 632, 769, 888])
  assert.deepEqual(icons(), [[405, 23], [604, 30], [796, 30]])
  assert.deepEqual(sprites.find(([name]) => name === 'cursor_1.png').slice(1, 3), [384, 15])
  assert.ok(!sprites.some(([name]) => name.startsWith('cursor_game_')))
})

test('toolbar and in-game manual fills extend under all four edges of the stationary cursor', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { ctx, art, nav } = scene(model)
    const bounds = new Map<string, number[]>()
    art.sprite = (_, name, x, y, w, h) => bounds.set(name, [x, y, w, h])
    function checkFrame() {
      const [x, y, w, h] = bounds.get('btn_menubar_active')!
      // The 6 px border ends at the centre of each 32 px corner tile.
      const [left, top] = bounds.get('cursor_1.png')!
      const [right, bottom] = bounds.get('cursor_9.png')!
      const overlaps = [left + 16 - x, top + 16 - y, x + w - right - 16, y + h - bottom - 16]
      assert.ok(overlaps.every(px => px >= 1 && px < 6), String(overlaps))
      bounds.clear()
    }
    nav.layout = menuLayout(2732, 2048)
    drawPlaying(ctx, art, nav)
    checkFrame()
    nav.input('↑', true, 0)
    drawHome(ctx, art, nav, 100)
    assert.deepEqual(bounds.get('btn_menubar_active')!.slice(2), [96, 70])
    for (let i = 0; i < nav.topCount; i++) {
      nav.selectTop(i, i * 400 + 200)
      drawHome(ctx, art, nav, i * 400 + 500)
      checkFrame()
    }
  }
})

test('both systems use the selected language and fall back only when the string is absent', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { art, nav, ctx, sprites } = scene(model)
    const key = 'sys_menubarU_cm_Language'
    assert.equal(local(art, key, 'Language'), 'Language')
    art.text = () => ''
    assert.equal(local(art, key, 'Language'), 'Language')
    art.text = id => id === key ? 'Язык' : id
    const labels = []
    art.fonts.draw = (_, size, text) => { if (size === 's') labels.push(text) }
    nav.input('↑', true, 0)
    nav.selectTop(2, 1)
    drawHome(ctx, art, nav, 301)
    assert.deepEqual(labels, ['Язык', 'Game List', 'Select', 'Back', 'OK'])
    assert.equal(sprites.find(([name]) => name === 'btn_menubar_active')[1], 590)
    assert.equal(sprites.find(([name]) => name === 'cursor_1.png')[1], 576)
    assert.equal(sprites.find(([name]) => name === 'btn_language')[1], 640 - 36 * 1.2)
  }
})

test('only NES substitutes English for missing slot labels', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { art, nav, ctx } = scene(model)
    const labels: string[] = []
    art.fonts.draw = (_, size, text) => { if (size === 'm') labels.push(text) }
    nav.setSlots([null, null, null, null], false)
    nav.input('↓', true, 0)
    drawHome(ctx, art, nav, 500)
    const empty = model === 'nes' ? 'NO DATA' : 'sys_resume_Empty'
    assert.equal(labels.filter(text => text === empty).length, 4)
  }
})

const nesAssets = 'assets/nes/usr/share/clover-ui/resources'
for (const locale of ['eur_ru', 'usa_en', 'eur_fr', 'eur_de', 'eur_it', 'eur_es', 'eur_nl', 'eur_pt']) {
  const path = 'assets/nes/var/squashfs/usr/share/clover-ui/resources/strings/' + locale + '/strings.json'
  test(locale + ' HUD labels fit the game and point rows and each icon and label hit the same action',
    { skip: !existsSync(path) }, () => {
      const { strings } = JSON.parse(readFileSync(path, 'utf8'))
      const readFace = (size: string) => {
        const bytes = Uint8Array.from(readFileSync(nesAssets + '/fonts/nes/' + size + '.fnt'))
        return { ...parseFont(bytes.buffer), atlas: () => ({} as HTMLCanvasElement) }
      }
      const s = readFace('s'), m = readFace('m'), l = readFace('l')
      const fonts = new Fonts({ s, m, l, title: l, copyright: s })
      for (const model of ['nes', 'famicom'] as const) {
        const { art, nav, ctx } = scene(model)
        const rows = []
        art.text = key => strings[key] ?? key
        art.fonts.measure = fonts.measure.bind(fonts)
        art.fonts.labelWidth = fonts.labelWidth.bind(fonts)
        art.fonts.draw = (_, size, text, x, y, style) => {
          if (size === 's' && (y === 612 || y === 669)) rows.push({ x, y, text, maxWidth: style.maxWidth })
        }
        const point = { code: nav.games[0].code, seconds: 1, since: 0 }
        const slots = [{ id: '0123456789abcdef', seconds: 12 }, null, null, null]
        nav.setSlots(slots, true)
        const check = (ms, keys, actions, showPoint) => {
          rows.length = 0
          const targets = drawHome(ctx, art, nav, ms, { point: showPoint ? point : undefined })
          const labels = rows.filter(row => row.y === (actions ? 669 : 612))
          const prefix = actions ? 'sys_resume_hud_' : 'sys_gametitlelist_hud_'
          assert.deepEqual(labels.map(row => row.text), keys.map(k => strings[prefix + k]))
          assert.equal(targets.length, labels.length)
          for (const [i, { start, end }] of targets.entries()) {
            const { x, text, maxWidth } = labels[i]
            if (locale === 'eur_ru' || locale === 'usa_en') assert.equal(maxWidth, undefined)
            assert.ok(start >= (actions ? 75 : 251) && end <= 1205)
            assert.ok(i === 0 || start - targets[i - 1].end > 20)
            const scale = maxWidth === undefined ? 1 : maxWidth / fonts.measure('s', text)
            assert.ok(Math.abs(end - x - fonts.labelWidth('s', text) * scale) < 0.001)
            if (actions) {
              assert.equal(slotTarget(nav, start + 1, 669, targets), actions[i])
              assert.equal(slotTarget(nav, end - 1, 669, targets), actions[i])
            }
          }
        }
        check(300, ['Menu', 'Resume', 'Sort', 'Decide'], undefined, true)
        nav.input('↓', true, 400)
        check(700, ['Select', 'GameStart', 'Return', 'Register'], ['→', 'START', 'B', 0], true)
        nav.setSlots(slots, false)
        check(1100, ['Lock', 'Select', 'Change', 'GameStart', 'Return'], ['↓', '→', 'SELECT', 'START', 'B'], false)
      }
    })
}

test('oversize translations fit within the panel without changing the icon size or hit targets', () => {
  const { ctx, art } = scene()
  art.fonts.measure = () => 300
  const bounds = []
  art.fonts.draw = (_, __, ___, x, y, { maxWidth }) => bounds.push(x + maxWidth)
  const targets = help(ctx, art, [['direction_lateral', 'Select', 'Select'],
    ['B', 'Return', 'Back'], ['A', 'Decide', 'OK']], 'sys_option_hud_', 74, 'dark')
  assert.ok(targets[0].start >= 639 && targets.at(-1).end <= 1181)
  assert.deepEqual(targets.map(t => t.end), bounds)
  assert.ok(targets.every((t, i) => i === 0 || t.start > targets[i - 1].end + 20))
})

test('the title and covers rise 52 and 69 pixels above the empty slot panel', () => {
  const { ctx, art, nav, sprites, images } = scene()
  nav.setSlots([null, null, null, null], false)
  nav.input('↓', true, 0)
  for (const ms of [100, 200]) {
    sprites.length = images.length = 0
    drawHome(ctx, art, nav, ms)
    assert.equal(sprites.find(([name]) => name === 'caption_title.png')[2], 145 - 52 * ms / 200)
    assert.equal(images[1][2], 258 - 69 * ms / 200)
    assert.equal(sprites.find(([name]) => name === 'cursor_game_1.png')[2], 212 - 69 * ms / 200)
  }
})

test('the sort notice persists for one second and fades over another despite card changes', () => {
  const { ctx, art, nav } = scene()
  const labels = []
  art.fonts.draw = (_, size, text) => { if (size === 'l') labels.push([text, ctx.globalAlpha]) }
  nav.input('SELECT', true, 0)
  nav.input('SELECT', false, 1)
  nav.moveTo(1, 100)
  for (const ms of [1000, 1500, 2000]) {
    ctx.globalAlpha = 1
    drawHome(ctx, art, nav, ms)
  }
  assert.deepEqual(labels, [['By 2-Player Games', 1], ['By 2-Player Games', 0.5]])
})

test('display shows matching 4:3 captures in every menu language and highlights the confirmed mode', () => {
  for (const [model, language, analog, pixel] of [
    ['famicom', 'ja', 'アナログ', 'ピクセル'],
    ...['nes', 'famicom'].flatMap(model => [
      [model, 'ru', 'Аналоговый', 'Пиксельный'], [model, 'en', 'Analog', 'Pixel'],
    ]),
  ]) {
    const { ctx, art, sprites } = scene()
    const labels: string[] = []
    art.model = model
    art.language = language
    const captures = []
    art.previews = Object.fromEntries(['analog', 'pixel'].map(code => {
      const png = readFileSync('web/src/menu/previews/' + code + '.png')
      return [code, { code, naturalWidth: png.readUInt32BE(16), naturalHeight: png.readUInt32BE(20) }]
    }))
    ctx.drawImage = (image, ...args) => captures.push([image.code, ...args])
    art.fonts.draw = (_, size, text) => { if (size === 'm') labels.push(text) }
    const options = { display: 'rgb', toggles: [] }
    const display = new Panel(art, [], 0, 0, options)
    assert.equal(display.index, 1)
    display.input('→')
    display.draw(ctx, 300)
    assert.deepEqual(labels, [analog, pixel])
    assert.deepEqual(captures, [
      ['analog', 0, 0, 512, 224, 328, 276, 240, 180],
      ['pixel', 0, 8, 256, 224, 712, 276, 240, 180],
    ])
    assert.equal(sprites.find(([name]) => name === 'cursor_option')[1], 448 - 180)
    assert.equal(sprites.find(([name]) => name === 'radiobtn_on')[1], 832 - 18)
    display.input('A')
    assert.equal(options.display, model === 'nes' ? 'av' : 'rf')
  }
})

test('slot and floating clocks show each snapshot down to the second', () => {
  const { ctx, nav, art } = scene()
  const times: string[] = []
  art.fonts.draw = (_, size, text) => {
    if (size === 's' && /^\d+:/.test(text)) times.push(text)
  }
  const point = { code: nav.games[0].code, since: 0, seconds: 61 }
  nav.setSlots([0, 19, 3599, 360000].map((seconds, i) => ({ id: String(i), seconds, locked: i === 3 })), true)
  nav.input('↓', true, 0)
  for (const now of [500, 30000]) {
    times.length = 0
    drawHome(ctx, art, nav, now, { point })
    assert.deepEqual(times.sort(), ['0:00:00', '0:00:19', '0:01:01', '0:59:59', '99:59:59'])
  }
})

test('an occupied slot uses its screenshot and a single cursor on the point', () => {
  const { ctx, nav, art, sprites, images } = scene()
  const saved = {
    id: '0123456789abcdef', seconds: 61,
    image: { code: 'thumbnail', naturalWidth: 256, naturalHeight: 224 },
  }
  nav.setSlots([null, null, null, saved], false)
  nav.input('↓', true, 0)
  const hints = drawHome(ctx, art, nav, 500)
  assert.equal(hints.length, 5)
  assert.equal(sprites.filter(([name]) => name === 'resume_card_empty').length, 3)
  assert.equal(sprites.filter(([name]) => name?.startsWith('cursor_game_')).length, 9)
  assert.equal(sprites.filter(([name]) => name === 'icon_Resume_on_active.png').length, 1)
  assert.equal(sprites.filter(([name]) => name === 'registration_frame').length, 0)
  assert.deepEqual(images.at(-1), ['thumbnail', -81, -73])
})

test('a save lands without waiting for MiSTer, with rollback and no provisional revision', () => {
  for (const overwrite of [false, true]) {
    const { ctx, nav, art, sprites, images } = scene()
    const picture = code => ({ code, naturalWidth: 256, naturalHeight: 224 })
    const point = { code: nav.games[0].code, since: 0, seconds: 61, image: picture('new') }
    const previous = overwrite ? { id: '0123456789abcdef', seconds: 2, image: picture('old') } : null
    nav.setSlots([previous, null, null, null], true)
    nav.input('↓', true, 0)
    nav.input('↓', false, 1)
    const times: string[] = []
    art.fonts.draw = (_, size, text) => { if (size === 's' && /^\d+:/.test(text)) times.push(text) }
    function frame(ms) {
      sprites.length = images.length = times.length = 0
      return drawHome(ctx, art, nav, ms, { point })
    }
    assert.equal(nav.input('A', true, 500), overwrite ? 'push' : 'save')
    if (overwrite) assert.equal(nav.tick(900), 'save')
    const landing = overwrite ? 920 : 600
    frame(landing - 1)
    assert.deepEqual(images.at(-1), ['new', -80, -70])
    for (const ms of [landing, landing + 250, landing + 1500]) {
      assert.equal(frame(ms).length, 5)
      assert.ok(images.some(([key, x, y]) => key === 'new' && x === -81 && y === -73))
      assert.ok(times.includes('0:01:01'))
      assert.equal(sprites.filter(([name]) => name === 'resume_card_empty').length, 3)
      assert.ok(sprites.some(([name]) => name === 'icon_Resume_on_active.png'))
      assert.equal(nav.slots[0], previous)
    }
    nav.panel.failed()
    assert.equal(frame(landing + 1600).length, 4)
    assert.deepEqual(images.at(-1), ['new', -80, -70])
    assert.equal(times.includes('0:00:02'), overwrite)
    assert.equal(sprites.some(([name]) => name === 'icon_Resume_on_active.png'), overwrite)
  }
})

test('a floating point and an occupied slot keep separate screenshots during overwrite', () => {
  const { ctx, nav, art, sprites, images } = scene()
  const picture = code => ({ code, naturalWidth: 256, naturalHeight: 224 })
  const point = { code: nav.games[0].code, since: 0, seconds: 300, image: picture('new') }
  const saved = { id: '0123456789abcdef', seconds: 90, image: picture('old') }
  nav.setSlots([null, saved, null, null], true)
  drawHome(ctx, art, nav, 300, { point })
  assert.deepEqual(images.at(-1), ['new', -60, -55])
  assert.ok(pointHit(159, 588))
  assert.ok(pointHit(52, 534))
  assert.ok(sprites.some(([name]) => name === 'wing_m_1'))
  sprites.length = images.length = 0
  nav.input('↓', true, 500)
  nav.selectSlot(1, 520)
  nav.input('A', true, 600)
  nav.tick(900)
  assert.equal(drawHome(ctx, art, nav, 900, { point }).length, 4)
  assert.equal(slotHit(510, 540), 1)
  assert.equal(slotHit(510, 302), undefined)
  assert.equal(arrowHit(1, 654, 302), '→')
  assert.ok(floatingHit(1, 510, 302))
  assert.ok(floatingHit(1, 650, 200))
  assert.deepEqual(images.slice(-2).map(([code]) => code), ['old', 'new'])
  assert.equal(sprites.filter(([name]) => name === 'resume_card_empty').length, 3)
  assert.ok(sprites.some(([name]) => name === 'resume_wingL_1'))
  for (const tile of ['registration_frame', 'registration_icon', 'meter_gauge', 'arrow_left', 'arrow_right']) {
    assert.ok(!sprites.some(([name]) => name === tile), tile)
  }
})
