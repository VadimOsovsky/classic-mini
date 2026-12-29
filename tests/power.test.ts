import { test } from 'node:test'
import assert from 'node:assert/strict'
import { screens, parseState, parseKey } from '../web/src/power.ts'

test('both Mini pads use physical A (304) and B (305) on press and release', () => {
  for (const player of [1, 2]) {
    for (const value of [1, 0]) {
      const down = value === 1
      assert.deepEqual(parseKey(`key ${player} 304 ${value}`), { player, button: 'A', down })
      assert.deepEqual(parseKey(`key ${player} 305 ${value}`), { player, button: 'B', down })
    }
  }
})

test('controller events preserve player, button and release', () => {
  assert.deepEqual(parseKey('key 2 704 1'), { player: 2, button: '←', down: true })
  assert.deepEqual(parseKey('key 1 315 0'), { player: 1, button: 'START', down: false })
  assert.equal(parseKey('key 1 116 1'), undefined)
})

test('power and automatic model selection', () => {
  const sequence = ['off', 'famicom', 'off', 'nes', 'off']
  assert.deepEqual(sequence.map(value => screens[parseState(value)]), [
    'консоль выключена', 'Famicom Mini', 'консоль выключена', 'NES Classic Mini', 'консоль выключена',
  ])
})

test('USB setup keeps the powered-off label until the pads are ready', () => {
  const sequence = ['nes', 'stopping', 'off', 'connecting', 'famicom']
  assert.deepEqual(sequence.map(value => screens[parseState(value)]), [
    'NES Classic Mini', 'SHUTTING DOWN...', 'консоль выключена',
    'консоль выключена', 'Famicom Mini',
  ])
})

test('unknown hardware and a lost connection are separate from power off', () => {
  assert.equal(parseState('other'), 'unknown')
  assert.notEqual(screens.disconnected, screens.off)
})
