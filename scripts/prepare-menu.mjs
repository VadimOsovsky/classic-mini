// Publish only textures, fonts, localized labels, UI sounds and game metadata.
// Never expose the source directory, desktop commands or console binaries.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, 'web/public/mini')
const ui = 'usr/share/clover-ui/resources'
const games = 'usr/share/games/nes/kachikachi'
const shared = join(root, 'assets/famicom', ui)
const json = path => JSON.parse(readFileSync(path, 'utf8'))
function copy(src, dest) {
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
}

const animations = Object.fromEntries(
  readdirSync(join(shared, 'animation')).filter(name => name.endsWith('.spriteanim'))
    .map(name => [name.split('.')[0], json(join(shared, 'animation', name)).frames])
)
const factoryNES = join(root, 'assets/nes/var/squashfs')
const translations = Object.fromEntries(
  ['usa_en', 'eur_fr', 'eur_de', 'eur_it', 'eur_es', 'eur_nl', 'eur_pt', 'eur_ru'].map(locale =>
    [locale.slice(4), json(join(factoryNES, ui, 'strings', locale, 'strings.json')).strings])
)
const japanese = json(join(shared, 'strings/jpn_ja/strings.json')).strings
const legal = join(root, 'assets/famicom/usr/share/legal/licenses.txt')
copy(legal, join(output, 'licenses.txt'))
// PDF.js needs its local JPEG 2000 decoder for the Nintendo scans.
const pdf = join(root, 'node_modules/pdfjs-dist')
copy(join(pdf, 'LICENSE'), join(output, 'pdf/LICENSE'))
for (const name of readdirSync(join(pdf, 'wasm'))) copy(join(pdf, 'wasm', name), join(output, 'pdf', name))

copy(join(shared, 'sprites/dot_num.png'), join(output, 'dot_num.png'))
copy(join(root, 'assets/famicom/usr/share/clover-mcp/splash/shutdown.png'), join(output, 'shutdown.png'))

// Pack the tiny images into one optional request, independent of menu startup.
// The wallpaper animates every opaque pixel separately, including the mask.
async function wallpaper(base, catalogue) {
  // Both factory images have identical scripts and sprites, even wallpaper-hvc.
  const resource = name => join(shared, 'sprites', name + '.png')
  const palette = ['']
  async function rows(path) {
    const image = await loadImage(path)
    const { width, height } = image
    const ctx = createCanvas(width, height).getContext('2d')
    ctx.drawImage(image, 0, 0)
    const { data } = ctx.getImageData(0, 0, width, height)
    return Array.from({ length: height }, (_, y) => {
      let row = ''
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        const color = data[i + 3] ? '#' + Buffer.from(data.subarray(i, i + 3)).toString('hex') : ''
        const index = palette.indexOf(color)
        row += String.fromCharCode(32 + (index < 0 ? palette.push(color) - 1 : index))
      }
      return row
    })
  }
  const strip = await rows(resource('wallpaper-hvc'))
  const groups = { default: [...'ABAB'].map((direction, i) => ({
    direction, rows: strip.map(row => row.slice(i * 16, i * 16 + 16)),
  })) }
  for (const { code } of catalogue) {
    const dir = join(base, 'var/squashfs', games, code, 'pixelart')
    if (!existsSync(dir)) continue
    const files = readdirSync(dir).filter(name => /^\d+(?:\.[ABLR1-46-9]+)?\.png$/i.test(name)).sort()
    for (const file of files) {
      const direction = file.slice(0, -4).split('.')[1]?.toUpperCase() ?? ''
      groups[code] ??= []
      groups[code].push({ direction, rows: await rows(join(dir, file)) })
    }
  }
  const mask = await rows(resource('wallpaper-transit'))
  const characters = 'data:image/png;base64,' + readFileSync(resource('characters_sbm')).toString('base64')
  return { characters, palette, groups, mask }
}

