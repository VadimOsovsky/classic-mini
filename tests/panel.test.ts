import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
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
  const draw = (ms: number) => {
    shifts.length = sprites.length = text.length = 0
    panel.draw(ctx, ms)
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

test('Famicom language focus wraps independently of the radio selection and B keeps the last confirmation', () => {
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
    ['m', '日本語', 520, 264], ['m', 'English', 520, 360], ['m', 'Русский', 520, 456],
  ])
  assert.ok(sprites.some(([name]) => name === 'Icon_direction_dark'))
  assert.equal(panel.input('↑', true, 310), 'cursor')
  draw(320)
  assert.equal(art.language, 'ja')
  assert.deepEqual(sprites.find(([name]) => name === 'radiobtn_on'), ['radiobtn_on', 442, 246, 36, 36])
  assert.deepEqual(sprites.find(([name]) => name === 'cursor_option'), ['cursor_option', 424, 420, 432, 72])
  assert.equal(panel.input('A', true, 360), 'click')
  draw(370)
  assert.equal(art.language, 'ru')
  assert.deepEqual(text[0], ['l', 'Язык', 168.5, 72])
  assert.ok(text.some(([size, value]) => size === 's' && value === 'ОК'))
  assert.deepEqual(sprites.find(([name]) => name === 'radiobtn_on'), ['radiobtn_on', 442, 438, 36, 36])
  assert.equal(panel.input('↓', true, 400), 'cursor')
  assert.equal(panel.index, 0)
  assert.equal(panel.input('B', true, 430), 'close')
  assert.equal(art.language, 'ru')
  assert.equal(art.model, 'famicom')
  assert.equal(new Panel(art, [], 2, 700, panel.options).index, 2)
})

test('NES switches between all eight factory languages by touch, D-pad and HUD buttons', () => {
  const { panel, draw, text } = scene(2, [], undefined, {}, 'nes', 'ru')
  draw(300)
  assert.equal(panel.index, 7)
  assert.deepEqual(text.filter(([size]) => size === 'm'), [
    ['m', 'English', 256, 216], ['m', 'Français', 256, 312],
    ['m', 'Deutsch', 256, 408], ['m', 'Italiano', 256, 504],
    ['m', 'Español', 784, 216], ['m', 'Nederlands', 784, 312],
    ['m', 'Português (Europeu)', 784, 408], ['m', 'Русский', 784, 504],
  ])
  assert.equal(panel.tap(640, 360), undefined)
  assert.equal(panel.tap(610, 312), undefined)
  assert.equal(panel.tap(860, 600), undefined)
  for (const [i, lang] of ['en', 'fr', 'de', 'it', 'es', 'nl', 'pt', 'ru'].entries()) {
    const action = panel.tap(i < 4 ? 460 : 860, 216 + i % 4 * 96)
    assert.equal(action, 'A')
    panel.input(action!)
    assert.equal(panel.art.language, lang)
  }
  panel.input('←')
  assert.equal(panel.index, 3)
  panel.input('→')
  assert.equal(panel.index, 7)
  const button = panel.tap(460, 216)
  assert.equal(button, 'A')
  assert.equal(panel.input(button!), 'click')
  assert.equal(panel.art.language, 'en')
  draw(400)
  assert.equal(panel.tap(920, 74), '↓')
  panel.input('↓', true, 410)
  assert.equal(panel.tick(910), 'cursor')
  panel.input('↓', false, 920)
  assert.equal(panel.index, 2)
  assert.equal(panel.tap(1160, 74), 'A')
  assert.equal(panel.tap(1040, 74), 'B')
  assert.equal(panel.art.model, 'nes')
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
          // The Japanese language name needs the title font's 日 glyph.
          assert.ok(font.glyphs.has(char) || (char === '日' && faces.title.glyphs.has(char)), size + ' glyph ' + char)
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
