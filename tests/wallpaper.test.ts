import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Chase, Pictures, Wallpaper } from '../web/src/menu/wallpaper.ts'
import { drawHome } from '../web/src/menu/home.ts'
import { Navigation } from '../web/src/menu/navigation.ts'
import type { Art, Game } from '../web/src/menu/types.ts'
import { menuLayout } from '../web/src/menu/layout.ts'
import { createCanvas } from '@napi-rs/canvas'

test('Luigi enters first, hits the block and changes the background before Mario', t => {
  t.mock.method(Math, 'random', () => 0.5)
  const chase = new Chase()
  function frames(count: number) {
    for (let i = 0; i < count; i++) chase.tick()
  }
  frames(59)
  assert.ok(chase.luigi.hidden && chase.mario.hidden)
  frames(160)
  assert.equal(chase.luigi.x, 0)
  assert.equal(chase.color, '')
  frames(19)
  assert.equal(chase.luigi.sprite, 4)
  assert.equal(chase.color, '#527e20')
  assert.ok(chase.blockY > 0)
  frames(30)
  assert.equal(chase.blockY, 0)
  assert.equal(chase.luigi.y, 0)
  frames(400)
  assert.equal(chase.color, '#af4a46')
  assert.equal(chase.previous, '#527e20')
})

test('the first run follows display time even when refresh timestamps straddle ticks', () => {
  const start = 60_000.3
  const layout = menuLayout(2360, 1640)
  const art = { characters: {} as HTMLImageElement, palette: [], groups: {}, mask: [] }
  for (const hz of [30, 60, 120]) {
    const scene = new Wallpaper(start)
    const xs: number[] = []
    const ctx = new Proxy({ translate: (x: number) => xs.push(x) }, {
      get: (target, key) => Reflect.get(target, key) ?? (() => {}),
    }) as unknown as CanvasRenderingContext2D
    for (let i = 0; i < 2 * hz; i++) {
      const ms = start + 1500 + i * 1000 / hz + (i % 2 ? 0.5 : -0.5)
      scene.draw(ctx, art, layout, ms)
      assert.equal(xs.length, i + 1)
      assert.equal(xs[i], 1252 - i * 240 / hz, `${hz} Hz, frame ${i}`)
    }
  }
})

test('intro repaints match full frames at fractional scale and after resize', () => {
  const tiles = createCanvas(128, 64)
  const ink = tiles.getContext('2d')
  ink.fillStyle = '#fff'
  ink.fillRect(0, 0, 128, 64)
  const art = {
    model: 'nes',
    wallpaper: { characters: tiles, palette: ['', '#fff'], mask: [],
      groups: { default: [{ rows: ['!'], direction: '9' }] } },
    sprite(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, w: number, h: number) {
      ctx.fillStyle = name === 'menubar_L' ? '#eee' : '#c00'
      ctx.fillRect(x, y, w, h)
    },
  } as unknown as Art
  const scene = new Wallpaper(0)
  const nav = new Navigation('nes', [{ code: 'a', title: 'a' } as Game])
  for (const [width, height, times] of [
    [1031, 773, [800, 1400, 1425, 1510]],
    [987, 663, [1620, 1876, 3241, 3799, 3800]],
  ] as const) {
    nav.layout = menuLayout(width, height)
    function surface() {
      const ctx = createCanvas(width, height).getContext('2d')
      ctx.scale(width / 1280, height / nav.layout.height)
      ctx.imageSmoothingEnabled = false
      return ctx as unknown as CanvasRenderingContext2D
    }
    const ctx = surface(), reference = surface()
    const pixels = (c: CanvasRenderingContext2D) => Buffer.from(c.getImageData(0, 0, width, height).data.buffer)
    for (const ms of times) {
      drawHome(ctx, art, nav, ms, { wallpaper: scene })
      drawHome(reference, art, nav, ms, { wallpaper: new Wallpaper(0) })
      assert.ok(pixels(ctx).equals(pixels(reference)), 'frame at ' + ms)
    }
  }
})

