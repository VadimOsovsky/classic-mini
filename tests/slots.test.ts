import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { box, help } from '../web/src/menu/home.ts'
import { Navigation } from '../web/src/menu/navigation.ts'
import { SlotPanel, trash } from '../web/src/menu/slots.ts'
import { drawPoint, drawSlots, parseSlots, pointErasure, pointHit, slotTarget, type Slots } from '../web/src/menu/suspend.ts'

const code = 'CLV-P-HABVJ'
const first = { id: '000000000000000a', seconds: 60 }
const second = { id: '000000000000000b', seconds: 120 }
const locked = { ...second, locked: true }
const saved = [first, null, locked, null]

function open(slots: Slots = saved, floating = false) {
  const panel = new SlotPanel()
  panel.setSlots(slots, floating, false, code)
  panel.enter(0)
  return panel
}

test('slot metadata requires an exact revision and a real boolean for protection', () => {
  const packet = value => parseSlots('slots ' + code + ' ' + JSON.stringify([
    { ...first, image: '-', ...value }, null, null, null,
  ]))
  assert.equal(packet({ locked: true })?.slots[0]?.locked, true)
  assert.equal(packet({})?.slots[0]?.locked, false)
  for (const invalid of [null, 1, 'false', {}]) assert.equal(packet({ locked: invalid }), undefined)
  assert.equal(packet({ id: first.id.toUpperCase() }), undefined)
})

test('late carousel replies retain slot metadata without decoding offscreen previews', () => {
  const png = 'iVBORw0KGgo='
  const data = 'slots ' + code + ' ' + JSON.stringify([{ ...locked, image: png }, null, null, null])
  const image = { src: 'data:image/png;base64,' + png } as HTMLImageElement
  const point = { code, image, since: 0, seconds: 120 }
  assert.deepEqual(parseSlots(data, point, 'CLV-P-HAAUJ')?.slots[0], { ...locked, image: undefined })
  assert.equal(parseSlots(data, point, code)?.slots[0]?.image, image)
})

test('Down from a temporary point focuses the closest save, B restores the floating cursor', () => {
  const panel = open(saved, true)
  panel.press('→', 100)
  assert.equal(panel.press('↓', 200), 'move')
  assert.equal(panel.mode, 'list')
  assert.equal(panel.slot, 0)
  panel.press('←', 300)
  assert.equal(panel.slot, 2)
  assert.equal(panel.press('START', 350), 'resume')
  assert.equal(panel.press('B', 400), 'cancel')
  assert.equal(panel.mode, 'floating')
  assert.equal(panel.slot, 1)
  assert.equal(panel.press('START', 450), 'resumePoint')
  assert.equal(panel.press('A', 500), 'save')
  panel.setSlots([first, second, locked, null], true, true, code)
  panel.setSlots([first, second, locked, null], false, true, code)
  assert.equal(panel.mode, 'list')
  assert.equal(panel.slot, 1)
  assert.equal(panel.press('↑', 600), 'back')
})

test('a disconnect during a save restores the pending floating card on resync', () => {
  const panel = open(saved, true)
  panel.press('→', 100)
  assert.equal(panel.press('A', 200), 'save')
  assert.equal(panel.effect?.kind, 'save')
  panel.setSlots(undefined, true, true, code)
  panel.setSlots(saved, true, true, code)
  assert.equal(panel.effect, undefined)
  assert.equal(panel.mode, 'floating')
  assert.equal(panel.press('START', 500), 'resumePoint')
})

