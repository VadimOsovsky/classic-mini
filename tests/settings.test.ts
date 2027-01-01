import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MiniSettings, type Settings } from '../web/src/menu/settings.ts'

const original: Settings = { display: 'rgb', language: 'en', toggles: [true, false, false], sort: 1 }

test('a malformed or model-incompatible snapshot leaves the previous preferences intact', () => {
  for (const model of ['nes', 'famicom'] as const) {
    const settings = new MiniSettings()
    settings.receive(model, JSON.stringify(original))
    const invalid = [
      { language: model === 'nes' ? 'ja' : 'fr' },
      { display: model === 'nes' ? 'rf' : 'av' },
      { dendyDisplay: model === 'nes' ? 'av' : 'rf' }, { dendyDisplay: null },
      { toggles: [true, false] }, { toggles: [true, false, 0] },
      { sort: -1 }, { sort: 1.5 }, { sort: 6 },
    ]
    for (const payload of ['{', 'null', ...invalid.map(change => JSON.stringify({ ...original, ...change }))]) {
      assert.equal(settings.receive(model, payload).apply, false)
      assert.deepEqual(settings.value, original)
    }
  }
})

test('Dendy settings are sent independently and only to a Mini that supports them', () => {
  for (const legacy of [true, false]) {
    const settings = new MiniSettings()
    const saved: Settings = legacy ? original : { ...original, dendyDisplay: 'av' }
    settings.receive('famicom', JSON.stringify(saved))
    const sent: string[] = []
    const send = (message: string) => { sent.push(message); return true }
    const changed: Settings = { ...original, dendyDisplay: 'rgb' }
    settings.save('famicom', changed, send)
    settings.save('famicom', { ...changed, display: 'rf' }, send)
    settings.save('famicom', { ...changed, display: 'rf', dendyDisplay: 'av' }, send)
    const japan = 'settings famicom {"display":"rf"}'
    assert.deepEqual(sent, legacy ? [japan] : [
      'settings famicom {"dendyDisplay":"rgb"}', japan, 'settings famicom {"dendyDisplay":"av"}',
    ])
  }
})

test('compares toggle values and sends only the changed fields', () => {
  const settings = new MiniSettings()
  settings.receive('nes', JSON.stringify(original))
  const sent: string[] = []
  const send = (message: string) => { sent.push(message); return true }
  settings.save('nes', { ...original, toggles: [...original.toggles] }, send)
  settings.save('nes', { ...original, display: 'av', toggles: [true, false, true] }, send)
  assert.deepEqual(sent, ['settings nes {"display":"av","toggles":[true,false,true]}'])
})

test('an unsent update does not advance the snapshot or consume the next server reply', () => {
  const settings = new MiniSettings()
  settings.receive('famicom', JSON.stringify(original))
  assert.equal(settings.save('famicom', { ...original, sort: 2 }, () => false), false)
  assert.deepEqual(settings.value, original)
  const updated = { ...original, sort: 5 }
  assert.equal(settings.receive('famicom', JSON.stringify(updated)).apply, true)
  assert.deepEqual(settings.value, updated)
})
