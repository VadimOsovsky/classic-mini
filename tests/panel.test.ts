import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Panel } from '../web/src/menu/panel.ts'
import { Fonts, parseFont } from '../web/src/menu/fonts.ts'
import type { Art, Game, Language, Model } from '../web/src/menu/types.ts'

function scene(top: number, games: Game[] = [], fonts?: Fonts, labels: Record<string, string> = {},
               model: Model = 'famicom', language: Language = model === 'famicom' ? 'ja' : 'en') {
  const shifts: number[] = []
  const sprites: [string, number, number, number?, number?][] = []
  const text: [string, string, number, number][] = []
  const ctx = {
    save() {}, restore() {}, rotate() {}, scale() {}, fillRect() {}, drawImage() {},
    translate(x: number, y: number) { if (!x) shifts.push(y) },
  } as unknown as CanvasRenderingContext2D
  const art: Art = {
    model, get language() { return language }, setLanguage(value) { language = value },
    optionArrows: {} as HTMLImageElement,
    previews: {
      pixel: { naturalWidth: 256, naturalHeight: 240 } as HTMLImageElement,
      analog: { naturalWidth: 512, naturalHeight: 224 } as HTMLImageElement,
    },
    text: key => labels[key] ?? key, cover: () => { throw Error('unexpected cover') },
    animation: (name, ms) => 'dot_' + name + '_' + (ms < 33 ? 1 : 2) + '.png',
    sprite: (_, name, x, y, w, h) => sprites.push([name, x, y, w, h]),
    fonts: fonts ?? {
      measure: () => 40, lineHeight: () => 24, wrap: (_, value) => value.split('\n'),
    } as Fonts,
  }
  art.fonts.draw = (_, size, value, x, y) => text.push([size, value, x, y])
  const panel = new Panel(art, games, top, 0, { display: 'rgb', toggles: [true, false, false] })
  const draw = (ms: number, hasPoint = false) => {
    shifts.length = sprites.length = text.length = 0
    panel.draw(ctx, ms, 0, hasPoint)
  }
  return { panel, draw, shifts, sprites, text }
}

test('panels enter and leave at Clover exponential timings and use the animated focus pointer', () => {
  const { panel, draw, shifts, sprites } = scene(0)
  draw(100)
  assert.equal(shifts[0], -22)
  assert.deepEqual(sprites.find(([name]) => name.startsWith('dot_cursor_v')), ['dot_cursor_v_2.png', 808, 180, 48, 24])
  assert.equal(panel.transitioning(200), false)
  assert.equal(panel.input('←', true, 250), 'cursor')
  assert.equal(panel.input('B', true, 300), 'close')
  assert.equal(panel.input('A', true, 301), undefined)
  assert.equal(panel.options.display, 'rgb')
  draw(400)
  assert.equal(shifts[0], -22)
  assert.equal(panel.closed(499), false)
  assert.equal(panel.closed(500), true)
  draw(500)
  assert.equal(sprites.length, 0)
})

test('tablet settings keep the header at the top and center the touch controls', () => {
  const { panel, draw } = scene(1)
  draw(300)
  const extra = 170
  assert.equal(panel.tap(10, 74, extra), 'B')
  assert.equal(panel.tap(640, 228 + extra / 2, extra), 'A')
  assert.equal(panel.index, 0)
  assert.equal(panel.beginTouch(640, 588, extra), false)
  assert.equal(panel.beginTouch(640, 588 + extra / 2, extra), true)
})

test('settings use explicit on/off, toggle, held direction, and a harmless long-press preview', () => {
  const { panel, draw, sprites, text } = scene(1)
  draw(250)
  assert.ok(text.some(([size, value]) => value === 'System Settings' && size === 'l'))
  assert.ok(sprites.some(([name]) => name === 'Icon_direction_Lengthwise_dark'))
  assert.deepEqual(sprites.find(([name]) => name === 'btn_init_off'), ['btn_init_off', 424, 552, 432, 72])
  assert.equal(panel.input('→'), undefined)
  assert.equal(panel.input('←'), 'click')
  assert.equal(panel.input('←'), undefined)
  assert.equal(panel.input('A'), 'click')
  assert.equal(panel.input('↓', true, 310), 'cursor')
  assert.equal(panel.tick(809), undefined)
  assert.equal(panel.tick(810), 'cursor')
  assert.equal(panel.index, 2)
  panel.input('↓', false, 830)
  assert.equal(panel.tick(1100), undefined)
  assert.equal(panel.tap(10, 300), undefined)
  assert.equal(panel.beginTouch(640, 588), true)
  panel.input('A', true, 1200)
  draw(3700)
  assert.ok(sprites.some(([name, , , width]) => name === 'meter_gauge' && width === 214))
  panel.input('A', false, 6199)
  assert.equal(panel.tick(6200), undefined)
  panel.input('A', true, 6201)
  assert.equal(panel.tick(11201), 'click')
  panel.input('A', false, 11202)
  draw(11500)
  assert.ok(sprites.some(([name]) => name === 'icon_exclamation'))
  assert.equal(panel.input('→', true, 11600), 'cursor')
  assert.equal(panel.input('A', true, 11700), 'ng')
  assert.deepEqual(panel.options, { display: 'rgb', toggles: [true, false, false] })
})

