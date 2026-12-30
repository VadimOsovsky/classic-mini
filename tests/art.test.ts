import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { setImmediate } from 'node:timers/promises'

async function loadArt(t: TestContext) {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('.png')) return { shortCircuit: true, format: 'module', source: 'export default import.meta.url' }
      if (url.endsWith('/menu/fonts.ts')) {
        return { shortCircuit: true, format: 'module', source: 'export function loadFonts() { return {} }' }
      }
      return next(url, context)
    },
  })
  t.after(() => hooks.deregister())
  return import('../web/src/menu/art.ts')
}

const animationDir = 'assets/famicom/usr/share/clover-ui/resources/animation/'
test('smoke and trash match every authored frame on a 60 Hz clock', { skip: !existsSync(animationDir) }, async t => {
  const { preload } = await loadArt(t)
  const animations = Object.fromEntries(['smoke_32', 'smoke_64', 'trash_in'].map(name =>
    [name, JSON.parse(readFileSync(animationDir + name + '.spriteanim', 'utf8')).frames]))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ catalogue: [], animations }))
  Object.assign(globalThis, { Image: class { async decode() {} } })
  t.after(() => Reflect.deleteProperty(globalThis, 'Image'))
  const { art } = await preload('famicom')
  for (const [name, frames] of Object.entries(animations)) {
    const ticks = name === 'trash_in' ? 2 : 1
    for (let i = 0; i < frames.length * ticks; i++) {
      assert.equal(art.animation(name, i * 1000 / 60), frames[Math.floor(i / ticks)][1], name + ' frame ' + i)
    }
  }
})

test('preload waits for both regional cover sets and switching only reads decoded pairs', async t => {
  const { preload, warmup } = await loadArt(t)
  const catalogue = [
    { code: 'A', europeanCover: true }, { code: 'B' }, { code: 'C', europeanCover: true },
  ]
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('menu.json')
    ? Response.json({ catalogue, animations: {} }) : new Response(''))
  const decoded: string[] = []
  const scan = Promise.withResolvers<void>()
  const thumbnail = Promise.withResolvers<void>()
  class Image {
    src = ''
    removeAttribute() {}
    naturalWidth = 28
    naturalHeight = 40
    async decode() {
      decoded.push(this.src)
      if (this.src.endsWith('covers-eu/A.png')) await scan.promise
      if (this.src.endsWith('covers-eu/C.png')) throw Error('unavailable')
      if (this.src.startsWith('data:')) await thumbnail.promise
    }
  }
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage() {} }),
    toDataURL: () => 'data:eu-thumb',
  }
  Object.assign(globalThis, { Image, document: { createElement: () => canvas } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'Image')
    Reflect.deleteProperty(globalThis, 'document')
  })

  warmup()
  await setImmediate()
  assert.ok(!decoded.some(url => url.includes('/covers')))
  let ready = false
  const loading = preload('nes').then(result => { ready = true; return result })
  await setImmediate()
  assert.equal(ready, false)
  assert.equal(decoded.filter(url => url.includes('/covers/')).length, 6)
  assert.equal(decoded.filter(url => url.includes('/covers-eu/')).length, 2)
  scan.resolve()
  await setImmediate()
  assert.equal(ready, false)
  assert.deepEqual([canvas.width, canvas.height], [28, 40])
  thumbnail.resolve()
  const { art, games } = await loading
  const count = decoded.length
  for (const eu of [true, false, true]) {
    for (const game of games) {
      game.useEuropeanCover = eu
      const european = eu && game.code === 'A'
      const path = '/classic-mini/mini/nes/covers' + (european ? '-eu/' : '/') + game.code
      assert.equal(art.cover(game).src, path + '.png')
      assert.equal(art.cover(game, true).src, european ? 'data:eu-thumb' : path + '_small.png')
    }
  }
  assert.equal(decoded.length, count)
  catalogue.push({ code: 'NEW' })
  assert.equal((await preload('nes')).games.at(-1)?.code, 'NEW')
})

test('a stalled catalogue times out even when the socket stays healthy', async t => {
  const { preload } = await loadArt(t)
  Object.assign(globalThis, { Image: class { async decode() {} } })
  t.after(() => Reflect.deleteProperty(globalThis, 'Image'))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', () => new Promise(() => {}))
  const result = assert.rejects(preload('nes'), /timed out/)
  await setImmediate()
  t.mock.timers.tick(8000)
  await result
})

test('one pack holds every image and only the matching USB catalogue can reuse it', async t => {
  const { preload } = await loadArt(t)
  const catalogue = [{ code: 'A' }, { code: 'B' }]
  let coverPack = 'first'
  const requested: string[] = []
  const delayed = Promise.withResolvers<void>()
  let count = 0
  class Image {
    src = ''
    async decode() {
      if (this.src.startsWith('blob:') && ++count === 4) await delayed.promise
    }
  }
  Object.assign(globalThis, { Image })
  t.after(() => Reflect.deleteProperty(globalThis, 'Image'))
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('menu.json')) return Response.json({ catalogue, coverPack, animations: {} })
    if (!url.includes('/covers')) return new Response('')
    requested.push(url)
    const form = new FormData()
    for (const { code } of catalogue) {
      for (const suffix of ['', '_small']) {
        form.append('covers/' + code + suffix + '.png', new Blob(['image'], { type: 'image/png' }))
      }
    }
    return new Response(form)
  })
  let ready = false
  const loading = preload('nes').then(result => { ready = true; return result })
  await setImmediate()
  assert.equal(ready, false)
  delayed.resolve()
  const { art, games } = await loading
  for (const game of games) {
    assert.ok(art.cover(game))
    assert.ok(art.cover(game, true))
  }
  assert.equal(count, 4)
  const again = await preload('nes')
  assert.equal(again.art.cover(games[0]), art.cover(games[0]))
  assert.deepEqual(requested, ['/classic-mini/mini/nes/covers/first'])
  coverPack = 'second'
  const fresh = await preload('nes')
  assert.notEqual(fresh.art.cover(games[0]), art.cover(games[0]))
  assert.equal(requested.at(-1), '/classic-mini/mini/nes/covers/second')
  assert.equal(count, 8)
})
