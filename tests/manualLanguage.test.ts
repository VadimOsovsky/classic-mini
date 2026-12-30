import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manualFile, palBooklet, regionalManual, selectManualLanguage } from '../web/src/menu/manualLanguage.ts'
import { regionalTitle } from '../web/src/menu/language.ts'

test('USB catalogue selects regional names and PDF links without a client game list', () => {
  const code = 'CLV-P-N0001'
  assert.equal(regionalTitle(code, 'eu', 'New title'), 'New title')
  assert.equal(regionalTitle(code, 'us', 'New title'), undefined)
  assert.equal(regionalTitle('CLV-P-NXCOE', 'eu', null), undefined)
  const game = { europeanManuals: { default: '/classic-mini/mini/manuals/edition.pdf',
    de: 'https://example.org/scan.pdf?v=2' } }
  assert.equal(regionalManual(game, 'us', 'de'), undefined)
  assert.equal(regionalManual(game, 'eu', 'de'), game.europeanManuals.de)
  assert.equal(regionalManual(game, 'eu', 'ru'), 'edition.pdf')
  assert.equal(manualFile('/classic-mini/mini/manuals/../x.pdf'), undefined)
  assert.equal(manualFile('javascript:alert(1)'), undefined)
})

test('PAL scans match the card and language, otherwise keep the stock manual', () => {
  const code = 'CLV-P-NXCOE'
  const en = code + '-en-123456abcdef.pdf'
  const de = code + '-de-abcdef123456.pdf'
  const game = { code, palBooklets: { en, de } }
  assert.equal(regionalTitle(code, 'eu'), 'Probotector')
  assert.equal(regionalTitle(code, 'us'), undefined)
  assert.equal(palBooklet(game, 'us', 'de'), undefined)
  assert.equal(palBooklet(game, 'eu', 'de'), de)
  assert.equal(palBooklet(game, 'eu', 'ru'), en)
  assert.equal(palBooklet({ code, palBooklets: { de } }, 'eu', 'ru'), undefined)
  assert.equal(palBooklet({ ...game, code: 'CLV-P-NXDAE' }, 'eu', 'en'), undefined)
  assert.equal(palBooklet({ code, palBooklets: { en: code + '-../x.pdf' } }, 'eu', 'en'), undefined)
})

function documentLayers(...names: string[]) {
  const groups = new Map(names.map((name, i) => [String(i), { name, visible: i === 0 }]))
  return Object.assign(groups, {
    setVisibility(id: string, visible: boolean) { groups.get(id)!.visible = visible },
    visible() { return [...groups.values()].filter(g => g.visible).map(g => g.name) },
  })
}

test('one language at a time, keeping common art and hidden layers unchanged', () => {
  const config = documentLayers('art', 'lang:en', 'lang:fr', 'lang:de', 'lang:it', 'lang:ru', 'notes')
  for (const language of ['ru', 'en', 'it', 'fr', 'de'] as const) {
    selectManualLanguage(config, language)
    assert.deepEqual(config.visible(), ['art', 'lang:' + language])
  }
  selectManualLanguage(config, 'nl')
  assert.deepEqual(config.visible(), ['art', 'lang:en'])
})

test('leave the PDF defaults alone without a matching language or English', () => {
  for (const config of [documentLayers(), documentLayers('front', 'back'), documentLayers('lang:ja', 'lang:fr')]) {
    const before = config.visible()
    selectManualLanguage(config, 'ru')
    assert.deepEqual(config.visible(), before)
  }
})