test('focus loss stops a held direction and the settings reset countdown', () => {
  const { panel } = scene(1)
  panel.input('↓', true, 300)
  panel.release()
  assert.equal(panel.tick(900), undefined)
  assert.equal(panel.index, 1)
  assert.equal(panel.beginTouch(640, 588), true)
  panel.input('A', true, 1000)
  panel.release()
  assert.equal(panel.tick(6100), undefined)
  assert.equal(panel.input('B', true, 6200), 'close')
})

test('Famicom keeps language and console region independent in Japanese, English and Russian', () => {
  const { panel, draw, text, sprites } = scene(2)
  const { art } = panel
  const titles = { ja: '言語', en: 'Languages', ru: 'Язык' }
  const actions = { ja: '決定', en: 'OK', ru: 'ОК' }
  art.text = key => key === 'sys_language_hud_Title' ? titles[art.language]
    : key === 'sys_language_hud_Decide' ? actions[art.language] : key
  draw(300)
  assert.equal(panel.icon, 'btn_language')
  assert.deepEqual(text[0], ['l', '言語', 168.5, 72])
  assert.deepEqual(text.filter(([size]) => size === 'm'), [
    ['m', 'メニューの言語', 250, 312], ['m', '日本語', 840, 312],
    ['m', 'ゲームのリージョン', 250, 408], ['m', '日本', 840, 408],
  ])
  assert.ok(sprites.some(([name]) => name === 'Icon_direction_dark'))
  assert.equal(panel.input('↑', true, 310), 'cursor')
  draw(320)
  assert.equal(art.language, 'ja')
  assert.deepEqual(sprites.find(([name]) => name === 'cursor_option'), ['cursor_option', 220, 372, 840, 72])
  assert.equal(panel.input('A', true, 330), 'region')
  assert.equal(panel.options.region, undefined)
  panel.options.region = 'dendy'
  draw(340)
  assert.ok(text.some(([, value]) => value === 'デンディー'))
  assert.equal(panel.tap(1030, 528, 240), '→')
  assert.equal(panel.input('→'), 'region')
  assert.equal(panel.input('↓', true, 350), 'cursor')
  assert.equal(panel.input('←', true, 360), 'click')
  draw(370)
  assert.equal(art.language, 'ru')
  assert.deepEqual(text[0], ['l', 'Язык', 168.5, 72])
  assert.ok(text.some(([size, value]) => size === 's' && value === 'ОК'))
  assert.ok(text.some(([, value]) => value === 'Денди'))
  assert.equal(panel.tap(650, 312), '←')
  assert.equal(panel.input('←'), 'click')
  draw(380)
  assert.ok(text.some(([, value]) => value === 'Dendy'))
  assert.equal(panel.input('A'), 'click')
  assert.equal(panel.input('B', true, 430), 'close')
  assert.equal(art.language, 'ru')
  assert.equal(art.model, 'famicom')
  assert.equal(panel.options.region, 'dendy')
  assert.equal(new Panel(art, [], 2, 700, panel.options).index, 0)
})

test('Dendy has both localized display choices and cannot overwrite either Japanese mode', () => {
  for (const display of ['rf', 'rgb'] as const) {
    const { panel, draw, sprites, text } = scene(0, [], undefined, {}, 'famicom', 'ru')
    panel.options.display = display
    panel.options.region = 'dendy'
    assert.equal(new Panel(panel.art, [], 0, 0, panel.options).index, 0)
    draw(300)
    assert.equal(sprites.filter(([name]) => name === 'tv_frame').length, 2)
    assert.ok(text.some(([, value, x]) => value === 'Аналоговый' && x === 448))
    assert.ok(text.some(([, value, x]) => value === 'Пиксельный' && x === 832))
    assert.equal(sprites.find(([name]) => name === 'radiobtn_on')?.[1], 430)
    assert.equal(panel.tap(640, 360), undefined)
    assert.equal(panel.tap(832, 360), 'A')
    assert.equal(panel.input('A', true, 310), 'click')
    assert.equal(panel.options.dendyDisplay, 'rgb')
    assert.equal(new Panel(panel.art, [], 0, 0, panel.options).index, 1)
    assert.equal(panel.input('←', true, 520), 'cursor')
    draw(530)
    assert.equal(sprites.find(([name]) => name === 'radiobtn_on')?.[1], 814)
    assert.equal(panel.input('A', true, 540), 'click')
    assert.equal(panel.options.dendyDisplay, 'av')
    assert.equal(panel.options.display, display)
    panel.options.region = 'jp'
    draw(800)
    assert.equal(sprites.find(([name]) => name === 'radiobtn_on')?.[1], display === 'rf' ? 430 : 814)
  }
})