test('all games and variants appear once per pass even without play history', () => {
  const picture = (id: string) => ({ rows: [id], direction: 'A' })
  const groups = { default: [picture('a')], 'CLV-P-NAAXE': [picture('b'), picture('c')], 'CLV-P-NABVE': [picture('d')] }
  const pictures = new Pictures()
  const pass = () => Array.from({ length: 4 }, () => pictures.next(groups).rows[0])
  const first = pass(), second = pass()
  assert.notEqual(first.at(-1), second[0])
  for (const list of [first, second]) assert.deepEqual(list.sort(), ['a', 'b', 'c', 'd'])
})

test('assembled pixels share crisp edges at fractional device scales while moving', t => {
  t.mock.method(Math, 'random', () => 0.37)
  const art = {
    characters: createCanvas(128, 64) as unknown as HTMLImageElement,
    palette: ['', '#fff', '#ff0000'], mask: Array(126).fill(' '.repeat(21)),
    groups: { default: [{ rows: Array.from({ length: 10 }, (_, i) =>
      (i % 2 ? '!"' : '"!').repeat(5)), direction: '9' }] },
  }
  for (const [width, height] of [[1280, 720], [1031, 773], [1827, 1066]]) {
    const layout = menuLayout(width, height)
    const ctx = createCanvas(width, height).getContext('2d')
    ctx.scale(width / 1280, height / layout.height)
    const scene = new Wallpaper(0)
    for (const ms of [5865, 6000, 6200]) {
      scene.draw(ctx as unknown as CanvasRenderingContext2D, art, layout, ms)
      const { data } = ctx.getImageData(Math.round(width / 2) - 24, Math.round(height / 2) - 24, 48, 48)
      const colors = new Set<number>()
      for (let i = 0; i < data.length; i += 4) {
        assert.equal(data[i], 255)
        assert.equal(data[i + 1], data[i + 2])
        colors.add(data[i + 1])
      }
      assert.deepEqual(colors, new Set([0, 255]))
    }
  }
})

test('assembled sprite translates as a single bitmap on every frame', t => {
  t.mock.method(Math, 'random', () => 0.37)
  const art = {
    characters: createCanvas(128, 64) as unknown as HTMLImageElement,
    palette: ['', '#fff', '#ff0000'], mask: Array(126).fill(' '.repeat(21)),
    groups: { default: [{ rows: ['!"!"!', '"!"!!', '!""!"'], direction: '9' }] },
  }
  const width = 1031, height = 773
  const layout = menuLayout(width, height)
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.scale(width / 1280, height / layout.height)
  const scene = new Wallpaper(0)
  const origins = new Set<number>()
  let reference: Uint8ClampedArray | undefined
  for (let frame = 0; frame < 60; frame++) {
    scene.draw(ctx as unknown as CanvasRenderingContext2D, art, layout, 6000 + frame * 1000 / 60)
    const area = ctx.getImageData(420, 300, 180, 170)
    const first = area.data.findIndex((value, i) => i % 4 === 0 && value === 255) / 4
    assert.ok(first >= 0)
    origins.add(first)
    const sprite = ctx.getImageData(420 + first % 180, 300 + Math.floor(first / 180), 70, 44).data
    reference ??= sprite
    assert.deepEqual(sprite, reference, 'frame ' + frame)
  }
  assert.ok(origins.size > 20)
})

test('interrupted entry reverses without a position jump, including on a taller tablet', () => {
  const ctx = new Proxy({}, { get: () => () => {} }) as CanvasRenderingContext2D
  for (const height of [720, 960]) {
    const scene = new Wallpaper(0)
    const layout = menuLayout(1280, height)
    const draw = (ms: number) => scene.draw(ctx, { characters: {} as HTMLImageElement,
      palette: [], groups: {}, mask: [] }, layout, ms)
    assert.equal(draw(0), 0)
    const before = draw(290)
    assert.ok(before > 0)
    scene.wake(290)
    assert.equal(draw(290), before)
    scene.wake(480)
    assert.ok(scene.finished(580))
    assert.equal(draw(580), 0)
  }
})
