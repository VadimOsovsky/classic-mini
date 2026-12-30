import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { Fonts, parseFont } from '../web/src/menu/fonts.ts'
import { displayNames, languageChoices, languageName, regionLabels } from '../web/src/menu/language.ts'

test('BMFont uses signed offsets, full Unicode IDs and real space advances', () => {
  const descriptor = Buffer.from([
    66, 77, 70, 3,
    1, 2, 0, 0, 0, 18, 0,
    2, 4, 0, 0, 0, 24, 0, 19, 0,
    4, 40, 0, 0, 0,
    0x9b, 0x30, 0, 0, 2, 0, 6, 0, 12, 0, 20, 0, 255, 255, 2, 0, 18, 0, 0, 15,
    32, 0, 0, 0, 255, 255, 255, 255, 2, 0, 2, 0, 0, 0, 19, 0, 6, 0, 0, 15,
  ])
  const bytes = new ArrayBuffer(9 + descriptor.length + 1)
  const view = new DataView(bytes)
  view.setUint8(0, 1)
  view.setUint32(1, descriptor.length, true)
  view.setUint32(5, 1, true)
  new Uint8Array(bytes, 9).set(descriptor)
  const face = { ...parseFont(bytes), atlas: () => ({}) as HTMLCanvasElement }
  const fonts = new Fonts({ s: face, m: face, l: face, title: face, copyright: face })
  assert.equal(fonts.measure('s', '゛ ゛', 2), 46)
  assert.equal(fonts.labelWidth('s', '゛ ゛'), 35)
  assert.equal(fonts.labelWidth('s', '゛ '), 24)
  assert.equal(fonts.labelWidth('s', ''), 0)
  assert.equal(fonts.lineHeight('s'), 24)
  assert.deepEqual(fonts.wrap('s', '゛゛゛\n\n゛', 36), ['゛゛', '゛', '', '゛'])
  assert.deepEqual(fonts.wrap('copyright', '゛ ゛', 30), ['゛', '゛'])
  const calls: number[][] = []
  const ctx = {
    save() {}, restore() {}, scale() {},
    translate(...args: number[]) { calls.push(args) },
    drawImage(_: unknown, ...args: number[]) { calls.push(args) },
  }
  fonts.draw(ctx as CanvasRenderingContext2D, 's', '゛ ゛', 100, 50, { align: 'center', valign: 'middle' })
  assert.deepEqual(calls, [[79, 38], [2, 6, 12, 20, -1, 2, 12, 20], [2, 6, 12, 20, 23, 2, 12, 20]])
  const vector = new Fonts({ s: face, m: face, l: face, title: face, copyright: face }, undefined, true)
  const shaped: unknown[][] = []
  let measurements = 0
  const screen = {
    ...ctx, measureText() { measurements++; return { width: 40 } },
    scale(...args: number[]) { shaped.push(args) },
    fillText(...args: unknown[]) { shaped.push(args) },
  }
  vector.draw(screen as CanvasRenderingContext2D, 's', '゛ ゛', 100, 50, { align: 'center', valign: 'middle' })
  assert.deepEqual(calls.at(-1), [79, 38])
  assert.deepEqual(shaped, [[1, 1], [42 / 40, 1], ['゛ ゛', 0, 19]])
  vector.draw(screen as CanvasRenderingContext2D, 's', '゛ ゛', 125, 60, { scale: 2 })
  assert.equal(measurements, 1)
  vector.draw(screen as CanvasRenderingContext2D, 'm', '゛ ゛', 125, 60)
  assert.equal(measurements, 2)
  assert.throws(() => parseFont(bytes.slice(0, -1)))
})

const title = 'assets/famicom/var/squashfs/usr/share/games/nes/kachikachi/title.fnt'
const nesFactory = 'assets/nes/var/squashfs/usr/share'
test('all factory menu labels and language names render with bitmap glyphs on each model', {
  skip: !existsSync(title) || !existsSync(nesFactory + '/clover-ui/resources/strings/eur_ru/strings.json'),
}, () => {
  function face(path: string) {
    return { ...parseFont(Uint8Array.from(readFileSync(path)).buffer), atlas: () => ({} as HTMLCanvasElement) }
  }
  function ui(model: 'nes' | 'famicom') {
    const dir = `assets/${model}/usr/share/clover-ui/resources/fonts/${model === 'nes' ? 'nes' : 'hvc'}`
    return { s: face(dir + '/s.fnt'), m: face(dir + '/m.fnt'), l: face(dir + '/l.fnt') }
  }
  const western = ui('nes')
  for (const model of ['nes', 'famicom'] as const) {
    const native = model === 'nes' ? western : ui(model)
    const game = face(model === 'nes' ? nesFactory + '/games/nes/kachikachi/title.fnt' : 'assets/famicom/usr/share/fonts/title.fnt')
    const copyright = face(`assets/${model}/var/squashfs/usr/share/games/nes/kachikachi/copyright.fnt`)
    for (const lang of languageChoices(model)) {
      const path = lang === 'ja' ? 'assets/famicom/usr/share/clover-ui/resources/strings/jpn_ja/strings.json'
        : nesFactory + '/clover-ui/resources/strings/' + (lang === 'en' ? 'usa_en' : 'eur_' + lang) + '/strings.json'
      const { strings } = JSON.parse(readFileSync(path, 'utf8'))
      const text = Object.values(strings).join('') + languageChoices(model).map(languageName).join('')
        + Object.values(displayNames[lang]).join('')
        + (model === 'famicom' ? regionLabels(model, lang).join('') + 'AV' : '')
      const fonts = new Fonts({ ...(lang === 'ja' ? native : western), title: game, copyright },
        lang === 'ja' ? western : native)
      const missing = new Set<string>()
      const ctx = {
        save() {}, restore() {}, translate() {}, scale() {}, drawImage() {},
        fillText(char: string) { missing.add(char) },
      } as unknown as CanvasRenderingContext2D
      for (const size of ['s', 'm', 'l'] as const) {
        fonts.draw(ctx, size, [...new Set(text.replace(/[\r\n]/g, ''))].join(''), 0, 0)
      }
      assert.deepEqual([...missing], [], `${model} / ${lang} missing ${[...missing].join('')}`)
    }
  }
})

test('Famicom title and both models’ UI fonts contain valid embedded PNG pages',
  { skip: !existsSync(title) }, () => {
    const readFace = (path: string) => {
      const face = parseFont(Uint8Array.from(readFileSync(path)).buffer)
      assert.equal(Buffer.from(face.png).toString('ascii', 1, 4), 'PNG')
      return face
    }
    const face = readFace(title)
    for (const char of 'スーパー魂斗羅®') assert.ok(face.glyphs.has(char))
    const copyright = readFace(title.replace('title.fnt', 'copyright.fnt'))
    assert.deepEqual([copyright.size, copyright.lineHeight, copyright.baseline], [18, 24, 19])
    for (const model of ['nes', 'famicom']) {
      const dir = `assets/${model}/usr/share/clover-ui/resources/fonts/${model === 'nes' ? 'nes' : 'hvc'}`
      const faces = ['s', 'm', 'l'].map(size => readFace(`${dir}/${size}.fnt`))
      assert.deepEqual(faces.map(font => [font.lineHeight, font.baseline]), [[24, 19], [31, 25], [47, 38]])
      const labels = Object.values(displayNames[model === 'nes' ? 'en' : 'ja']).join('')
      for (const char of labels) assert.ok(faces[1].glyphs.has(char), `${model} display glyph ${char}`)
    }
  })
