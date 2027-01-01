import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDisk, parseMasks, parsePoint, parseSlots } from '../web/src/protocol.ts'

const code = 'CLV-P-HABVJ'

test('disk status distinguishes eject from malformed or unrelated messages', () => {
  assert.deepEqual(parseDisk('disk ' + code + ' 42 A'), { code, pid: '42', side: 'A' })
  assert.equal(parseDisk('disk -'), null)
  for (const data of ['CLV-P-NAAAE 42 A', code + ' 0 B', code + ' 42 C', code + ' 42 A extra']) {
    assert.equal(parseDisk('disk ' + data), undefined)
  }
})

test('a mask snapshot is accepted only as a complete map of one byte per game', () => {
  const valid = { 'CLV-P-HAAUJ': 0, [code]: 255 }
  assert.deepEqual(parseMasks(JSON.stringify(valid)), valid)
  assert.deepEqual(parseMasks('{}'), {})
  for (const bad of [null, [], 3, { invalid: 0 }, { [code]: -1 }, { [code]: 1.5 }, { [code]: 256 }, { [code]: '1' }]) {
    assert.equal(parseMasks(JSON.stringify(bad)), undefined)
  }
  assert.equal(parseMasks('{'), undefined)
  assert.equal(parseMasks(JSON.stringify({ ...valid, invalid: 3 })), undefined)
})

test('temporary point and four-slot snapshots reject malformed data without clearing valid state', () => {
  assert.equal(parsePoint('point -'), null)
  assert.equal(parsePoint('point CLV-P-HABVJ 915 -')?.seconds, 915)
  assert.equal(parsePoint('point CLV-P-HABVJ -1 -'), undefined)
  assert.equal(parsePoint('point CLV-P-HABVJ 5 bogus'), undefined)
  const slot = { id: 'fe821fb20c8de079', image: '-', seconds: 50 }
  const snapshot = (slots: unknown[]) => parseSlots('slots CLV-P-HABVJ ' + JSON.stringify(slots))
  assert.equal(snapshot([null, slot, null, null])?.slots[1]?.id, slot.id)
  assert.equal(snapshot([null, slot, null]), undefined)
  for (const value of [{ id: '-' }, { seconds: -2 }, { image: 'blob:invalid' }]) {
    assert.equal(snapshot([null, { ...slot, ...value }, null, null]), undefined)
  }
})

test('slot metadata requires an exact revision and a real boolean for protection', () => {
  const first = { id: '000000000000000a', seconds: 60 }
  const packet = (value: object) => parseSlots('slots ' + code + ' ' + JSON.stringify([
    { ...first, image: '-', ...value }, null, null, null,
  ]))
  assert.equal(packet({ locked: true })?.slots[0]?.locked, true)
  assert.equal(packet({})?.slots[0]?.locked, false)
  for (const invalid of [null, 1, 'false', {}]) assert.equal(packet({ locked: invalid }), undefined)
  assert.equal(packet({ id: first.id.toUpperCase() }), undefined)
})

test('late carousel replies retain slot metadata without decoding offscreen previews', () => {
  const locked = { id: '000000000000000b', seconds: 120, locked: true }
  const png = 'iVBORw0KGgo='
  const data = 'slots ' + code + ' ' + JSON.stringify([{ ...locked, image: png }, null, null, null])
  const image = { src: 'data:image/png;base64,' + png } as HTMLImageElement
  const point = { code, image, since: 0, seconds: 120 }
  assert.deepEqual(parseSlots(data, point, 'CLV-P-HAAUJ')?.slots[0], { ...locked, image: undefined })
  assert.equal(parseSlots(data, point, code)?.slots[0]?.image, image)
})
