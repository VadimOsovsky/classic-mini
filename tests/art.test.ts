import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { setImmediate } from 'node:timers/promises'

test('preload waits for both regional cover sets and switching only reads decoded pairs', async t => {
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
  const { preload } = await import('../web/src/menu/art.ts')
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
  assert.equal((await preload('nes')).art, art)
  assert.equal(decoded.length, count)
  catalogue.push({ code: 'NEW' })
  assert.equal((await preload('nes', true)).games.at(-1)?.code, 'NEW')
})