// Capture the real draw order and the centre of each sprite, including
// translations applied to the parent card on impact.
function lockScene(locked: boolean, floating = false) {
  const nav = new Navigation('famicom', [{ code }])
  const slots = [{ ...first, locked }, second, null, null]
  nav.setSlots(slots, floating)
  nav.input('↓', true, 0)
  nav.input('↓', false, 1)
  const point = floating ? { code, seconds: 1, since: 0 } : undefined
  const sprites = []
  const stack = []
  let x = 0, y = 0
  const ctx = {
    globalAlpha: 1, fillRect() {}, scale() {}, rotate() {},
    save() { stack.push([x, y]) }, restore() { [x, y] = stack.pop() },
    translate(dx, dy) { x += dx; y += dy },
  }
  const art = {
    model: 'famicom', text: key => key, animation: name => name,
    fonts: { measure: () => 10, draw() {} },
    sprite(_, name, left, top, w, h) { sprites.push({ name, x: x + left + w / 2, y: y + top + h / 2, w, h }) },
  }
  function frame(age: number) {
    sprites.length = 0
    drawSlots(ctx, art, nav, 1000 + age, 1, point, nav.slots, help, box)
    const lock = sprites.find(({ name }) => name === 'icon_lock' || name === 'icon_unlock')
    if (lock && nav.panel.mode === 'list') {
      const cursor = sprites.filter(({ name }) => name.startsWith('cursor_game_'))
      assert.equal(cursor.length, 9)
      assert.ok(sprites.indexOf(lock) > sprites.indexOf(cursor.at(-1)))
    }
    return lock
  }
  return { nav, frame, point, ctx, art, sprites }
}

test('smoke stays at the live card position during transitions to the list and home', () => {
  const { nav, frame, point, ctx, art, sprites } = lockScene(false, true)
  const check = (at: number, x: number, y: number) => {
    const erase = pointErasure(nav, point, at)
    for (const age of [0, 100, 299]) {
      erase(ctx, art, at + age)
      const smoke = sprites.at(-1)
      assert.equal(smoke.name, 'smoke_64')
      assert.ok(Math.abs(smoke.x - x) < 0.001 && Math.abs(smoke.y - y) < 0.001)
    }
  }
  nav.panel.press('↓', 1000)
  frame(30)
  const large = sprites.find(s => s.name === 'resume_card_float')
  check(1030, large.x, large.y)
  nav.panel.press('B', 1500)
  nav.input('B', true, 2000)
  drawPoint(ctx, art, point, 2030, nav, nav.slide(2030))
  const home = sprites.find(s => s.name === 'resume_card_float_home')
  // The home frame's centre sits five pixels above its node.
  check(2030, home.x, home.y + 5)
})

test('the lock is above the cursor, switches at 100 ms and shrinks over the final 50 ms', () => {
  const { nav, frame } = lockScene(false)
  const icon = (name, scale) => ({ name, x: 184, y: 589.5, w: 48 * scale, h: 51 * scale })
  assert.equal(nav.panel.press('↓', 1000), 'lock')
  assert.deepEqual(frame(0), icon('icon_unlock', 2))
  // The animation must survive a fast reply and a cursor change.
  nav.setSlots([locked, first, null, null], false)
  assert.deepEqual(frame(99), icon('icon_unlock', 2))
  assert.deepEqual(frame(100), icon('icon_lock', 2))
  nav.panel.press('→', 1150)
  assert.deepEqual(frame(200), icon('icon_lock', 2))
  assert.deepEqual(frame(225), icon('icon_lock', 1.5))
  assert.deepEqual(frame(250), icon('icon_lock', 1))
})

test('a late response does not flash the old lock or restart the animation, failure rolls back', () => {
  for (const wasLocked of [false, true]) {
    const { nav, frame } = lockScene(wasLocked)
    nav.panel.press('↓', 1000)
    assert.equal(frame(0)?.name, wasLocked ? 'icon_lock' : 'icon_unlock')
    assert.equal(frame(100)?.name, wasLocked ? 'icon_unlock' : 'icon_lock')
    assert.equal(frame(225)?.w, 72)
    assert.equal(frame(250)?.w, wasLocked ? undefined : 48)
    assert.equal(frame(500)?.w, wasLocked ? undefined : 48)
    assert.equal(nav.slots[0].locked, wasLocked)
    nav.panel.failed()
    assert.equal(frame(550)?.w, wasLocked ? 48 : undefined)
    nav.panel.press('↓', 1600)
    nav.setSlots([{ ...second, locked: !wasLocked }, first, null, null], false)
    assert.equal(frame(1050)?.w, wasLocked ? undefined : 48)
  }
})

test('a protected overwrite hits at 100 ms, doubles the lock at 200 ms and settles at 650 ms', () => {
  const { nav, frame } = lockScene(true, true)
  assert.equal(nav.panel.press('A', 1000), 'bounce')
  assert.equal(nav.panel.press('→', 1100), undefined)
  assert.equal(frame(99)?.x, 184)
  assert.equal(frame(150)?.x, 193)
  assert.equal(frame(199)?.w, 48)
  assert.equal(frame(200)?.w, 96)
  assert.equal(frame(200)?.x, 175)
  assert.equal(frame(250)?.x, 189)
  assert.deepEqual([300, 400, 500, 600].map(t => frame(t)?.y), [584, 596, 584, 590])
  assert.equal(frame(625)?.w, 72)
  assert.equal(frame(650)?.w, 48)
})