test('NES switches languages and requests a region change on separate rows', () => {
  const { panel, draw, text } = scene(2, [], undefined, {}, 'nes', 'ru')
  draw(300)
  assert.equal(panel.index, 0)
  assert.deepEqual(text.filter(([size]) => size === 'm'), [
    ['m', 'Язык меню', 250, 312], ['m', 'Русский', 840, 312],
    ['m', 'Регион игр', 250, 408], ['m', 'США', 840, 408],
  ])
  assert.equal(panel.tap(610, 360), undefined)
  assert.equal(panel.tap(860, 600), undefined)
  for (const lang of ['en', 'fr', 'de', 'it', 'es', 'nl', 'pt', 'ru']) {
    assert.equal(panel.input('→'), 'click')
    assert.equal(panel.art.language, lang)
    draw(350)
    const region = text.find(([, , x, y]) => x === 840 && y === 408)
    assert.equal(region?.[1], lang === 'ru' ? 'США' : 'USA', lang)
  }
  assert.equal(panel.tap(650, 312), '←')
  assert.equal(panel.tap(1030, 312), '→')
  panel.input('↓')
  assert.equal(panel.input('→'), 'region')
  assert.equal(panel.tap(650, 458, 100), '←')
  panel.options.region = 'eu'
  draw(400)
  assert.ok(text.some(([, value]) => value === 'Европа'))
  panel.input('↓', true, 410)
  assert.equal(panel.tick(910), 'cursor')
  panel.input('↓', false, 920)
  assert.equal(panel.index, 1)
  assert.equal(panel.art.model, 'nes')
})

test('a temporary point warns before a region change without disabling the controls', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const { panel, draw, text, sprites } = scene(2, [], undefined, {}, model, 'ru')
    draw(300, true)
    assert.ok(!text.some(([, value]) => value.includes('пропадёт')))
    panel.input('↓')
    draw(320, true)
    assert.ok(text.some(([size, value, , y]) => size === 's' && value.includes('сохранение пропадёт') && y > 444))
    assert.ok(!sprites.some(([name]) => name === 'icon_lock'))
    assert.equal(panel.input(panel.tap(1030, 408)!), 'region')
    assert.equal(panel.input('←'), 'region')
    assert.equal(panel.input('A'), 'region')
    draw(400)
    assert.ok(!text.some(([, value]) => value.includes('пропадёт')))
    panel.input('↑')
    draw(420, true)
    assert.ok(!text.some(([, value]) => value.includes('пропадёт')))
  }
})

test('NES option arrows have solid pixels on both rows at fractional tablet scales', async () => {
  const { panel } = scene(2, [], undefined, {}, 'nes', 'ru')
  const arrows = await loadImage('web/src/menu/option-arrows.png')
  panel.art.optionArrows = arrows as unknown as HTMLImageElement
  for (const scale of [0.8, 1.25, 1.6, 2732 / 1280]) {
    const ctx = createCanvas(Math.ceil(1280 * scale), Math.ceil(960 * scale)).getContext('2d')
    ctx.scale(scale, scale)
    ctx.imageSmoothingEnabled = false
    panel.draw(ctx as unknown as CanvasRenderingContext2D, 300, 240)
    for (const [cy, color] of [[432, 255], [528, 188]]) {
      for (const left of [642, 1023]) {
        const x = Math.ceil(left * scale)
        const width = Math.floor((left + 15) * scale) - x
        const row = ctx.getImageData(x, Math.floor(cy * scale), width, 1).data
        for (let i = 0; i < row.length; i += 4) {
          assert.equal(row[i], color, `scale ${scale} at ${x + i / 4}, ${cy}`)
        }
      }
    }
  }
})