for (const model of ['famicom', 'nes']) {
  const base = join(root, 'assets', model)
  const dest = join(output, model)
  const atlas = model === 'nes' ? 'nes' : 'hvc'
  copy(join(base, ui, 'sprites', atlas + '.png'), join(dest, 'atlas.png'))
  const { sprites } = json(join(base, ui, 'sprites', atlas + '.json'))
  for (const font of ['s.fnt', 'm.fnt', 'l.fnt'])
    copy(join(base, ui, 'fonts', atlas, font), join(dest, 'fonts', font))
  // The attached Famicom resolves its title font to the Hakchi overlay.
  const title = model === 'famicom' ? join(base, 'usr/share/fonts/title.fnt')
    : join(factoryNES, games, 'title.fnt')
  copy(title, join(dest, 'fonts/title.fnt'))
  copy(join(base, 'var/squashfs', games, 'copyright.fnt'), join(dest, 'fonts/copyright.fnt'))

  const catalogue = readdirSync(join(base, games), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^CLV-P-[A-Z0-9]+$/.test(entry.name))
    .map(({ name: code }) => {
      const file = readFileSync(join(base, games, code, code + '.desktop'), 'utf8')
      const data = Object.fromEntries([...file.matchAll(/^(\w+)=(.*)$/gm)].map(([, k, v]) => [k, v]))
      if (data.Code !== code || !data.Name || !data.SortRawTitle) throw Error(code)
      const european = join(base, 'covers-eu', code + '.png')
      const europeanCover = model === 'nes' && existsSync(european)
      if (europeanCover) copy(european, join(dest, 'covers-eu', code + '.png'))
      for (const suffix of ['.png', '_small.png']) {
        copy(join(base, 'var/squashfs', games, code, code + suffix), join(dest, 'covers', code + suffix))
      }
      return {
        code, id: Number(data.TestID), name: data.Name, players: Number(data.Players),
        europeanCover: europeanCover || undefined,
        disk: model === 'famicom' && /\.qd(?:\s|$)/i.test(data.Exec),
        simultaneous: data.Simultaneous === '1', releaseDate: data.ReleaseDate, saveCount: Number(data.SaveCount),
        title: data.SortRawTitle, publisher: data.SortRawPublisher, copyright: data.Copyright,
      }
    })
  if (!catalogue.length) throw Error('No games for ' + model)
  writeFileSync(join(dest, 'wallpaper.json'), JSON.stringify(await wallpaper(base, catalogue)))
  // Only explicitly listed display assets may leave the private collection.
  const pack = join(root, 'assets/collections/nes-pack')
  if (model === 'nes' && existsSync(join(pack, 'cards.json'))) {
    const { cards, booklets } = json(join(pack, 'cards.json'))
    for (const card of cards) {
      if (!/^CLV-P-NX[A-Z]{2}E$/.test(card.code) || catalogue.some(g => g.code === card.code))
        throw Error('Invalid collection card ' + card.code)
      for (const suffix of ['', '_small']) {
        const name = card.code + suffix + '.png'
        copy(join(pack, name), join(dest, 'covers', name))
      }
      if (card.europeanCover)
        copy(join(pack, card.code + '-eu.png'), join(dest, 'covers-eu', card.code + '.png'))
      copy(join(pack, card.code + '.pdf'), join(output, 'manuals', card.code + '.pdf'))
      catalogue.push(card)
    }
    for (const game of catalogue) {
      if (!booklets[game.code]) continue
      for (const file of Object.values(booklets[game.code])) {
        if (!file.startsWith(game.code + '-') || !/^CLV-P-N[A-Z]{4}-[a-z]{2}-[a-f0-9]{12}\.pdf$/.test(file))
          throw Error('Invalid manual ' + file)
        copy(join(pack, file), join(output, 'manuals', file))
      }
      game.palBooklets = booklets[game.code]
    }
  }
  writeFileSync(join(dest, 'menu.json'), JSON.stringify({
    catalogue, sprites, animations,
    labels: model === 'famicom' ? { ja: japanese, en: translations.en, ru: translations.ru } : translations,
  }))
  console.log(model, catalogue.length, 'games,', Object.keys(sprites).length, 'sprites')
}

for (const effect of ['cursor', 'click', 'cancel', 'ng', 'click_game', 'push', 'bounce', 'lock', 'unlock', 'smoke'])
  copy(join(shared, 'sounds/hvc/se_sys_' + effect + '.wav'), join(output, 'sounds', effect + '.wav'))
for (const track of ['boot', 'home'])
  copy(join(shared, 'sounds/hvc/bgm_' + track + '.wav'), join(output, 'sounds', track + '.wav'))