test('trash rejection shakes the selected protected card immediately without a falling point', () => {
  const { nav, frame } = lockScene(true)
  nav.panel.press('SELECT', 400)
  nav.panel.press('←', 450)
  assert.equal(nav.panel.press('A', 1000), 'bounce')
  assert.equal(frame(50)?.x - frame(0)?.x, 9)
  assert.equal(frame(99)?.w, 48)
  assert.equal(frame(100)?.w, 96)
  assert.equal(frame(525)?.w, 72)
  assert.equal(frame(550)?.w, 48)
  assert.equal(nav.panel.mode, 'move')
})

test('a protected card can move and resume, but cannot be overwritten or sent to trash', () => {
  const panel = open([locked, null, null, null], true)
  assert.equal(panel.press('A', 100), 'bounce')
  assert.equal(panel.tick(900), undefined)
  panel.press('↓', 1000)
  assert.equal(panel.press('A', 1200), 'resume')
  assert.equal(panel.press('SELECT', 1300), 'click')
  panel.press('←', 1500)
  assert.equal(panel.slot, trash)
  assert.equal(panel.press('A', 2000), 'bounce')
  assert.equal(panel.mode, 'move')
  assert.equal(panel.press('yes', 2200), undefined)
  panel.press('←', 2500)
  assert.equal(panel.slot, 3)
  assert.equal(panel.press('A', 3000), 'moveSlot')
  assert.equal(panel.source, 0)
  assert.equal(panel.slots?.[0], locked)
  panel.setSlots([null, null, null, locked], true, true, code)
  assert.equal(panel.source, undefined)
  assert.equal(panel.cursors[code], 3)
  assert.equal(panel.press('↓', 3500), 'lock')
})

test('a changed server revision cancels an overwrite, transfer or open confirmation', () => {
  const panel = open(saved, true)
  panel.press('A', 0)
  panel.tick(300)
  panel.setSlots([{ ...first, locked: true }, null, locked, null], true, true, code)
  assert.equal(panel.tick(400), undefined)
  assert.equal(panel.holdProgress, 0)
  for (const step of ['move', 'confirm']) {
    const p = open()
    p.press('SELECT', 0)
    if (step === 'confirm') {
      p.press('←', 100)
      p.press('A', 200)
      p.press('→', 500)
    }
    assert.equal(p.mode, step)
    p.setSlots([second, null, locked, null], false, true, code)
    assert.equal(p.mode, 'list')
    assert.equal(p.source, undefined)
    assert.equal(p.confirmYes, false)
    assert.equal(p.press('yes', 900), undefined)
  }
})

test('trash starts on Cancel, ignores repeat, and requires a separate explicit confirmation', () => {
  const p = open()
  p.press('SELECT', 0)
  p.press('←', 100)
  assert.equal(p.press('A', 200), 'click')
  assert.equal(p.mode, 'confirm')
  assert.equal(p.press('→', 600, '', true), undefined)
  assert.equal(p.press('START', 620), undefined)
  assert.equal(p.press('A', 700), 'cancel')
  assert.equal(p.mode, 'move')
  p.press('A', 1000)
  p.press('→', 1300)
  p.release()
  assert.equal(p.press('A', 1400), 'cancel')
  p.press('A', 1700)
  p.press('→', 2000)
  assert.equal(p.press('A', 2100), 'delete')
  assert.equal(p.source, 0)
  assert.equal(p.slot, trash)
  p.failed()
  assert.equal(p.mode, 'list')
  assert.equal(p.slot, 0)
  assert.equal(p.press('yes', 2200), undefined)
})

