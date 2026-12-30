import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectManualLanguage } from '../web/src/menu/manualLanguage.ts'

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
