import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Navigation } from '../web/src/menu/navigation.ts'
import { loadMenuState, saveMenuState } from '../web/src/menu/storage.ts'

const games = ['A', 'B'].map((code, id) => ({
  code, id, name: code, title: code, publisher: '', copyright: '', releaseDate: '',
  players: 1, simultaneous: false, saveCount: 0,
}))

test('invalid preferences and stale games do not erase valid local history or slot selections', () => {
  const saved = new Map([['classic-mini.nes', JSON.stringify({
    code: 'A', offset: 0.5, sort: 2, display: 'rf', language: 'ja', toggles: [false, true, 1],
    history: { A: { playCount: 2, recent: 3 }, B: { playCount: -1, recent: 1.5 }, C: { playCount: 5, recent: 1 } },
    cursors: { A: 3, B: 4, C: 0 },
  })]])
  Object.assign(globalThis, { localStorage: { getItem: saved.get.bind(saved), setItem: saved.set.bind(saved) } })
  const initial = loadMenuState('nes', games)
  assert.equal(initial.language, 'en')
  assert.deepEqual(initial.options, { display: 'av', toggles: [true, false, false] })
  assert.deepEqual(initial.catalogue[1], { ...games[1], playCount: 0, recent: 0 })
  const nav = new Navigation('nes', initial.catalogue, initial.selection)
  nav.panel.cursors = initial.cursors
  saveMenuState('nes', nav)
  assert.deepEqual(JSON.parse(saved.get('classic-mini.nes')!), {
    code: 'A', offset: 0.5, history: { A: { playCount: 2, recent: 3 } }, cursors: { A: 3 },
  })
})

test('unavailable browser storage leaves the original console defaults usable', () => {
  const denied = () => { throw Error('storage disabled') }
  Object.assign(globalThis, { localStorage: { getItem: denied, setItem: denied } })
  const initial = loadMenuState('famicom', games)
  assert.equal(initial.language, 'ja')
  assert.equal(initial.selection.sort, 1)
  assert.equal(loadMenuState('nes', games).selection.sort, 0)
  const nav = new Navigation('famicom', initial.catalogue, initial.selection)
  assert.doesNotThrow(() => saveMenuState('famicom', nav))
})