test('touch on an empty list cell cannot launch a neighbour, taps outside the dialog cannot delete', () => {
  const nav = new Navigation('famicom', [{ code }])
  nav.setSlots(saved, false)
  nav.input('↓', true, 0)
  const hit = (x, y) => slotTarget(nav, x, y, [])
  assert.equal(hit(510, 540), undefined)
  assert.equal(hit(770, 540), 2)
  nav.panel.press('SELECT', 50)
  assert.equal(hit(1158, 588), trash)
  nav.panel.select(trash, 150)
  nav.panel.press('A', 700)
  assert.equal(hit(1158, 588), undefined)
  assert.equal(hit(640, 492), undefined)
  assert.equal(hit(496, 492), 'no')
  assert.equal(hit(784, 492), 'yes')
  assert.equal(nav.panel.press('yes', 850), undefined)
  assert.equal(nav.panel.press('yes', 950), 'delete')
  assert.equal(pointHit(135, 603, false), true)
})

const ui = (model: string) => 'assets/' + model + '/usr/share/clover-ui/resources/'
for (const model of ['famicom', 'nes'] as const) {
  test(model + ' slot frames and wing animations resolve to the original atlases',
    { skip: !existsSync(ui(model)) || !existsSync(ui('famicom')) }, () => {
      const read = path => JSON.parse(readFileSync(path, 'utf8'))
      const atlas = read(ui(model) + 'sprites/' + (model === 'nes' ? 'nes' : 'hvc') + '.json').sprites
      const labels = read(ui('famicom') + 'strings/jpn_ja/strings.json').strings
      const sprites = new Set<string>()
      const ctx = { globalAlpha: 1, save() {}, restore() {}, rotate() {}, fillRect() {}, scale() {}, translate() {} }
      const art = {
        model, text: key => model === 'nes' ? key : labels[key],
        fonts: { measure: () => 50, lineHeight: () => 28, wrap: (_, text) => text.split('\n'),
          draw(_, size, text) { assert.ok(text && !text.startsWith('sys_'), text) } },
        animation(name, ms) {
          const { frames } = read(ui('famicom') + 'animation/' + name + '.spriteanim')
          for (const [, sprite] of frames) assert.ok(atlas[sprite], sprite)
          assert.ok(ms >= 0)
          return frames[0][1]
        },
        sprite(_, name, ...coords) {
          assert.ok(atlas[name.endsWith('.png') ? name : name + '.png'], name)
          assert.ok(coords.every(Number.isFinite), name)
          sprites.add(name)
        },
      }
      const nav = new Navigation(model, [{ code }])
      const point = { code, seconds: 3, since: 0 }
      drawPoint(ctx, art, point, 300, nav, 0)
      drawPoint(ctx, art, { ...point, code: 'CLV-P-XXXXX' }, 300, nav, 0)
      assert.ok(sprites.has('icon_resume_btn_B'))
      pointErasure(nav, point, 300)(ctx, art, 330)
      assert.ok(sprites.has('smoke_64_1.png'))
      const small = pointErasure(nav, { ...point, code: 'CLV-P-XXXXX' }, 300)
      small(ctx, art, 330)
      assert.ok(sprites.has('smoke_32_1.png'))
      sprites.clear()
      small(ctx, art, 600)
      assert.equal(sprites.size, 0)
      nav.setSlots(saved, true)
      nav.input('↓', true, 0)
      const frame = ms => {
        sprites.clear()
        return drawSlots(ctx, art, nav, ms, 1, point, nav.slots, help, box)
      }
      assert.equal(frame(500).length, 4)
      assert.ok(sprites.has('registration_frame'))
      assert.ok(sprites.has('icon_lock'))
      nav.panel.press('A', 600)
      nav.panel.tick(800)
      frame(800)
      assert.ok(sprites.has('resume_wingL_1'))
      assert.ok(!sprites.has('registration_frame'))
      nav.panel.up('A', 810)
      nav.panel.press('↓', 1100)
      assert.equal(frame(1400).length, 5)
      nav.panel.press('↓', 1500)
      frame(1550)
      assert.ok(sprites.has('icon_unlock'))
      nav.panel.press('SELECT', 1800)
      nav.panel.press('←', 2000)
      assert.equal(frame(2300).length, 3)
      nav.panel.press('A', 2500)
      frame(2800)
      assert.ok(sprites.has('icon_exclamation'))
      assert.ok(sprites.has('btn_dialog_on'))
      nav.panel.press('yes', 2900)
      nav.setSlots([null, null, locked, null], true)
      for (const ms of [3010, 3150, 4000]) frame(ms)
    })
}