test('legal tabs deduplicate publisher-sorted credits and page through only visible rows', () => {
  const games = ['Z', 'B', 'A', 'B'].map(publisher => ({ publisher, title: '', releaseDate: '', copyright: publisher })) as Game[]
  const { panel, draw, text, sprites } = scene(3, games, undefined, {
    sys_copyright_games_HeadText: 'Header', sys_copyright_games_FootText: 'Footer',
    sys_copyright_oss_Text: Array.from({ length: 10_000 }, (_, i) => String(i)).join('\n'),
  })
  draw(300)
  const credits = () => text.filter(([font]) => font === 'copyright').map(([, value]) => value)
  assert.deepEqual(credits(), ['A', 'B', 'Z'])
  assert.deepEqual(games.map(game => game.publisher), ['Z', 'B', 'A', 'B'])
  assert.equal(panel.tap(870, 144), '→')
  assert.equal(panel.input('→'), 'cursor')
  draw(350)
  assert.equal(credits().length, 17)
  assert.equal(credits()[0], '0')
  assert.deepEqual(sprites.find(([name]) => name === 'scrollbar_full'), ['scrollbar_full', 1129, 264, 30, 32])
  assert.equal(panel.tap(1144, 624), '↓')
  panel.input('↓')
  draw(400)
  assert.equal(credits()[0], '17')
  panel.input('←')
  panel.input('→')
  draw(450)
  assert.equal(credits()[0], '0')
})

const ui = 'assets/famicom/usr/share/clover-ui/resources'
const nes = 'assets/nes/var/squashfs/usr/share/clover-ui/resources'

test('the original Russian reset label and confirmation retain two and four separate lines on both Minis',
  { skip: !existsSync(nes + '/strings/eur_ru/strings.json') }, () => {
    const { strings } = JSON.parse(readFileSync(nes + '/strings/eur_ru/strings.json', 'utf8'))
    const m = {
      ...parseFont(Uint8Array.from(readFileSync('assets/nes/usr/share/clover-ui/resources/fonts/nes/m.fnt')).buffer),
      atlas: () => ({} as HTMLCanvasElement),
    }
    for (const model of ['famicom', 'nes'] as const) {
      const fonts = new Fonts({ s: m, m, l: m, title: m, copyright: m })
      const { panel, draw, text } = scene(1, [], fonts, strings, model, 'ru')
      draw(300)
      const button = text.filter(([, , x, y]) => x === 640 && y > 500)
      assert.deepEqual(button.map(([, value]) => value), strings.sys_option_init_cm_Decide.split('\n'))
      assert.deepEqual(button.map(([, , , y]) => y), [572.5, 603.5])
      panel.input('↑', true, 320)
      panel.input('A', true, 330)
      panel.tick(5340)
      draw(5600)
      const warning = text.filter(([, , x]) => x === 0)
      assert.deepEqual(warning.map(([, value]) => value), strings.sys_option_init_dialog_Confirm.split('\n'))
      assert.deepEqual(warning.map(([, , , y]) => y), [-96, -65, -34, -3])
    }
  })

test('Famicom panels use real bitmap fonts, localized strings and atlas entries',
  { skip: !existsSync(ui) }, () => {
    const json = (file: string) => JSON.parse(readFileSync(ui + '/' + file, 'utf8'))
    const { sprites: atlas } = json('sprites/hvc.json')
    const { strings } = json('strings/jpn_ja/strings.json')
    const face = (file: string) => ({
      ...parseFont(Uint8Array.from(readFileSync(file)).buffer), atlas: () => ({} as HTMLCanvasElement),
    })
    const s = face(ui + '/fonts/hvc/s.fnt')
    const faces = {
      s, m: face(ui + '/fonts/hvc/m.fnt'), l: face(ui + '/fonts/hvc/l.fnt'),
      title: face('assets/famicom/usr/share/fonts/title.fnt'),
      copyright: face('assets/famicom/var/squashfs/usr/share/games/nes/kachikachi/copyright.fnt'),
    }
    const fonts = new Fonts(faces)
    const panels = json('defaultscene.scn').rootWorldNode.children
    const names = ['option_display', 'option_settings', 'option_languages', 'copyright']
    for (let top = 0; top < names.length; top++) {
      const { draw, sprites, text } = scene(top, [], fonts, strings)
      draw(350)
      for (const [name] of sprites) assert.ok(atlas[name.endsWith('.png') ? name : name + '.png'], name)
      for (const [size, value] of text) {
        assert.doesNotMatch(value, /^sys_/)
        const font = faces[size as keyof typeof faces]
        for (const char of value) {
          // Japanese menu and region captions borrow glyphs across the bundled faces.
          assert.ok(font.glyphs.has(char) || (top === 2 && Object.values(faces).some(face => face.glyphs.has(char))),
            size + ' glyph ' + char)
        }
      }
      const { children } = panels.find(n => n.name === names[top])
      const title = children.find(n => n.name === 'title')
      const caption = strings[title.components[0].text.slice(1)]
      assert.deepEqual(text[0], ['l', caption, 640 + title.transform[2], 360 - title.transform[5]])
      const icon = children.find(n => n.name === 'icon_header')
      const name = icon.components[0].spriteId.split('.')[1]
      assert.deepEqual(sprites.find(([sprite]) => sprite === name),
        [name, 640 + icon.transform[2] - 36, 360 - icon.transform[5] - 36, 72, 72])
    }
  })
