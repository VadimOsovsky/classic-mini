import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ManualGestures } from '../web/src/menu/manualGestures.ts'

const point = (x: number, y: number, time = 0) => ({ x, y, time })
function reader() {
  const g = new ManualGestures()
  g.layout(800, 600, 4 / 3, true)
  return g
}

test('pinch keeps the paper under the moving midpoint, then continues with one finger', () => {
  const g = reader()
  g.down(1, point(0, 50))
  g.down(2, point(200, 50))
  g.move(2, point(340, 70, 10))
  g.move(1, point(-60, 70, 12))
  assert.deepEqual(g.view, { scale: 2, x: -60, y: -30 })
  g.up(1, point(-60, 70, 14))
  assert.equal(g.has(1), false)
  assert.equal(g.has(2), true)
  g.move(2, point(190, 110, 30))
  assert.deepEqual(g.view, { scale: 2, x: -210, y: 10 })
  assert.equal(g.up(2, point(190, 110, 140)), undefined)
})

test('pinching out to fit cannot turn a page on the trailing finger', () => {
  const g = reader()
  g.zoom(2, point(0, 0))
  g.down(1, point(-200, 0))
  g.down(2, point(200, 0))
  g.move(1, point(50, 0, 50))
  g.up(2, point(200, 0, 60))
  assert.equal(g.up(1, point(-300, 0, 90)), undefined)
  assert.deepEqual(g.view, { scale: 1, x: 0, y: 0 })
})

test('two fingers pan together and zoom is bounded even when contacts overlap', () => {
  const g = reader()
  g.zoom(2, point(0, 0))
  g.down(1, point(-100, 0))
  g.down(2, point(100, 0))
  g.move(1, point(-70, 20, 10))
  g.move(2, point(130, 20, 12))
  assert.deepEqual(g.view, { scale: 2, x: 30, y: 20 })
  g.cancel()
  g.down(1, point(0, 0))
  g.down(2, point(0, 0))
  g.move(2, point(150, 0, 25))
  assert.equal(g.view.scale, 5)
  g.pan(5000, -5000)
  assert.deepEqual(g.view, { scale: 5, x: 1600, y: -1200 })
})

test('a zoomed drag can reach an edge but only a separate swipe turns the page', () => {
  const g = reader()
  g.toggle()
  g.down(1, point(300, 0))
  assert.equal(g.up(1, point(-350, 0, 200)), undefined)
  assert.equal(g.view.x, -400)
  g.down(1, point(100, 0, 300))
  assert.equal(g.up(1, point(-100, 20, 500))?.turn, 1)
  g.layout(800, 600, 4 / 3, true)
  assert.deepEqual(g.view, { scale: 2, x: 400, y: 300 })
  g.down(1, point(-100, 0, 600))
  assert.equal(g.up(1, point(100, 0, 800))?.turn, -1)
})

test('flicks turn pages, slow short drags and steep diagonals do not', () => {
  const g = reader()
  g.down(1, point(0, 0))
  assert.equal(g.up(1, point(-35, 3, 32))?.turn, 1)
  g.down(1, point(0, 0))
  assert.equal(g.up(1, point(-35, 3, 300)), undefined)
  g.down(1, point(0, 0))
  assert.equal(g.up(1, point(150, -120, 150)), undefined)
  assert.equal(g.view.x, 0)
})

test('double tap zooms at the tap location and resets, cancellation clears tap history', () => {
  const g = reader()
  function tap(t: number) {
    g.down(1, point(100, -75, t))
    g.up(1, point(100, -75, t + 50))
  }
  tap(0)
  g.cancel()
  tap(100)
  assert.equal(g.zoomed, false)
  tap(200)
  assert.deepEqual(g.view, { scale: 2, x: -100, y: 75 })
  tap(600)
  tap(750)
  assert.deepEqual(g.view, { scale: 1, x: 0, y: 0 })
})

test('resizing keeps the centre of the view where possible and cancels pending gestures', () => {
  const g = reader()
  g.zoom(3, point(80, 60))
  g.down(1, point(0, 0))
  g.layout(400, 600, 4 / 3, false)
  assert.equal(g.active, false)
  assert.equal(g.up(1, point(300, 0, 140)), undefined)
  assert.deepEqual(g.view, { scale: 3, x: -80, y: -60 })
  g.layout(400, 1000, 4 / 3, false)
  assert.deepEqual(g.view, { scale: 3, x: -80, y: 0 })
})

test('panning follows a reversal immediately and a pause stops momentum', () => {
  const g = reader()
  g.zoom(2, point(0, 0))
  g.down(1, point(0, 200))
  g.move(1, point(0, -250, 80))
  g.move(1, point(0, -220, 100))
  assert.equal(g.view.y, -270)
  assert.equal(g.up(1, point(0, -220, 250)), undefined)
  g.down(1, point(0, 0, 300))
  assert.ok(g.up(1, point(0, 60, 340))!.velocity!.y > 0)
})
