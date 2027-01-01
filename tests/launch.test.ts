import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// Exercise the real event handlers, navigation and storage with an isolated
// transport. No request in this test can reach a console.
const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('/web/src/menu/pdf.ts')) {
      return { shortCircuit: true, format: 'module', source: `
        export const files = []
        export const failures = new Map()
        export function loadManual(file) {
          files.push(file)
          const failure = failures.get(file)
          const page = { getViewport: ({ scale }) => ({width: 800 * scale, height: 600 * scale}), cleanup() {},
            render: () => ({ promise: failure === 'render' ? Promise.reject(Error('render')) : Promise.resolve(), cancel() {} }) }
          const pdf = { numPages: 3, getPage: async () => page, getOptionalContentConfig: async () => new Map() }
          const promise = failure === 'missing' ? Promise.reject(Error('404')) :
            failure instanceof Promise ? failure : Promise.resolve(pdf)
          return { promise, destroy() {} }
        }` }
    }
    if (url.endsWith('/web/src/menu/art.ts')) {
      return { shortCircuit: true, format: 'module', source: `
        export function warmup() {}
        export const attempts = []
        export async function preload(model) {
          if (attempts.length) await attempts.shift()
          const art = { model, setLanguage(language) { this.language = language },
            wallpaper: { characters: {}, groups: { default: [{ rows: ['!'], direction: 'A' }] },
              palette: ['', '#fff'], mask: Array(126).fill(' '.repeat(21)) },
            previews: { pixel: { naturalWidth: 256, naturalHeight: 240 }, analog: { naturalWidth: 512, naturalHeight: 224 } },
            text: key => key, sprite(ctx, name) { ctx.canvas.sprites.push(name) }, animation(name) { return name },
            fonts: { measure: () => 10, wrap: (_, text) => [text], lineHeight: () => 28,
              draw(ctx, size, text) { ctx.canvas.labels?.push(text) } },
            cover: () => ({ naturalWidth: 40, naturalHeight: 28 }) }
          const codes = model === 'nes' ? ['CLV-P-NAAAE', 'CLV-P-NABVE'] : ['CLV-P-HAAUJ', 'CLV-P-HABVJ']
          const games = codes.map(code => ({
            code, name: code, players: 2, simultaneous: true, title: code, disk: code === 'CLV-P-HABVJ',
          }))
          return { art, games }
        }` }
    }
    const result = next(url, context)
    if (url.includes('/web/src/main.ts')) {
      return { ...result, source: result.source.toString().replace('import.meta.env.DEV', 'true') }
    }
    return result
  },
})
after(() => hooks.deregister())

const storage = new Map<string, string>()
const sockets: Socket[] = []
class Socket {
  static OPEN = 1
  readyState = 1
  sent: string[] = []
  queries: string[] = []
  onerror!: () => void
  onclose!: () => void
  onmessage!: (event: { data: string }) => void
  url: URL
  constructor(url: URL) { this.url = url; sockets.push(this) }
  receive(data: string) { this.onmessage({ data }) }
  send(data: string) {
    if (data.startsWith('slots ')) this.queries.push(data)
    else this.sent.push(data)
  }
  close() { this.readyState = 3 }
}

async function open(query: string) {
  const label = {
    dataset: {}, hidden: false, textContent: '', removeAttribute() {}, style: {},
    image: undefined as HTMLImageElement | undefined,
    replaceChildren(image: HTMLImageElement) { this.image = image },
  }
  const fades: (KeyframeAnimationOptions & { frames: Keyframe[], cancelled: boolean, onfinish?: () => void })[] = []
  const blackout = {
    style: { opacity: '' },
    animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
      assert.equal(canvas.hidden, false)
      assert.equal(canvas.style.opacity, '')
      if (this.style.opacity === '1') {
        assert.equal(options.fill, 'both')
        assert.deepEqual(frames, [{ opacity: 1 }, { opacity: 0 }])
      }
      const animation = { frames, ...options, cancelled: false, cancel() { this.cancelled = true } }
      fades.push(animation)
      return animation
    },
  }
  let resize: (entries: unknown[]) => void
  const canvas = Object.assign(new EventTarget(), {
    hidden: true, width: 1280, height: 720, name: '', lang: '', style: { opacity: '', filter: '' }, sprites: [] as string[],
    labels: [] as string[],
    rect: { left: 0, top: 0, width: 1280, height: 720 },
    resize(width: number, height: number) {
      const w = Math.min(width, height * 16 / 9)
      const h = Math.min(height, width * 3 / 4)
      this.rect = { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h }
      resize([{ devicePixelContentBoxSize: [{ inlineSize: Math.round(w * 2), blockSize: Math.round(h * 2) }] }])
    },
    getBoundingClientRect() { return this.hidden ? { width: 0, height: 0 } : this.rect },
    setPointerCapture() {},
    setAttribute(_: string, value: string) { this.name = value },
    getContext: () => new Proxy({ canvas, globalAlpha: 1 }, {
      get: (obj, key) => Reflect.get(obj, key) ?? (() => {}),
    }),
  })
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, devicePixelRatio: 2 })
  const standby = { hidden: true }
  const speaker = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>, ariaLabel: '',
    click() { this.dispatchEvent(new Event('click')) },
  })
  const resetLabel = { textContent: '' }
  const resetCanvas = { getContext: () => Object.assign(canvas.getContext(), { canvas: { sprites: [] } }) }
  const reset = Object.assign(new EventTarget(), {
    hidden: true, disabled: false, lang: '', label: resetLabel, dataset: {},
    querySelector: (tag: string) => tag === '.label' ? resetLabel : resetCanvas,
    click() { this.dispatchEvent(new Event('click')) },
  })
  const disk = Object.assign(new EventTarget(), {
    hidden: true, disabled: false, dataset: {} as Record<string, string>, ariaLabel: '',
    querySelector: () => resetCanvas, click() { this.dispatchEvent(new Event('click')) },
  })
  const button = () => Object.assign(new EventTarget(), {
    hidden: true, disabled: false, textContent: '', ariaLabel: '',
    click(detail = 0) { this.dispatchEvent(Object.assign(new Event('click'), { detail })) },
    setPointerCapture() {},
    getBoundingClientRect: () => ({ top: 0, bottom: 60, left: 0, right: 60 }),
    pointer(type: string, x = 20) {
      this.dispatchEvent(Object.assign(new Event(type), {
        isPrimary: true, button: 0, pointerId: 7, clientX: x, clientY: 20,
      }))
    },
  })
  const tune = button()
  const rows = Array.from({ length: 5 }, () => {
    const output = { value: '' }, label = { textContent: '' }, buttons = [button(), button()]
    return { output, label, buttons, querySelectorAll: () => buttons,
      querySelector: (tag: string) => tag === 'label' ? label : output }
  })
  const zero = button(), done = button(), alert = { textContent: '' }
  const panel = Object.assign(new EventTarget(), {
    open: false, rows, zero, done, alert,
    showModal() { this.open = true },
    close() { this.open = false; this.dispatchEvent(new Event('close')) },
    querySelectorAll: () => rows,
    querySelector: (tag: string) => tag === '#tune-zero' ? zero : tag === '#tune-close' ? done :
      tag === '#tune-title' ? {} : alert,
  })
  const fields: Record<string, { textContent?: string, onclick?: () => void }> = {}
  let zoomed = false
  const stage = Object.assign(new EventTarget(), {
    classList: { toggle(_: string, value: boolean) { zoomed = value }, remove() { zoomed = false } },
    clientWidth: 800, clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 64, width: 800, height: 600 }),
    setPointerCapture() {},
    sheet: undefined as HTMLCanvasElement | undefined,
    replaceChildren(_: unknown, sheet?: HTMLCanvasElement) { this.sheet = sheet },
  })
  const dialog = {
    open: false, fields, stage, get zoomed() { return zoomed },
    showModal() { assert.equal(this.open, false); this.open = true },
    close() { this.open = false },
    querySelector: (tag: string) => tag === 'section' ? stage : fields[tag] ??= {},
  }
  let frame: FrameRequestCallback | undefined
  Object.assign(globalThis, {
    window, WebSocket: Socket, Image: class {},
    ResizeObserver: class {
      callback: typeof resize
      constructor(callback: typeof resize) { this.callback = callback }
      observe(target: unknown) { if (target === canvas) resize = this.callback }
      disconnect() {}
    },
    document: Object.assign(new EventTarget(), {
      baseURI: 'http://example.test/', hidden: false,
      querySelector: (tag: string) => tag === 'canvas' ? canvas : tag === 'dialog' ? dialog :
        tag === '#tune' ? tune : tag === '#tune-panel' ? panel :
        tag === '#blackout' ? blackout : tag === '#standby' ? standby : tag === '#speaker' ? speaker :
        tag === '#reset' ? reset : tag === '#disk' ? disk : label,
      createElement: () => ({ style: { setProperty() {} } }),
    }),
    location: { protocol: 'http:', search: query },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frame = fn; return 1 },
    cancelAnimationFrame: () => { frame = undefined },
    localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
  })
  await import('../web/src/main.ts?' + query)
  return { canvas, label, window, dialog, reset, disk, tune, panel, standby, speaker, blackout, fades, tick: (ms: number) => frame?.(ms) }
}

test('Dendy tuning requires a live AV snapshot and cannot leak into a different session', async t => {
  storage.clear()
  storage.set('classic-mini.famicom', JSON.stringify({ language: 'ru' }))
  const { tune, panel, reset, window } = await open('dendy-live')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  const packet = 'dendy-tune CLV-P-HAAUJ 87 '
  ws.receive('famicom')
  await Promise.resolve()
  ws.receive('playing CLV-P-HAAUJ')
  ws.receive(packet + '0 0 0 0 0')
  assert.ok(tune.hidden) // Japan
  ws.receive('region dendy')
  ws.receive('dendy-tune CLV-P-HABVJ 87 0 0 0 0 0')
  for (const invalid of ['1 1 1 1', '1 1 1 1 8', '-9 0 0 0 0', 'a 1 1 1 1', '1 1 1 1 1 1']) {
    ws.receive(packet + invalid)
  }
  assert.ok(tune.hidden)
  ws.receive(packet + '0 0 0 0 0')
  assert.ok(!tune.hidden)
  assert.equal(tune.textContent, 'Отладка')
  tune.click()
  assert.ok(panel.open && !reset.disabled)
  assert.deepEqual(panel.rows.map(r => r.label.textContent), ['Красный', 'Зелёный', 'Синий', 'Яркость', 'Насыщенность'])
  const red = panel.rows[0].buttons[0]
  red.pointer('pointerdown')
  red.pointer('pointerup')
  red.click(1)
  assert.equal(panel.rows[0].output.value, '-1')
  red.click()
  panel.rows[1].buttons[1].click()
  assert.equal(panel.rows[1].output.value, '+1')
  assert.deepEqual(ws.sent, [packet + '-1 0 0 0 0'])
  ws.receive(packet + '-1 0 0 0 0')
  assert.equal(panel.rows[0].output.value, '-2')
  assert.equal(ws.sent[1], packet + '-2 1 0 0 0')
  ws.receive(ws.sent[1])
  panel.zero.click()
  assert.equal(ws.sent[2], packet + '0 0 0 0 0')
  ws.receive(ws.sent[2])
  panel.done.click()
  assert.ok(!panel.open && !reset.disabled)
  tune.click()
  red.click()
  red.click()
  ws.receive('dendy-tune CLV-P-HAAUJ 88 1 -2 0 3 4')
  assert.ok(!panel.open)
  assert.equal(ws.sent.length, 4)
  tune.click()
  panel.rows[2].buttons[1].click()
  assert.equal(ws.sent[4], 'dendy-tune CLV-P-HAAUJ 88 1 -2 1 3 4')
  ws.receive('dendy-tune -')
  assert.ok(!panel.open && tune.hidden)
  ws.receive(packet + '0 0 0 0 0')
  tune.click()
  ws.receive('menu')
  assert.ok(!panel.open && tune.hidden)
  ws.receive(packet + '1 2 3 4 5')
  assert.ok(tune.hidden)
  assert.ok(ws.sent.every(s => s.startsWith('dendy-tune ')))
})

test('held tuning arrows stop on cancel, leaving the button, failure, timeout and disconnect', async t => {
  storage.clear()
  storage.set('classic-mini.famicom', JSON.stringify({ language: 'ja' }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tune, panel, window } = await open('dendy-repeat')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  const packet = 'dendy-tune CLV-P-HAAUJ 91 '
  ws.receive('famicom')
  await Promise.resolve()
  ws.receive('region dendy')
  ws.receive('playing CLV-P-HAAUJ')
  ws.receive(packet + '-8 0 0 0 4')
  tune.click()
  assert.equal(tune.textContent, 'Отладка')
  assert.equal(panel.rows[4].label.textContent, 'Насыщенность')
  assert.equal(panel.zero.textContent, 'Сбросить')
  assert.equal(panel.done.textContent, 'Готово')
  assert.ok(panel.rows[0].buttons[0].disabled)
  const up = panel.rows[4].buttons[1], down = panel.rows[4].buttons[0]
  up.pointer('pointerdown')
  assert.equal(ws.sent[0], packet + '-8 0 0 0 5')
  t.mock.timers.tick(400)
  t.mock.timers.tick(130)
  assert.ok(up.disabled)
  assert.equal(panel.rows[4].output.value, '+7')
  ws.receive(ws.sent[0])
  assert.equal(ws.sent[1], packet + '-8 0 0 0 7')
  ws.receive(ws.sent[1])
  for (const type of ['pointermove', 'pointercancel', 'lostpointercapture', 'pointerup']) {
    down.pointer('pointerdown')
    down.pointer(type, 80)
    const sent = ws.sent.length
    ws.receive(ws.sent.at(-1)!)
    t.mock.timers.tick(500)
    assert.equal(ws.sent.length, sent)
  }
  down.pointer('pointerdown')
  ws.receive('dendy-tune-failed')
  ws.receive(packet + '-8 0 0 0 3')
  assert.equal(panel.alert.textContent, 'Не удалось применить настройки')
  assert.equal(panel.rows[4].output.value, '+3')
  down.click()
  assert.equal(panel.alert.textContent, '')
  t.mock.timers.tick(6000)
  assert.ok(panel.alert.textContent)
  assert.equal(panel.rows[4].output.value, '+3')
  down.pointer('pointerdown')
  ws.onclose()
  const count = ws.sent.length
  t.mock.timers.tick(500)
  assert.ok(tune.hidden && !panel.open)
  assert.equal(ws.sent.length, count)
})

test('disk control follows the active session and flips only on acknowledgement', async t => {
  storage.clear()
  const { disk, reset, window } = await open('disk-control')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  await Promise.resolve()
  ws.receive('playing CLV-P-HAAUJ')
  ws.receive('disk CLV-P-HAAUJ 32 A')
  assert.ok(disk.hidden)
  ws.receive('playing CLV-P-HABVJ')
  ws.receive('disk CLV-P-HAAUJ 32 A')
  assert.ok(disk.hidden)
  ws.receive('disk CLV-P-HABVJ 42 B')
  assert.ok(!disk.hidden && !reset.hidden)
  assert.equal(disk.dataset.side, 'B')
  disk.click()
  disk.click()
  assert.deepEqual(ws.sent, ['flip famicom CLV-P-HABVJ 42 B'])
  assert.equal(disk.dataset.side, 'B')
  ws.receive('error disk')
  assert.ok(!disk.disabled)
  disk.click()
  ws.receive('disk CLV-P-HABVJ 42 A')
  assert.equal(disk.dataset.side, 'A')
  assert.ok(disk.disabled)
  reset.click()
  assert.equal(ws.sent.at(-1), 'reset famicom CLV-P-HABVJ')
  ws.receive('menu')
  assert.ok(disk.hidden && reset.hidden)
  ws.receive('playing CLV-P-HABVJ')
  ws.receive('disk CLV-P-HABVJ 42 A')
  assert.ok(!disk.hidden && !disk.disabled)
  ws.receive('disk -')
  assert.ok(disk.hidden)
})

test('FDS flip stays locked for 1.7 seconds after acknowledgement in both Famicom regions', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { disk, window } = await open('disk-regions')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  for (const region of ['jp', 'dendy']) {
    ws.receive('famicom')
    ws.receive('region ' + region)
    await Promise.resolve()
    ws.receive('playing CLV-P-HABVJ')
    ws.receive('disk CLV-P-HABVJ 42 A')
    disk.click()
    ws.receive('disk CLV-P-HABVJ 42 B')
    t.mock.timers.tick(1699)
    assert.ok(disk.disabled)
    t.mock.timers.tick(1)
    assert.ok(!disk.disabled)
    ws.receive('off')
  }
})

test('Famicom keeps both Reset and flip disk visible until the return fade reaches black', async t => {
  storage.clear()
  const { disk, reset, window, fades } = await open('disk-return-fade')
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  await Promise.resolve()
  ws.receive('playing CLV-P-HABVJ')
  ws.receive('disk CLV-P-HABVJ 42 B')
  assert.ok(!disk.hidden && !reset.hidden)
  reset.click()
  ws.receive('menu')
  assert.ok(!disk.hidden && !reset.hidden)
  disk.click()
  assert.deepEqual(ws.sent, ['reset famicom CLV-P-HABVJ'])
  fades[0].onfinish!()
  assert.ok(disk.hidden && reset.hidden)
})

const saved = () => JSON.parse(storage.get('classic-mini.famicom')!)
const PAD_A = 304, PAD_B = 305

function press(ws: Socket, code: number) {
  ws.receive(`key 1 ${code} 1`)
  ws.receive(`key 1 ${code} 0`)
}

function pointer(canvas: EventTarget, type: string, clientX: number, clientY: number, pointerId = 1, time?: number) {
  const event = Object.assign(new Event(type), {
    pointerId, isPrimary: pointerId === 1, button: 0, clientX, clientY,
  })
  if (time !== undefined) Object.defineProperty(event, 'timeStamp', { value: time })
  canvas.dispatchEvent(event)
}

function tap(canvas: EventTarget, clientX: number, clientY: number) {
  pointer(canvas, 'pointerdown', clientX, clientY)
  pointer(canvas, 'pointerup', clientX, clientY)
}

test('one launch, confirmed history, visible menu and synchronous pagehide save', async t => {
  storage.clear()
  const { canvas, label, window } = await open('regular')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const socket = sockets.at(-1)!
  const receive = (msg: string) => socket.receive(msg)
  receive('famicom')
  await Promise.resolve()
  assert.equal(canvas.hidden, true)
  receive('menu')
  assert.equal(canvas.hidden, false)
  receive('key 1 705 1')
  receive('key 1 705 0')
  receive('key 1 304 1')
  receive('key 1 304 0')
  receive('menu')
  receive('key 2 315 1')
  assert.deepEqual(socket.sent, ['launch famicom CLV-P-HABVJ rgb'])
  assert.equal(canvas.style.filter, '')
  receive('launching CLV-P-HABVJ')
  assert.equal(canvas.style.filter, '')
  receive('playing CLV-P-HABVJ')
  assert.equal(canvas.style.filter, '')
  receive('playing CLV-P-HABVJ')
  receive('famicom')
  receive('key 1 304 1')
  assert.equal(canvas.hidden, false)
  assert.equal(label.hidden, true)
  assert.equal(socket.sent.length, 1)
  assert.deepEqual(saved().history['CLV-P-HABVJ'], { playCount: 1, recent: 1 })
  receive('menu')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  receive('key 1 304 1')
  receive('error unavailable')
  assert.equal(canvas.style.filter, '')
  assert.equal(canvas.hidden, false)
  assert.equal(label.textContent, 'Игра недоступна')
  assert.equal(socket.sent.length, 2)
  receive('key 1 314 1')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  receive('key 1 705 1')
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(saved().sort, 2)
  assert.equal(saved().code, 'CLV-P-HAAUJ')
  assert.equal(saved().history['CLV-P-HABVJ'].playCount, 1)
})

test('joining an existing game shows its card immediately without recording another play', async t => {
  storage.set('classic-mini.famicom', JSON.stringify({
    sort: 2, code: 'CLV-P-HAAUJ', history: { 'CLV-P-HABVJ': { recent: 1, playCount: 1 } },
  }))
  const { canvas, window, fades } = await open('reconnect')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing CLV-P-HABVJ')
  await Promise.resolve()
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.style.opacity, '')
  assert.equal(fades.length, 0)
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  ws.receive('playing -')
  assert.equal(canvas.hidden, false)
  ws.receive('menu')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.equal(canvas.hidden, false)
  assert.deepEqual(ws.sent, [])
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(saved().history['CLV-P-HABVJ'].playCount, 1)
})

test('only an empty Mini imports browser preferences, keeping history and cursors local', async t => {
  storage.clear()
  const history = { 'CLV-P-HABVJ': { recent: 3, playCount: 2 } }
  const cursors = { 'CLV-P-HABVJ': 2 }
  const options = { display: 'rf', language: 'ru', toggles: [false, true, true], sort: 3 }
  storage.set('classic-mini.famicom', JSON.stringify({ ...options, history, cursors, code: 'CLV-P-HABVJ' }))
  const { canvas, window } = await open('settings-import')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('region dendy')
  ws.receive('settings -')
  ws.receive('menu')
  await Promise.resolve()
  assert.deepEqual(ws.sent, ['settings-init famicom ' + JSON.stringify(options)])
  assert.equal(saved().language, 'ru')
  ws.receive('settings ok ' + JSON.stringify(options))
  assert.deepEqual(saved().history, history)
  assert.deepEqual(saved().cursors, cursors)
  assert.equal(saved().language, undefined)
  assert.equal(saved().sort, undefined)
  assert.equal(saved().display, undefined)
  press(ws, 705)
  assert.equal(ws.sent.length, 1)
  press(ws, 314)
  assert.equal(ws.sent[1], 'settings famicom {"sort":4}')
  ws.receive('settings ok ' + JSON.stringify({ ...options, sort: 4 }))
  assert.equal(canvas.lang, 'ru')
  press(ws, 315)
  assert.match(ws.sent.at(-1)!, / av$/)
})

test('Mini overrides local settings, rapid taps survive older replies and failed saves roll back', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ language: 'fr', display: 'rgb' }))
  const { canvas, window, label } = await open('settings-live')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  const options = { display: 'av', language: 'ru', toggles: [true, false, false], sort: 1 }
  ws.receive('nes')
  await Promise.resolve()
  ws.receive('settings ' + JSON.stringify(options))
  ws.receive('menu')
  assert.equal(canvas.lang, 'ru')
  tap(canvas, 640, 60)
  tap(canvas, 1030, 312)
  tap(canvas, 1030, 312)
  assert.deepEqual(ws.sent, ['settings nes {"language":"en"}', 'settings nes {"language":"fr"}'])
  ws.receive('settings ok ' + JSON.stringify({ ...options, language: 'en' }))
  assert.equal(canvas.lang, 'fr')
  ws.receive('settings failed ' + JSON.stringify({ ...options, language: 'en' }))
  assert.equal(canvas.lang, 'en')
  assert.match(label.textContent, /сохранить настройки/)
  ws.receive('settings ' + JSON.stringify({ ...options, language: 'it' }))
  assert.equal(canvas.lang, 'it')
  press(ws, PAD_B)
  press(ws, PAD_B)
  press(ws, 315)
  assert.match(ws.sent[2], / av$/)
})

test('a failed import keeps the browser copy and retries with the next change', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ language: 'ru', display: 'rf' }))
  const { window } = await open('settings-retry')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('settings -')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive('settings failed -')
  assert.equal(ws.sent.length, 1)
  assert.equal(JSON.parse(storage.get('classic-mini.nes')!).language, 'ru')
  press(ws, 314)
  const updated = { display: 'av', language: 'ru', toggles: [true, false, false], sort: 1 }
  assert.equal(ws.sent[1], 'settings-init nes ' + JSON.stringify(updated))
  ws.receive('settings ok ' + JSON.stringify(updated))
  assert.equal(JSON.parse(storage.get('classic-mini.nes')!).language, undefined)
})

test('damaged settings never trigger automatic import or block the menu', async t => {
  storage.clear()
  const { canvas, window, label } = await open('settings-broken')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('settings error')
  ws.receive('menu')
  await Promise.resolve()
  assert.match(label.textContent, /прочитать настройки/)
  assert.equal(canvas.hidden, false)
  press(ws, 314)
  assert.deepEqual(ws.sent, [])
})

test('NES region follows MiSTer acknowledgements and reloads slots for the same card', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ code: 'CLV-P-NABVE' }))
  const { canvas, window } = await open('menu-regions')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  assert.equal(ws.url.searchParams.get('region'), '1')
  ws.receive('nes')
  ws.receive('region eu')
  ws.receive('future-event value')
  ws.receive('menu')
  await Promise.resolve()
  assert.match(canvas.name, /^Probotector II/)
  tap(canvas, 640, 60)
  tap(canvas, 1030, 408)
  assert.deepEqual(ws.sent, ['region nes us'])
  assert.match(canvas.name, /^Probotector II/)
  ws.receive('region us')
  assert.equal(canvas.name, 'CLV-P-NABVE')
  assert.deepEqual(ws.queries, ['slots nes CLV-P-NABVE', 'slots nes CLV-P-NABVE'])
  tap(canvas, 650, 408)
  ws.receive('error region')
  assert.equal(canvas.name, 'CLV-P-NABVE')
  tap(canvas, 650, 408)
  ws.receive('region eu')
  assert.match(canvas.name, /^Probotector II/)
  assert.equal(ws.sent.at(-1), 'region nes eu')
})

test('Famicom waits for the region acknowledgement, defaults to AV and restores Japan’s saved RF', async t => {
  storage.clear()
  storage.set('classic-mini.famicom', JSON.stringify({ code: 'CLV-P-HABVJ', display: 'rf' }))
  const { canvas, label, window } = await open('famicom-regions')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  tap(canvas, 640, 60)
  tap(canvas, 1030, 408)
  ws.receive('region eu')
  tap(canvas, 650, 408)
  assert.deepEqual(ws.sent, ['region famicom dendy'])
  ws.receive('error region')
  assert.doesNotMatch(label.textContent, /PAL/)
  tap(canvas, 650, 408)
  assert.equal(ws.sent[1], 'region famicom dendy')
  ws.receive('region dendy')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.deepEqual(ws.queries, ['slots famicom CLV-P-HABVJ', 'slots famicom CLV-P-HABVJ'])
  press(ws, PAD_B)
  press(ws, PAD_B)
  press(ws, 315)
  assert.equal(ws.sent[2], 'launch famicom CLV-P-HABVJ av')
  assert.equal(saved().display, 'rf')
  ws.receive('error unavailable')
  tap(canvas, 640, 60)
  press(ws, 707)
  press(ws, PAD_A)
  assert.equal(ws.sent[3], 'region famicom jp')
  ws.receive('region jp')
  press(ws, PAD_B)
  press(ws, PAD_B)
  press(ws, 315)
  assert.equal(ws.sent[4], 'launch famicom CLV-P-HABVJ rf')
})

test('Dendy sync before preload keeps suspend points on AV and legacy Famicom falls back to Japan', async t => {
  storage.clear()
  const { window, canvas, label } = await open('famicom-region-resume')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('region dendy')
  ws.receive('point CLV-P-HABVJ 7 -')
  ws.receive('menu')
  await Promise.resolve()
  tap(canvas, 640, 60)
  tap(canvas, 650, 408)
  assert.ok(label.hidden)
  assert.deepEqual(ws.sent, ['region famicom jp'])
  ws.receive('error settings')
  press(ws, PAD_B)
  press(ws, PAD_B)
  press(ws, 707)
  press(ws, 315)
  assert.deepEqual(ws.sent, ['region famicom jp', 'resume famicom CLV-P-HABVJ av'])
  ws.receive('off')
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  press(ws, 315)
  assert.equal(ws.sent[2], 'launch famicom ' + canvas.name + ' rgb')
})

test('region change warns in advance and clears the hint when MiSTer drops the point', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ language: 'ru' }))
  const { window, canvas, label, tick } = await open('nes-region-point')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('point CLV-P-NAAAE 7 -')
  ws.receive('menu')
  await Promise.resolve()
  tap(canvas, 640, 60)
  tick(performance.now() + 300)
  assert.ok(!canvas.labels.some(text => text.includes('пропадёт')))
  press(ws, 707)
  tick(performance.now() + 330)
  assert.ok(canvas.labels.some(text => text.includes('сохранение пропадёт')))
  tap(canvas, 1030, 408)
  assert.ok(label.hidden)
  assert.deepEqual(ws.sent, ['region nes eu'])
  ws.receive('region eu')
  ws.receive('point -')
  canvas.labels.length = 0
  tick(performance.now() + 400)
  assert.ok(canvas.labels.includes('Европа'))
  assert.ok(!canvas.labels.some(text => text.includes('пропадёт')))
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, ['region nes eu', 'region nes us'])
})

test('preview switches region in one tap and drops the temporary point without a dialog', async t => {
  storage.clear()
  storage.set('classic-mini.famicom', JSON.stringify({ language: 'ru' }))
  const { window, canvas, label, reset, tick } = await open('?preview=famicom&playing=1&test=region-point')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  reset.click()
  // Reset ignores a second tap for 350 ms.
  const ready = performance.now() + 400
  t.mock.method(performance, 'now', () => ready)
  tap(canvas, 640, 60)
  const hover = (clientY: number) => canvas.dispatchEvent(Object.assign(new Event('pointermove'), {
    pointerType: 'mouse', buttons: 0, clientX: 650, clientY,
  }))
  hover(408)
  tick(performance.now() + 300)
  assert.ok(canvas.labels.some(text => text.includes('пропадёт')))
  canvas.labels.length = 0
  hover(312)
  tick(performance.now() + 320)
  assert.ok(!canvas.labels.some(text => text.includes('пропадёт')))
  hover(408)
  tap(canvas, 1030, 408)
  tick(performance.now() + 400)
  assert.ok(label.hidden)
  assert.ok(canvas.labels.includes('Денди'))
  assert.ok(!canvas.labels.some(text => text.includes('пропадёт')))
})

test('Famicom heartbeats keep Dendy, while a new legacy connection defaults to Japan', async t => {
  storage.clear()
  storage.set('classic-mini.famicom', JSON.stringify({ display: 'rf' }))
  const { window, canvas } = await open('famicom-legacy-wakeup')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('region dendy')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive('famicom')
  press(ws, 315)
  assert.deepEqual(ws.sent, ['launch famicom ' + canvas.name + ' av'])
  ws.receive('error unavailable')
  window.dispatchEvent(new Event('online'))
  const legacy = sockets.at(-1)!
  legacy.receive('famicom')
  legacy.receive('point -')
  legacy.receive('menu')
  ws.receive('region dendy')
  press(legacy, 315)
  assert.deepEqual(legacy.sent, ['launch famicom ' + canvas.name + ' rf'])
})

test('disconnect cancels an unacknowledged Famicom region change and its timeout', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, canvas, label } = await open('famicom-region-timeout')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  tap(canvas, 640, 60)
  tap(canvas, 1030, 408)
  assert.deepEqual(ws.sent, ['region famicom dendy'])
  press(ws, PAD_B)
  press(ws, PAD_B)
  window.dispatchEvent(new Event('online'))
  const legacy = sockets.at(-1)!
  legacy.receive('famicom')
  legacy.receive('menu')
  press(legacy, 315)
  assert.deepEqual(legacy.sent, ['launch famicom ' + canvas.name + ' rgb'])
  t.mock.timers.tick(4100)
  assert.ok(label.hidden)
})

test('Famicom preview region survives reload independently of the NES preview and live console', async t => {
  storage.clear()
  storage.set('classic-mini.preview.region', 'eu')
  const preview = await open('?preview=famicom&test=region-preview')
  tap(preview.canvas, 640, 60)
  tap(preview.canvas, 1030, 408)
  preview.window.dispatchEvent(new Event('pagehide'))
  assert.equal(storage.get('classic-mini.preview.region'), 'eu')
  assert.equal(storage.get('classic-mini.preview.famicom.region'), 'dendy')
  const reload = await open('?preview=famicom&test=region-reload')
  tap(reload.canvas, 448, 60)
  reload.tick(performance.now() + 300)
  assert.equal(reload.canvas.sprites.filter(name => name === 'tv_frame').length, 2)
  reload.window.dispatchEvent(new Event('pagehide'))
  const live = await open('region-live')
  t.after(() => live.window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  press(ws, 315)
  assert.equal(ws.sent[0], 'launch famicom ' + live.canvas.name + ' rgb')
})

test('language changes by controller and touch persist per model without launching a game', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ language: 'ja', display: 'av' }))
  const { canvas, window } = await open('menu-languages')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  const power = async (model: string) => {
    ws.receive('off')
    ws.receive(model)
    ws.receive('menu')
    await Promise.resolve()
  }
  await power('famicom')
  const game = canvas.name
  assert.equal(canvas.lang, 'ja')
  for (const key of [706, 705, 705, PAD_A]) press(ws, key)
  assert.equal(canvas.lang, 'ja')
  press(ws, 704)
  assert.equal(canvas.lang, 'ru')
  assert.equal(saved().language, 'ru')
  assert.equal(canvas.name, game)
  await power('nes')
  assert.equal(canvas.lang, 'en')
  tap(canvas, 640, 60)
  tap(canvas, 650, 312)
  assert.equal(canvas.lang, 'ru')
  assert.equal(JSON.parse(storage.get('classic-mini.nes')!).display, 'av')
  await power('famicom')
  assert.equal(canvas.lang, 'ru')
  tap(canvas, 640, 60)
  tap(canvas, 650, 312)
  assert.equal(canvas.lang, 'en')
  await power('nes')
  assert.equal(canvas.lang, 'ru')
  assert.equal(saved().language, 'en')
  assert.deepEqual(ws.sent, [])
})

test('return during preload restores the playing card, its position and history without a launch', async t => {
  storage.clear()
  const history = { 'CLV-P-HAAUJ': { playCount: 3, recent: 4 } }
  storage.set('classic-mini.famicom', JSON.stringify({
    sort: 3, code: 'CLV-P-HAAUJ', offset: 0.5, history,
  }))
  const { canvas, window } = await open('reset-during-preload')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing CLV-P-HABVJ')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.deepEqual(saved(), { code: 'CLV-P-HABVJ', sort: 3, offset: 0.5, history, display: 'rgb', language: 'ja',
    toggles: [true, false, false], cursors: {} })
  assert.deepEqual(ws.sent, [])
})

test('return survives a sleeping tab and a repeated menu snapshot leaves manual selection alone', async t => {
  storage.clear()
  const { canvas, window } = await open('reset-sleep')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  let ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing CLV-P-HABVJ')
  await Promise.resolve()
  Object.assign(document, { hidden: true })
  document.dispatchEvent(new Event('visibilitychange'))
  Object.assign(document, { hidden: false })
  document.dispatchEvent(new Event('visibilitychange'))
  ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  ws.receive('key 1 705 1')
  ws.receive('key 1 705 0')
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  window.dispatchEvent(new Event('online'))
  ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu CLV-P-HABVJ')
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  // A new game with the same code can finish after the launcher restarted.
  ws.receive('playing -')
  ws.receive('menu CLV-P-HABVJ')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.deepEqual(saved().history, {})
  assert.deepEqual(ws.sent, [])
})

test('a pending return does not cross a power cycle or select unknown games', async t => {
  storage.clear()
  const { window, canvas } = await open('reset-power')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing CLV-P-HABVJ')
  await Promise.resolve()
  ws.receive('off')
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  ws.receive('key 1 705 1')
  ws.receive('key 1 705 0')
  ws.receive('playing -')
  ws.receive('menu CLV-P-HZZZJ')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.deepEqual(ws.sent, [])
})

const firstPoint = { id: '0123456789abcdef', image: '-', seconds: 85 }
const newPoint = { id: 'abcdef0123456789', image: '-', seconds: 108 }
const slots = (...entries: (typeof firstPoint | null)[]) =>
  'slots CLV-P-HABVJ ' + JSON.stringify(entries)

test('play freezes canvas navigation except for the manual until RESET restores pad input', async t => {
  storage.clear()
  const { window, canvas, tick, fades, dialog } = await open('touch-playing')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  press(ws, 315)
  tap(canvas, 832, 60)
  assert.ok(!dialog.open)
  ws.receive('launching CLV-P-HAAUJ')
  tap(canvas, 512, 360)
  tap(canvas, 832, 60)
  assert.ok(!dialog.open)
  canvas.sprites.length = 0
  ws.receive('playing CLV-P-HAAUJ')
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  assert.ok(canvas.sprites.includes('btn_menubar_active'))
  assert.equal(canvas.sprites.at(-1), 'manual')
  canvas.sprites.length = 0
  const queries = ws.queries.length
  press(ws, 705)
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'ArrowRight' }))
  pointer(canvas, 'pointerdown', 750, 360)
  pointer(canvas, 'pointerup', 550, 360)
  tap(canvas, 512, 360)
  tap(canvas, 660, 550)
  pointer(canvas, 'pointerdown', 500, 300)
  pointer(canvas, 'pointerup', 500, 425)
  for (const x of [448, 544, 640, 736]) {
    tap(canvas, x, 60)
    tap(canvas, x, 60)
  }
  for (const x of [490, 565, 650, 770]) tap(canvas, x, 612)
  // A swipe, even one that returns to the manual, isn't a tap.
  pointer(canvas, 'pointerdown', 832, 60)
  pointer(canvas, 'pointermove', 832, 150)
  pointer(canvas, 'pointerup', 832, 60)
  pointer(canvas, 'pointerdown', 780, 60)
  pointer(canvas, 'pointerup', 800, 60)
  pointer(canvas, 'pointerdown', 800, 60)
  pointer(canvas, 'pointerup', 780, 60)
  tick(performance.now() + 400)
  assert.ok(!dialog.open)
  assert.deepEqual(canvas.sprites, [])
  assert.equal(ws.queries.length, queries)
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  tap(canvas, 832, 60)
  ws.receive('playing CLV-P-HAAUJ')
  tick(performance.now() + 500)
  assert.ok(dialog.open)
  assert.equal(dialog.fields.strong.textContent, 'CLV-P-HAAUJ')
  press(ws, PAD_B)
  assert.ok(dialog.open)
  assert.ok(!canvas.sprites.includes('qr_code1'))
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  assert.deepEqual(ws.sent, ['launch famicom CLV-P-HAAUJ rgb'])
  canvas.sprites.length = 0
  pointer(canvas, 'pointerdown', 512, 360)
  ws.receive('point CLV-P-HAAUJ 87 -')
  ws.receive('menu')
  assert.ok(!dialog.open)
  pointer(canvas, 'pointerup', 512, 360)
  tick(performance.now() + 600)
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  assert.ok(!canvas.sprites.includes('qr_code1'))
  assert.ok(canvas.sprites.includes('resume_card_float_home'))
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.style.opacity, '')
  assert.equal(fades.length, 1)
  assert.equal(ws.sent.length, 1)
  press(ws, 705)
  assert.equal(canvas.name, 'CLV-P-HABVJ')
})

for (const [model, code, manualX] of [
  ['famicom', 'CLV-P-HABVJ', 832],
  ['nes', 'CLV-P-NABVE', 832],
] as const) {
  test(`${model} tablet controls stay locked after reading and unlock on plain RESET`, async t => {
    storage.clear()
    const { window, canvas, tick, fades, dialog } = await open('touch-shortcuts-' + model)
    t.after(() => window.dispatchEvent(new Event('pagehide')))
    const ws = sockets.at(-1)!
    const touch = (x: number, y: number) => tap(canvas, x * 0.8, y * 0.8)
    ws.receive(model)
    ws.receive('playing ' + code)
    await Promise.resolve()
    canvas.resize(1024, 768)
    assert.equal(canvas.name, code)
    touch(256, 480)
    touch(770, 822) // START
    touch(512, 480)
    assert.equal(canvas.name, code)
    touch(512, 480)
    touch(770, 822)
    touch(manualX, 62)
    tick(performance.now() + 350)
    assert.ok(dialog.open)
    assert.equal(dialog.fields.strong.textContent, code)
    dialog.fields['#back'].onclick!()
    assert.ok(!dialog.open)
    canvas.sprites.length = 0
    touch(512, 480)
    touch(640, 60)
    tick(performance.now() + 400)
    assert.deepEqual(canvas.sprites, [])
    assert.equal(canvas.name, code)
    touch(manualX, 62)
    assert.ok(dialog.open)
    assert.ok(!canvas.sprites.includes('qr_code1'))
    assert.deepEqual(ws.sent, [])
    canvas.sprites.length = 0
    ws.receive('menu')
    assert.ok(!dialog.open)
    tick(performance.now() + 450)
    assert.equal(canvas.name, code)
    assert.ok(!canvas.sprites.includes('qr_code1'))
    assert.equal(fades.length, 0)
    assert.deepEqual(ws.sent, [])
    touch(770, 822)
    assert.deepEqual(ws.sent, [`launch ${model} ${code} rgb`])
  })
}

test('screen Reset waits for confirmed pause, rejects repeated taps and preserves the paused game', async t => {
  storage.clear()
  const { window, canvas, reset, dialog, label } = await open('screen-reset')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  assert.ok(reset.hidden)
  ws.receive('launching CLV-P-NABVE')
  reset.click()
  assert.ok(reset.hidden)
  assert.deepEqual(ws.sent, [])
  ws.receive('playing CLV-P-NABVE')
  assert.ok(!reset.hidden)
  assert.equal(reset.label.textContent, 'Return to Menu')
  assert.equal(reset.lang, 'en')
  tap(canvas, 832, 60)
  reset.click()
  assert.deepEqual(ws.sent, [])
  dialog.fields['#back'].onclick!()
  reset.click()
  reset.click()
  ws.receive('playing CLV-P-NABVE')
  assert.deepEqual(ws.sent, ['reset nes CLV-P-NABVE'])
  assert.ok(reset.disabled)
  ws.receive('error suspend')
  assert.ok(!reset.disabled && !reset.hidden)
  assert.equal(label.textContent, 'Не удалось создать временную точку')
  reset.click()
  ws.receive('point CLV-P-NABVE 87 -')
  assert.ok(reset.disabled)
  ws.receive('menu')
  assert.ok(reset.hidden)
  assert.ok(canvas.sprites.includes('resume_card_float_home'))
  assert.equal(canvas.name, 'CLV-P-NABVE')
  reset.click()
  tap(canvas, 256, 360)
  assert.deepEqual(ws.sent, ['reset nes CLV-P-NABVE', 'reset nes CLV-P-NABVE'])
  press(ws, 707)
  press(ws, 315)
  assert.equal(ws.sent.at(-1), 'resume nes CLV-P-NABVE rgb')
})

test('dev Reset supports older tablet services and still waits for menu confirmation', async t => {
  const { window, reset } = await open('legacy-reset')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const post = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('playing -')
  await Promise.resolve()
  reset.click()
  assert.deepEqual(ws.sent, ['reset nes -'])
  assert.equal(post.mock.callCount(), 0)
  ws.receive('error unavailable')
  await Promise.resolve()
  assert.deepEqual(post.mock.calls[0].arguments, [
    new URL('reset', document.baseURI), { method: 'POST', headers: { 'X-Classic-Mini': 'reset' } },
  ])
  assert.ok(reset.disabled && !reset.hidden)
  ws.receive('menu')
  assert.ok(reset.hidden)
})

test('Famicom Reset matches the menu language', async () => {
  for (const [language, text] of [['ja', 'メニューにもどる'], ['ru', 'Вернуться в меню']]) {
    storage.set('classic-mini.famicom', JSON.stringify({ language }))
    const { reset, window } = await open('?preview=famicom&playing=1&test=' + language)
    assert.equal(reset.lang, language)
    assert.equal(reset.label.textContent, text)
    window.dispatchEvent(new Event('pagehide'))
  }
  storage.clear()
})

test('screen Reset in a playing preview returns locally without contacting the console', async () => {
  const count = sockets.length
  const { canvas, reset, window } = await open('?preview=nes&playing=1')
  assert.ok(!reset.hidden)
  reset.click()
  assert.ok(reset.hidden)
  assert.ok(canvas.sprites.includes('resume_card_float_home'))
  window.dispatchEvent(new Event('online'))
  assert.ok(reset.hidden)
  assert.equal(sockets.length, count)
  window.dispatchEvent(new Event('pagehide'))
})

test('tablet scenes use the current grid before reveal and redraw in the same resize callback', async t => {
  const { window, canvas, reset, fades, tick } = await open('tablet-fade')
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  const ws = sockets.at(-1)!
  ws.receive('nes')
  await Promise.resolve()
  canvas.resize(1180, 820)
  ws.receive('menu')
  const size = () => [canvas.width, canvas.height]
  assert.deepEqual(size(), [2360, 1640])
  assert.equal(fades.length, 1)
  canvas.sprites.length = 0
  canvas.resize(1180, 776)
  assert.deepEqual(size(), [2360, 1552])
  assert.ok(canvas.sprites.includes('game_card_active.png'))
  press(ws, PAD_A)
  ws.receive('playing ' + canvas.name)
  canvas.resize(1024, 768)
  assert.deepEqual(size(), [2360, 1552])
  tick(performance.now() + 120)
  assert.deepEqual(size(), [2048, 1536])
  assert.ok(!reset.hidden)
  reset.click()
  ws.receive('menu')
  canvas.resize(1180, 820)
  assert.deepEqual(size(), [2048, 1536])
  fades.at(-1)!.onfinish!()
  assert.deepEqual(size(), [2360, 1640])
  assert.ok(reset.hidden)
})

test('launch and Reset swap the playing controls and suspend point only at black', async t => {
  const count = sockets.length
  const { window, canvas, reset, tick, fades } = await open('?preview=nes&test=black')
  const startup = fades.shift()!
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  const launch = () => window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Enter' }))
  launch()
  assert.ok(startup.cancelled)
  tick(performance.now() + 50)
  assert.ok(reset.hidden)
  assert.equal(fades.length, 0)
  tick(performance.now() + 110)
  assert.ok(!reset.hidden)
  assert.deepEqual(fades[0].frames, [{ opacity: 1 }, { opacity: 0 }])
  assert.equal(fades[0].duration, 300)
  reset.click()
  assert.ok(!reset.hidden && reset.disabled)
  assert.equal(fades[0].cancelled, true)
  assert.deepEqual(fades[1].frames, [{ opacity: 0 }, { opacity: 1 }])
  assert.equal(fades[1].duration, 100)
  launch()
  assert.ok(!canvas.sprites.includes('resume_card_float_home'))
  fades[1].onfinish()
  assert.ok(reset.hidden && !reset.disabled)
  assert.ok(canvas.sprites.includes('resume_card_float_home'))
  assert.deepEqual(fades[2].frames, fades[0].frames)
  launch()
  tick(performance.now() + 150)
  assert.ok(reset.hidden)
  assert.ok(canvas.sprites.includes('smoke_64'))
  tick(performance.now() + 310)
  assert.ok(!reset.hidden)
  reset.click()
  window.dispatchEvent(new Event('pagehide'))
  const last = fades.at(-1)
  last.onfinish()
  assert.equal(fades.at(-1), last)
  assert.ok(reset.hidden)
  assert.ok(canvas.hidden)
  assert.equal(sockets.length, count)
})

test('a late launch confirmation holds black and a rejected launch restores the carousel', async t => {
  storage.clear()
  const { window, canvas, reset, label, tick, fades: reveals } = await open('late-fade')
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  reveals.shift() // Startup
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  press(ws, PAD_A)
  tick(performance.now() + 120)
  canvas.sprites.length = 0
  ws.receive('launching CLV-P-NAAAE')
  tick(performance.now() + 900)
  assert.deepEqual(canvas.sprites, [])
  assert.ok(reset.hidden)
  assert.equal(reveals.length, 0)
  ws.receive('error unavailable')
  assert.ok(canvas.sprites.includes('game_card_active.png'))
  assert.ok(!label.hidden)
  press(ws, PAD_A)
  ws.receive('launching CLV-P-NAAAE')
  tick(performance.now() + 130)
  assert.ok(reset.hidden)
  ws.receive('playing CLV-P-NAAAE')
  ws.receive('playing CLV-P-NAAAE')
  assert.ok(!reset.hidden)
  assert.equal(reveals.length, 1)
  assert.equal(sockets.at(-1)!.sent.length, 2)
})

test('manual keeps input during its slide out and a mode change cancels the pending close', async t => {
  const { window, canvas, dialog } = await open('manual-slide')
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  const slides = []
  Object.assign(dialog, {
    animate(frames, options) {
      assert.deepEqual(options, { duration: 200, fill: 'both' })
      assert.equal(frames[0].transform, 'translateY(-100%)')
      assert.ok(frames.every(frame => frame.transform && !('opacity' in frame)))
      const animation = {
        reversed: 0,
        reverse() {
          assert.ok(canvas.sprites.includes('game_card_cursor'), 'redraw the resized menu before revealing it')
          this.reversed++
        },
        cancel() { assert.ok(!dialog.open) },
      }
      slides.push(animation)
      return animation
    },
  })
  function openAndResize() {
    canvas.resize(1280, 720)
    tap(canvas, 832, 60)
    canvas.sprites.length = 0
    canvas.resize(1024, 768)
  }
  openAndResize()
  for (const key of [PAD_B, PAD_B, 315, PAD_A]) press(ws, key)
  assert.ok(dialog.open)
  assert.equal(slides[0].reversed, 1)
  assert.deepEqual(ws.sent, [])
  slides[0].onfinish()
  assert.ok(!dialog.open)
  openAndResize()
  press(ws, PAD_B)
  ws.receive('off')
  assert.ok(!dialog.open)
  assert.equal(slides[1].onfinish, null)
})

test('European Mario manual falls back to Nintendo once, unless already closed', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ code: 'CLV-P-NAAAE', language: 'ru' }))
  const { window, canvas, dialog } = await open('manual-pal')
  const { files, failures } = await import('../web/src/menu/pdf.ts')
  t.after(() => {
    failures.clear()
    window.dispatchEvent(new Event('pagehide'))
  })
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const read = async () => {
    files.length = 0
    tap(canvas, 832, 60)
    await settle()
    assert.ok(dialog.open)
  }
  const close = () => dialog.fields['#back'].onclick!()
  const original = 'CLV-P-NAAAE.pdf'
  await read()
  assert.deepEqual(files, [original])
  close()
  ws.receive('region eu')
  await read()
  assert.equal(files.length, 1)
  const pal = files[0]
  assert.match(pal, /^smb1_manual_pal_[a-f0-9]{12}\.pdf$/)
  assert.equal(dialog.fields.output.textContent, '1 / 3')
  close()
  for (const reason of ['missing', 'render']) {
    failures.set(pal, reason)
    await read()
    assert.deepEqual(files, [pal, original])
    assert.equal(dialog.fields.output.textContent, '1 / 3')
    close()
  }
  const pending = Promise.withResolvers()
  failures.set(pal, pending.promise)
  await read()
  close()
  pending.reject(Error('cancelled'))
  await settle()
  assert.deepEqual(files, [pal])
  assert.ok(!dialog.open)
  press(ws, 705)
  await read()
  assert.deepEqual(files, ['CLV-P-NABVE.pdf'])
  close()
})

test('manual follows the selection in the menu and for an unidentified game, never across RESET', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ language: 'ru' }))
  const { window, canvas, dialog } = await open('manual')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  press(ws, 705)
  tap(canvas, 832, 60)
  assert.equal(dialog.fields.strong.textContent, 'CLV-P-NABVE')
  dialog.fields['#back'].onclick!()
  press(ws, 706)
  press(ws, 704)
  press(ws, PAD_A)
  assert.ok(dialog.open)
  assert.equal(dialog.fields.strong.textContent, 'CLV-P-NABVE')
  press(ws, PAD_B)
  assert.ok(!dialog.open)
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Enter' }))
  assert.ok(dialog.open)
  ws.receive('playing -')
  assert.ok(!dialog.open)
  tap(canvas, 832, 60)
  assert.equal(dialog.fields.strong.textContent, 'CLV-P-NABVE')
  dialog.fields['#back'].onclick!()
  pointer(canvas, 'pointerdown', 832, 60)
  ws.receive('menu')
  pointer(canvas, 'pointerup', 832, 60)
  assert.ok(!dialog.open)
  assert.deepEqual(ws.sent, [])
})

test('manual swipes keep both sheets moving from the drag, reusing adjacent pages', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, canvas, dialog } = await open('manual-turn')
  const { stage } = dialog
  const created: HTMLCanvasElement[] = []
  const motions: { target: HTMLCanvasElement, frames: Keyframe[], onfinish?: () => void }[] = []
  let other: HTMLCanvasElement | undefined
  Object.assign(stage, { append(sheet: HTMLCanvasElement) { other = sheet } })
  Object.assign(document, { createElement() {
    const sheet = {
      style: {},
      remove() { if (other === sheet) other = undefined },
      animate(frames: Keyframe[]) {
        const motion = { target: sheet, frames, cancel() {} }
        motions.push(motion)
        return motion
      },
    } as unknown as HTMLCanvasElement
    created.push(sheet)
    return sheet
  } })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  const finish = () => new Promise(resolve => setImmediate(resolve))
  tap(canvas, 832, 60)
  await finish()
  assert.equal(created.length, 1)
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  async function preload() {
    t.mock.timers.tick(250)
    await finish()
  }
  async function swipe(dx: number, target: HTMLCanvasElement) {
    const old = stage.sheet
    motions.length = 0
    pointer(stage, 'pointerdown', 400, 364, 1, 0)
    pointer(stage, 'pointermove', 400 + dx, 364, 1, 80)
    const gap = Math.sign(dx) * 800
    assert.equal(other, target)
    assert.equal(old?.style.translate, dx + 'px')
    assert.equal(other?.style.translate, dx - gap + 'px')
    pointer(stage, 'pointerup', 400 + dx, 364, 1, 100)
    await finish()
    assert.equal(stage.sheet, target)
    assert.equal(motions.length, 2)
    assert.equal(motions[0].target, target)
    assert.equal(motions[1].target, old)
    assert.deepEqual(motions[0].frames.map(f => f.translate), [dx - gap + 'px', '0px'])
    assert.deepEqual(motions[1].frames.map(f => f.translate), [dx + 'px', gap + 'px'])
    motions[0].onfinish!()
    assert.equal(other, undefined)
  }
  // A page finishing during the drag must not snap the sheet from a
  // resisted offset straight to the full finger displacement.
  pointer(stage, 'pointerdown', 600, 364, 1, 0)
  pointer(stage, 'pointermove', 400, 364, 1, 80)
  const before = parseFloat(created[0].style.translate)
  await preload()
  assert.equal(created.length, 2)
  pointer(stage, 'pointermove', 398, 364, 1, 90)
  const after = parseFloat(created[0].style.translate)
  assert.ok(after < before && before - after < 2)
  pointer(stage, 'pointercancel', 398, 364)
  await swipe(-210, created[1])
  await preload()
  assert.equal(created.length, 3)
  await swipe(180, created[0])
  assert.equal(created[2].width, 0)
  await preload()
  assert.equal(created.length, 3)
  await swipe(-150, created[1])
  await preload()
  await swipe(-150, created[3])
  assert.equal(created[0].width, 0)
  await preload()
  assert.equal(created.length, 4)
  press(ws, PAD_B)
  assert.ok(created.every(page => page.width === 0))
})

test('manual pinch, pan and edge swipe stay in the reader and release capture independently', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, canvas, dialog } = await open('manual-gestures')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  tap(canvas, 832, 60)
  await new Promise(resolve => setImmediate(resolve))
  const { stage } = dialog
  const page = () => dialog.fields.output.textContent
  pointer(stage, 'pointerdown', 300, 364)
  pointer(stage, 'pointerdown', 500, 364, 2)
  pointer(stage, 'pointermove', 200, 364)
  pointer(stage, 'pointermove', 600, 364, 2)
  assert.ok(dialog.zoomed)
  assert.equal(stage.sheet?.style.transform, 'translate(0px, 0px) scale(2)')
  pointer(stage, 'pointerup', 200, 364)
  pointer(stage, 'lostpointercapture', 200, 364)
  pointer(stage, 'pointermove', 100, 464, 2)
  pointer(stage, 'pointerup', 100, 464, 2)
  assert.equal(stage.sheet?.style.transform, 'translate(-400px, 100px) scale(2)')
  assert.equal(stage.sheet?.width, 2048)
  t.mock.timers.tick(300)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(stage.sheet && stage.sheet.width >= 3200 && stage.sheet.width <= 4096)
  assert.equal(stage.sheet?.style.transform, 'translate(-400px, 100px) scale(2)')
  assert.equal(page(), '1 / 3')
  pointer(stage, 'pointerdown', 420, 400)
  pointer(stage, 'pointercancel', 300, 400)
  pointer(stage, 'pointerup', 200, 400)
  assert.equal(page(), '1 / 3')
  pointer(stage, 'pointerdown', 420, 400)
  pointer(stage, 'pointerup', 200, 400)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page(), '2 / 3')
  assert.equal(stage.sheet?.style.transform, 'translate(400px, 300px) scale(2)')
  press(ws, PAD_B)
  assert.ok(!dialog.open)
  assert.deepEqual(ws.sent, [])
})

test('A opens the manual on pause, directions and zoom stay inside it, B preserves the temporary point', async t => {
  storage.clear()
  const { window, canvas, dialog } = await open('manual-paused')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing CLV-P-HABVJ')
  await Promise.resolve()
  ws.receive('point CLV-P-HABVJ 87 -')
  ws.receive('menu')
  for (const key of [706, 704, PAD_A]) press(ws, key)
  assert.ok(dialog.open)
  assert.equal(dialog.fields.strong.textContent, 'CLV-P-HABVJ')
  await new Promise(resolve => setImmediate(resolve))
  const page = () => dialog.fields.output.textContent
  assert.equal(page(), '1 / 3')
  press(ws, 704)
  assert.equal(page(), '1 / 3')
  press(ws, 705)
  assert.equal(page(), '2 / 3')
  press(ws, PAD_A)
  assert.ok(dialog.zoomed)
  for (const key of [707, 705, 315, 314]) press(ws, key)
  assert.equal(page(), '2 / 3')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.deepEqual(ws.sent, [])
  press(ws, PAD_B)
  assert.ok(!dialog.open)
  for (const key of [PAD_B, 707, 315]) press(ws, key)
  assert.deepEqual(ws.sent, ['resume famicom CLV-P-HABVJ rgb'])
})

test('an NES reconnect restores the running card and its temporary point can be saved and resumed', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ display: 'av' }))
  const { window, canvas, fades } = await open('nes-point')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  let ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('playing CLV-P-NABVE')
  await Promise.resolve()
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  tap(canvas, 512, 360)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  window.dispatchEvent(new Event('online'))
  ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('point -')
  ws.receive('playing CLV-P-NABVE')
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  assert.deepEqual(ws.queries, ['slots nes CLV-P-NABVE'])
  ws.receive('point CLV-P-NABVE 108 -')
  ws.receive('menu')
  assert.equal(fades.length, 0)
  assert.deepEqual(ws.queries, Array(2).fill('slots nes CLV-P-NABVE'))
  press(ws, 707)
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, [])
  ws.receive('slots CLV-P-NABVE ' + JSON.stringify([firstPoint, null, null, null]))
  press(ws, 705) // Start on position one, move to the empty second position.
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, ['save nes CLV-P-NABVE 1 -'])
  ws.receive('slots CLV-P-NABVE ' + JSON.stringify([firstPoint, newPoint, null, null]))
  ws.receive('point -')
  press(ws, 315)
  assert.equal(ws.sent[1], 'resume nes CLV-P-NABVE 1 abcdef0123456789 av')
})

test('display choices are confirmed per model and only appended to launch and resume', async t => {
  storage.clear()
  storage.set('classic-mini.famicom', JSON.stringify({ code: 'CLV-P-HABVJ', display: 'invalid' }))
  const { window } = await open('display-mode')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  const buttons = (...codes: number[]) => codes.forEach(code => press(ws, code))
  // Merely moving the cursor and backing out must not override Pixel.
  buttons(706, PAD_A, 705, PAD_B, PAD_B, 315)
  assert.equal(ws.sent[0], 'launch famicom CLV-P-HABVJ rgb')
  ws.receive('error unavailable')
  buttons(706, PAD_A, 704, PAD_A)
  assert.equal(saved().display, 'rf')
  buttons(PAD_B, PAD_B, 315)
  assert.equal(ws.sent[1], 'launch famicom CLV-P-HABVJ rf')
  ws.receive('error unavailable')
  ws.receive('off')
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  press(ws, PAD_A)
  assert.equal(ws.sent[2], 'launch nes CLV-P-NAAAE rgb')
  ws.receive('off')
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 108 -')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(ws.queries.at(-1), 'slots famicom CLV-P-HABVJ')
  ws.receive(slots(null, null, null, null))
  buttons(707, PAD_A)
  assert.equal(ws.sent[3], 'save famicom CLV-P-HABVJ 0 -')
  ws.receive(slots(newPoint, null, null, null))
  ws.receive('point -')
  press(ws, 315)
  assert.equal(ws.sent[4], 'resume famicom CLV-P-HABVJ 0 abcdef0123456789 rf')
})

test('a new display choice reaches the floating point without a launch or a save', async t => {
  for (const [model, code, analog, dendy] of [
    ['nes', 'CLV-P-NABVE', 'av'], ['famicom', 'CLV-P-HABVJ', 'rf'], ['famicom', 'CLV-P-HABVJ', 'av', 'dendy'],
  ]) {
    storage.clear()
    if (dendy) storage.set('classic-mini.famicom', JSON.stringify({ display: 'rf', dendyDisplay: 'rgb' }))
    const { window } = await open('floating-display-' + (dendy || model))
    const ws = sockets.at(-1)!
    try {
      ws.receive(model)
      if (dendy) ws.receive('region dendy')
      ws.receive('playing ' + code)
      await Promise.resolve()
      for (const [arrow, target] of [[704, analog], [705, 'rgb']] as const) {
        ws.receive('point ' + code + ' 108 -')
        ws.receive('menu')
        for (const key of [706, PAD_A, arrow, PAD_A, PAD_B, PAD_B, 707, 315]) press(ws, key)
        assert.equal(ws.sent.at(-1), `resume ${model} ${code} ${target}`)
        ws.receive('playing ' + code)
      }
      assert.equal(ws.sent.length, 2)
      if (dendy) assert.equal(saved().display, 'rf')
    } finally {
      window.dispatchEvent(new Event('pagehide'))
    }
  }
})

test('Dendy display taps update only Dendy and resume saved slots in the selected mode', async t => {
  storage.clear()
  const { window, canvas } = await open('dendy-slot-display')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  const settings = { display: 'rf', language: 'ru', toggles: [true, false, false], sort: 1 }
  ws.receive('famicom')
  ws.receive('region dendy')
  ws.receive('settings ' + JSON.stringify({ ...settings, dendyDisplay: 'av' }))
  ws.receive('menu CLV-P-HABVJ')
  await Promise.resolve()
  ws.receive(slots(firstPoint, null, null, null))
  for (const [x, dendyDisplay] of [[832, 'rgb'], [448, 'av']] as const) {
    tap(canvas, 448, 60)
    tap(canvas, x, 360)
    assert.equal(ws.sent.at(-1), 'settings famicom ' + JSON.stringify({ dendyDisplay }))
    ws.receive('settings ok ' + JSON.stringify({ ...settings, dendyDisplay }))
    for (const key of [PAD_B, PAD_B, 707, PAD_A]) press(ws, key)
    assert.equal(ws.sent.at(-1), 'resume famicom CLV-P-HABVJ 0 0123456789abcdef ' + dendyDisplay)
    ws.receive('error resume')
    press(ws, PAD_B)
  }
  assert.equal(ws.sent.length, 4)
})

test('Dendy imports Pixel only after the service advertises it, then launches with the confirmed choice', async () => {
  for (const legacy of [true, false]) {
    storage.clear()
    const options = { display: 'rf', language: 'ja', toggles: [true, false, false], sort: 1 }
    storage.set('classic-mini.famicom', JSON.stringify({ ...options, dendyDisplay: 'rgb', code: 'CLV-P-HABVJ' }))
    const { window } = await open('dendy-import-' + legacy)
    const ws = sockets.at(-1)!
    try {
      ws.receive('famicom')
      ws.receive('region dendy')
      ws.receive('settings -')
      ws.receive('menu')
      await Promise.resolve()
      assert.deepEqual(ws.sent, ['settings-init famicom ' + JSON.stringify(options)])
      ws.receive('settings ok ' + JSON.stringify(legacy ? options : { ...options, dendyDisplay: 'av' }))
      if (legacy) {
        assert.equal(saved().dendyDisplay, 'rgb')
        assert.equal(ws.sent.length, 1)
      } else {
        assert.equal(ws.sent[1], 'settings famicom {"dendyDisplay":"rgb"}')
        ws.receive('settings ok ' + JSON.stringify({ ...options, dendyDisplay: 'rgb' }))
        assert.equal(saved().dendyDisplay, undefined)
      }
      press(ws, 315)
      assert.equal(ws.sent.at(-1), 'launch famicom CLV-P-HABVJ rgb')
    } finally {
      window.dispatchEvent(new Event('pagehide'))
    }
  }
})

test('floating cards and the reset gauge redraw on every refresh, static sprites only once', async t => {
  storage.clear()
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  const { window, canvas, tick } = await open('menu-cadence')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 108 -')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive(slots(null, firstPoint, null, null))
  const frame = () => {
    canvas.sprites.length = 0
    tick(now += 1000 / 60)
    return canvas.sprites
  }
  const moving = (sprite: string) => {
    now += 3500
    for (let i = 0; i < 12; i++) assert.ok(frame().includes(sprite), sprite + ' frame ' + i)
  }
  moving('resume_card_float_home')
  press(ws, 707)
  moving('resume_card_float')
  press(ws, PAD_B)
  press(ws, 706)
  press(ws, 705)
  press(ws, PAD_A)
  now += 500
  assert.ok(frame().includes('cursor_h'))
  // The fake atlas returns an unchanged pointer for the entire test.
  assert.equal(frame().length, 0)
  press(ws, 706)
  ws.receive('key 1 304 1')
  moving('meter_gauge')
  ws.receive('key 1 304 0')
  assert.ok(frame().includes('btn_init_on'))
  assert.ok(!canvas.sprites.includes('meter_gauge'))
  assert.equal(frame().length, 0)
})

test('touch selects either display card directly, with no action in the gap or margins', async t => {
  storage.clear()
  const { window, canvas, tick } = await open('display-touch')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  const mode = () => JSON.parse(storage.get('classic-mini.nes')!).display
  tap(canvas, 448, 60)
  tick(performance.now() + 300)
  tap(canvas, 448, 360)
  assert.equal(mode(), 'av')
  tap(canvas, 640, 360)
  tap(canvas, 110, 475)
  assert.equal(mode(), 'av')
  tap(canvas, 832, 540)
  assert.equal(mode(), 'rgb')
  // A swipe only moves the cursor. The HUD's A button confirms it.
  pointer(canvas, 'pointerdown', 750, 360)
  pointer(canvas, 'pointerup', 550, 360)
  assert.equal(mode(), 'rgb')
  tap(canvas, 1160, 74)
  assert.equal(mode(), 'av')
  tap(canvas, 1085, 74)
  press(ws, PAD_B)
  press(ws, 315)
  assert.deepEqual(ws.sent, ['launch nes CLV-P-NAAAE av'])
})

test('a saved NES analog selection always launches with composite video', async t => {
  storage.clear()
  storage.set('classic-mini.nes', JSON.stringify({ display: 'rf' }))
  const { window } = await open('display-composite')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  for (const previous of ['rf', 'av']) {
    assert.equal(JSON.parse(storage.get('classic-mini.nes')!).display, previous)
    ws.receive('nes')
    ws.receive('menu')
    await Promise.resolve()
    press(ws, 315)
    ws.receive('off')
  }
  assert.deepEqual(ws.sent, Array(2).fill('launch nes CLV-P-NAAAE av'))
})

test('a temporary point restores its game, but START on Home starts a new game', async t => {
  storage.clear()
  const { window, canvas, fades, label, tick } = await open('point-reset')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing -')
  ws.receive('point CLV-P-HABVJ 108 iVBORw0KGgo=')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.equal(canvas.hidden, false)
  assert.equal(fades.length, 1)
  assert.equal(fades[0].cancelled, false)
  assert.deepEqual(saved().history, {})
  assert.deepEqual(ws.queries, ['slots famicom CLV-P-HABVJ'])
  press(ws, 315)
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, ['launch famicom CLV-P-HABVJ rgb'])
  canvas.sprites.length = 0
  tick(performance.now() + 55)
  assert.ok(canvas.sprites.includes('smoke_64'))
  assert.ok(!canvas.sprites.includes('resume_card_float_home'))
  ws.receive(slots(firstPoint, null, null, null))
  ws.receive('error unavailable')
  assert.equal(label.textContent, 'Игра недоступна')
  canvas.sprites.length = 0
  tick(performance.now() + 110)
  assert.ok(canvas.sprites.includes('resume_card_float_home'))
  assert.ok(!canvas.sprites.includes('smoke_64'))
  // An unsuccessful launch leaves the point available for manual saving.
  press(ws, 707)
  press(ws, 705)
  press(ws, PAD_A)
  assert.equal(ws.sent[1], 'save famicom CLV-P-HABVJ 1 -')
  ws.receive('error save')
  assert.equal(label.textContent, 'Не удалось сохранить точку')
  press(ws, PAD_B)
  assert.equal(fades.length, 1)
  press(ws, 315)
  assert.equal(ws.sent[2], 'launch famicom CLV-P-HABVJ rgb')
  ws.receive('launching CLV-P-HABVJ')
  ws.receive('playing CLV-P-HABVJ')
  ws.receive('menu')
  assert.equal(ws.queries.length, 3)
  ws.receive(slots(firstPoint, null, null, null))
  press(ws, 707)
  press(ws, PAD_A)
  assert.equal(ws.sent[3], 'resume famicom CLV-P-HABVJ 0 0123456789abcdef rgb')
})

for (const source of ['home', 'other', 'slots']) {
  test('early point removal preserves all 18 smoke frames from ' + source, async t => {
    storage.clear()
    const { window, canvas, tick, reset } = await open('smoke-' + source)
    Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
    t.after(() => {
      window.dispatchEvent(new Event('pagehide'))
      Reflect.deleteProperty(globalThis, 'matchMedia')
    })
    const ws = sockets.at(-1)!
    ws.receive('famicom')
    ws.receive('point CLV-P-HABVJ 7 -')
    ws.receive('menu')
    await Promise.resolve()
    ws.receive(slots(firstPoint, null, null, null))
    if (source === 'other') press(ws, 705)
    if (source === 'slots') {
      press(ws, 707)
      press(ws, 707)
    }
    const start = Math.ceil(performance.now()) + 1000
    t.mock.method(performance, 'now', () => start)
    press(ws, PAD_A)
    // tablet.py clears the point before announcing the new mode.
    ws.receive('point -')
    ws.receive('launching ' + canvas.name)
    ws.receive('playing ' + canvas.name)
    for (let frame = 0; frame < 18; frame++) {
      canvas.sprites.length = 0
      tick(start + frame * 1000 / 60)
      assert.ok(canvas.sprites.includes(source === 'other' ? 'smoke_32' : 'smoke_64'), 'frame ' + frame)
      assert.ok(reset.hidden)
    }
    canvas.sprites.length = 0
    tick(start + 300)
    assert.ok(!canvas.sprites.some(name => name.startsWith('smoke_')))
    assert.ok(!reset.hidden)
  })
}

test('START continues the floating point, B goes back to its card from another game', async t => {
  storage.clear()
  const { window, canvas, tick } = await open('floating-start')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 7 -')
  ws.receive('menu')
  await Promise.resolve()
  press(ws, 705)
  assert.notEqual(canvas.name, 'CLV-P-HABVJ')
  press(ws, PAD_B)
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  press(ws, 707)
  press(ws, 315)
  assert.deepEqual(ws.sent, ['resume famicom CLV-P-HABVJ rgb'])
  tick(performance.now() + 95)
  assert.ok(!canvas.sprites.includes('smoke_64'))
})

test('delete dialog redraws on every animation frame even after idling at the trash', async t => {
  storage.clear()
  const { window, canvas, tick } = await open('trash-frames')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu CLV-P-HABVJ')
  await Promise.resolve()
  ws.receive(slots(firstPoint, null, null, null))
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  for (const key of [707, 314, 704]) press(ws, key)
  for (const key of [PAD_A, PAD_B]) {
    now += 4000
    tick(now)
    press(ws, key)
    for (let frame = 0; frame < 12; frame++) {
      canvas.sprites.length = 0
      tick(now + frame * 1000 / 60)
      assert.ok(canvas.sprites.includes('icon_exclamation'), 'missing frame ' + frame)
    }
  }
  assert.deepEqual(ws.sent, [])
})

test('lock, swap, and confirm trash by revision without launching the selected game', async t => {
  storage.clear()
  const { window, canvas, tick } = await open('slot-edits')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  const game = 'CLV-P-HABVJ'
  ws.receive('famicom')
  ws.receive('menu ' + game)
  await Promise.resolve()
  ws.receive(slots(firstPoint, newPoint, null, null))
  const buttons = (...codes: number[]) => codes.forEach(code => press(ws, code))
  buttons(707, 707, 707)
  assert.deepEqual(ws.sent, ['lock famicom ' + game + ' 0 ' + firstPoint.id])
  const locked = { ...firstPoint, id: '0000000000000123', locked: true }
  ws.receive(slots(locked, newPoint, null, null))
  ws.receive('edited ' + game + ' lock ' + firstPoint.id)
  buttons(314, 705, PAD_A)
  assert.equal(ws.sent[1], 'move famicom ' + game + ' 0 ' + locked.id + ' 1 ' + newPoint.id)
  const swap = { ...locked, id: '0000000000000456' }
  const other = { ...newPoint, id: '0000000000000789' }
  ws.receive(slots(other, swap, null, null))
  ws.receive('edited ' + game + ' move ' + locked.id)
  buttons(704, 314, 704, PAD_A, PAD_A) // Default is Cancel.
  assert.equal(ws.sent.length, 2)
  pointer(canvas, 'pointerdown', 784, 492)
  buttons(PAD_A)
  let now = Math.ceil(performance.now()) + 300
  t.mock.method(performance, 'now', () => now)
  pointer(canvas, 'pointerup', 784, 492)
  assert.equal(ws.sent.length, 2)
  buttons(705, PAD_A)
  assert.equal(ws.sent[2], 'delete famicom ' + game + ' 0 ' + other.id)
  ws.receive(slots(null, swap, null, null))
  ws.receive('edited ' + game + ' delete ' + other.id)
  for (let frame = 0; frame < 66; frame++) {
    canvas.sprites.length = 0
    tick(now + frame * 1000 / 60)
    if (frame < 12) {
      assert.ok(canvas.sprites.includes('resume_card_float'))
      assert.ok(canvas.sprites.indexOf('trash_open') > canvas.sprites.lastIndexOf('resume_card'))
    } else {
      assert.ok(!canvas.sprites.includes('resume_card_float'))
      assert.ok(canvas.sprites.includes('trash_in'))
    }
  }
  now += 1099
  buttons(PAD_B, 315)
  assert.equal(ws.sent.length, 3)
  now++
  canvas.sprites.length = 0
  tick(now)
  assert.ok(!canvas.sprites.includes('trash_in'))
  press(ws, 315)
  assert.equal(ws.sent[3], 'resume famicom ' + game + ' 1 ' + swap.id + ' rgb')
})

test('a save is visible before acknowledgement but A/START wait for the confirmed revision', async t => {
  storage.clear()
  const { window, canvas, label, tick } = await open('point-touch')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 108 -')
  ws.receive('menu')
  await Promise.resolve()
  tap(canvas, 159, 588)
  ws.receive('slots CLV-P-HAAUJ [null,null,null,null]')
  ws.receive('slots CLV-P-HABVJ [null,null,null]')
  press(ws, PAD_A)
  pointer(canvas, 'pointerdown', 510, 540)
  ws.receive(slots(firstPoint, null, null, null))
  pointer(canvas, 'pointerup', 510, 540)
  assert.deepEqual(ws.sent, [])
  press(ws, PAD_B)
  tap(canvas, 159, 588)
  tap(canvas, 1030, 540)
  const now = performance.now()
  function checkCards(ms: number) {
    canvas.sprites.length = 0
    tick(now + ms)
    assert.equal(canvas.sprites.filter(name => name === 'resume_card_empty').length, 2)
    assert.ok(canvas.sprites.includes('resume_card_active'))
    assert.ok(!canvas.sprites.includes('resume_card_float'))
  }
  checkCards(120)
  checkCards(1000)
  press(ws, PAD_A)
  press(ws, PAD_B)
  press(ws, 315)
  assert.deepEqual(ws.sent, ['save famicom CLV-P-HABVJ 3 -'])
  canvas.sprites.length = 0
  tick(now + 1050)
  assert.ok(!canvas.sprites.includes('resumebg'))
  assert.ok(!canvas.sprites.includes('resume_card_float_home'))
  // The two-game fixture wraps, so each copy of this game has two filled dots.
  const active = canvas.sprites.filter(name => name === 'game_card_active.png').length
  assert.ok(active > 0)
  assert.equal(canvas.sprites.filter(name => name === 'icon_Resume_on_active.png').length, 2 * active)
  press(ws, 707)
  checkCards(1070)
  ws.receive(slots(firstPoint, null, null, newPoint))
  checkCards(1100)
  press(ws, 315)
  assert.equal(ws.sent.length, 1)
  ws.receive('point -')
  checkCards(1200)
  assert.equal(ws.sent.length, 1)
  assert.deepEqual(saved().history, {})
  press(ws, 315)
  assert.equal(ws.sent[1], 'resume famicom CLV-P-HABVJ 3 abcdef0123456789 rgb')
  ws.receive('error resume')
  assert.equal(label.textContent, 'Не удалось продолжить игру')
  press(ws, 705)
  press(ws, PAD_A)
  assert.equal(ws.sent[2], 'resume famicom CLV-P-HABVJ 0 0123456789abcdef rgb')
  ws.receive('error resume')
  tap(canvas, 1030, 540)
  assert.equal(ws.sent[3], 'resume famicom CLV-P-HABVJ 3 abcdef0123456789 rgb')
  ws.receive('error resume')
  press(ws, PAD_B)
  press(ws, 705)
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  assert.equal(ws.queries.at(-1), 'slots famicom CLV-P-HAAUJ')
  ws.receive(slots(firstPoint, null, null, newPoint))
  press(ws, 707)
  press(ws, PAD_A)
  assert.equal(ws.sent.length, 4)
})

test('Back works in the same frame as Save and a late success leaves the carousel alone', async t => {
  for (const back of ['B', 'up', 'tap', 'swipe']) {
    await t.test(back, async t => {
      storage.clear()
      const { window, canvas, tick } = await open('save-back-' + back)
      t.after(() => window.dispatchEvent(new Event('pagehide')))
      const ws = sockets.at(-1)!
      ws.receive('famicom')
      ws.receive('point CLV-P-HABVJ 108 -')
      ws.receive('menu')
      await Promise.resolve()
      ws.receive(slots(null, null, null, null))
      press(ws, 707)
      tick(performance.now() + 300)
      tap(canvas, 510, 540)
      // No paint or acknowledgement between saving and leaving.
      if (back === 'tap') tap(canvas, 600, 240)
      else if (back === 'swipe') {
        pointer(canvas, 'pointerdown', 510, 540)
        pointer(canvas, 'pointerup', 510, 270)
      } else press(ws, back === 'B' ? PAD_B : 706)
      press(ws, 705)
      assert.equal(canvas.name, 'CLV-P-HAAUJ')
      assert.equal(ws.queries.at(-1), 'slots famicom CLV-P-HAAUJ')
      ws.receive('slots CLV-P-HAAUJ [null,null,null,null]')
      ws.receive(slots(null, newPoint, null, null))
      ws.receive('point -')
      canvas.sprites.length = 0
      tick(performance.now() + 900)
      assert.equal(canvas.name, 'CLV-P-HAAUJ')
      assert.ok(!canvas.sprites.includes('resumebg'))
      assert.ok(!canvas.sprites.includes('resume_card_float_mini'))
      assert.deepEqual(ws.sent, ['save famicom CLV-P-HABVJ 1 -'])
      press(ws, PAD_A)
      assert.equal(ws.sent[1], 'launch famicom CLV-P-HAAUJ rgb')
    })
  }
})

test('a failed background save restores the original floating card and target for retry', async t => {
  storage.clear()
  const { window, canvas, tick, label } = await open('save-rollback')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 108 -')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive(slots(firstPoint, null, null, null))
  press(ws, 707)
  tap(canvas, 770, 540)
  press(ws, PAD_B)
  press(ws, 705)
  ws.receive('slots CLV-P-HAAUJ [null,null,null,null]')
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  ws.receive('error save')
  assert.equal(label.textContent, 'Не удалось сохранить точку')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  canvas.sprites.length = 0
  tick(performance.now() + 500)
  assert.ok(canvas.sprites.includes('resume_card_float'))
  assert.ok(canvas.sprites.includes('registration_frame'))
  assert.equal(canvas.sprites.filter(name => name === 'resume_card_empty').length, 3)
  assert.equal(ws.sent.length, 1)
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, Array(2).fill('save famicom CLV-P-HABVJ 2 -'))
  ws.receive(slots(firstPoint, null, newPoint, null))
  ws.receive('point -')
})

test('a reconnect during a background save only reopens an unsaved pause', async t => {
  for (const committed of [false, true]) {
    await t.test(committed ? 'committed' : 'still paused', async t => {
      storage.clear()
      const { window, canvas, tick } = await open('background-reconnect-' + committed)
      t.after(() => window.dispatchEvent(new Event('pagehide')))
      const ws = sockets.at(-1)!
      const point = 'point CLV-P-HABVJ 108 -'
      ws.receive('famicom')
      ws.receive(point)
      ws.receive('menu')
      await Promise.resolve()
      ws.receive(slots(null, null, null, null))
      press(ws, 707)
      tap(canvas, 1030, 540)
      press(ws, PAD_B)
      press(ws, 705)
      window.dispatchEvent(new Event('online'))
      const live = sockets.at(-1)!
      live.receive('famicom')
      live.receive(committed ? 'point -' : point)
      live.receive('menu')
      await Promise.resolve()
      live.receive(slots(null, null, null, committed ? newPoint : null))
      canvas.sprites.length = 0
      tick(performance.now() + 500)
      assert.equal(canvas.name, committed ? 'CLV-P-HAAUJ' : 'CLV-P-HABVJ')
      assert.equal(canvas.sprites.includes('resume_card_float'), !committed)
      assert.equal(canvas.sprites.includes('resumebg'), !committed)
      assert.deepEqual(live.sent, [])
      if (!committed) {
        press(live, PAD_A)
        assert.deepEqual(live.sent, ['save famicom CLV-P-HABVJ 3 -'])
      }
    })
  }
})

test('an occupied position requires an uninterrupted hold by touch or the controller', async t => {
  storage.clear()
  const { window, canvas, tick } = await open('point-hold')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 108 -')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive(slots(null, null, firstPoint, null))
  press(ws, 707)
  tap(canvas, 770, 540)
  pointer(canvas, 'pointerdown', 770, 540)
  tick(performance.now() + 230)
  pointer(canvas, 'pointermove', 700, 540)
  tick(performance.now() + 1200)
  pointer(canvas, 'pointerup', 700, 540)
  assert.deepEqual(ws.sent, [])
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyZ' }))
  window.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyZ', ctrlKey: true }))
  tick(performance.now() + 600)
  assert.deepEqual(ws.sent, [])
  const queries = ws.queries.length
  ws.receive('key 2 304 1')
  tick(performance.now() + 420)
  assert.equal(ws.queries.length, queries + 1)
  assert.deepEqual(ws.sent, [])
  // Delayed key-up must cancel the overwrite before the server replies.
  ws.receive('key 2 304 0')
  ws.receive(slots(null, null, firstPoint, null))
  tick(performance.now() + 500)
  assert.deepEqual(ws.sent, [])
  ws.receive('key 2 304 1')
  ws.receive('key 2 304 1')
  tick(performance.now() + 1050)
  assert.deepEqual(ws.sent, [])
  ws.receive(slots(null, null, firstPoint, null))
  tick(performance.now() + 2050)
  ws.receive('key 2 304 0')
  assert.deepEqual(ws.sent, ['save famicom CLV-P-HABVJ 2 0123456789abcdef'])
  press(ws, PAD_B)
  ws.receive('error save')
  canvas.sprites.length = 0
  tick(performance.now() + 400)
  assert.ok(canvas.sprites.includes('resume_card_float'))
  assert.ok(canvas.sprites.includes('resume_card'))
  pointer(canvas, 'pointerdown', 770, 540)
  tick(performance.now() + 1050)
  ws.receive(slots(null, null, newPoint, null))
  ws.receive('point -')
  pointer(canvas, 'pointerup', 770, 540)
  assert.deepEqual(ws.sent, Array(2).fill('save famicom CLV-P-HABVJ 2 0123456789abcdef'))
  tap(canvas, 770, 540)
  assert.equal(ws.sent[2], 'resume famicom CLV-P-HABVJ 2 abcdef0123456789 rgb')
})

test('point snapshot on reconnection, expired state on power off and invalid duration', async t => {
  storage.clear()
  const { window, canvas, fades } = await open('point-reconnect')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  let ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing -')
  await Promise.resolve()
  window.dispatchEvent(new Event('online'))
  ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 0 -')
  assert.equal(canvas.hidden, true)
  ws.receive('menu')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.deepEqual(ws.queries, ['slots famicom CLV-P-HABVJ'])
  assert.equal(fades.length, 0)
  press(ws, 705)
  window.dispatchEvent(new Event('online'))
  ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ 0 -')
  ws.receive('menu')
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  assert.deepEqual(ws.queries, ['slots famicom CLV-P-HAAUJ'])
  assert.equal(fades.length, 0)
  press(ws, 704)
  ws.receive('stopping')
  ws.receive('off')
  ws.receive('famicom')
  ws.receive('point CLV-P-HABVJ -1 -')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive(slots(null, null, null, null))
  press(ws, 707)
  press(ws, PAD_A)
  press(ws, PAD_B)
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, ['launch famicom CLV-P-HABVJ rgb'])
})

test('suspend errors leave a running core in control and keep the tablet usable', async t => {
  storage.clear()
  const { window, canvas, fades, label } = await open('point-error')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('playing CLV-P-HABVJ')
  await Promise.resolve()
  ws.receive('error slots')
  assert.equal(label.textContent, 'Нет свободного служебного слота MiSTer')
  assert.equal(label.hidden, false)
  ws.receive('error full')
  assert.equal(label.textContent, 'Нет свободного служебного слота MiSTer')
  ws.receive('error suspend')
  assert.equal(label.textContent, 'Не удалось создать временную точку')
  assert.equal(label.hidden, false)
  assert.equal(canvas.hidden, false)
  assert.equal(fades.length, 0)
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, [])
  ws.receive('menu')
  assert.equal(label.hidden, true)
  assert.equal(canvas.hidden, false)
  ws.receive('error full')
  assert.equal(label.textContent, 'Нет свободного служебного слота MiSTer')
  ws.receive('error slots')
  assert.equal(label.textContent, 'Не удалось загрузить сохранения')
  press(ws, 707)
  assert.deepEqual(ws.queries, Array(3).fill('slots famicom CLV-P-HABVJ'))
  ws.receive(slots(null, firstPoint, null, null))
  press(ws, PAD_A)
  assert.deepEqual(ws.sent, ['resume famicom CLV-P-HABVJ 1 0123456789abcdef rgb'])
  ws.receive('launching CLV-P-HABVJ')
  ws.receive('error slots')
  assert.equal(label.textContent, 'Нет свободного служебного слота MiSTer')
  assert.equal(canvas.hidden, false)
})

test('model change requires fresh server status and isolates history per console', async t => {
  storage.clear()
  const { canvas, window } = await open('swap')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive('key 1 705 1')
  ws.receive('off')
  assert.equal(canvas.hidden, true)
  ws.receive('nes')
  await Promise.resolve()
  ws.receive('key 1 304 1')
  assert.deepEqual(ws.sent, [])
  ws.receive('menu')
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.name, 'CLV-P-NAAAE')
  ws.receive('key 1 315 1')
  assert.deepEqual(ws.sent, ['launch nes CLV-P-NAAAE rgb'])
  ws.receive('launching CLV-P-NAAAE')
  ws.receive('playing CLV-P-NAAAE')
  assert.equal(saved().code, 'CLV-P-HABVJ')
  assert.deepEqual(saved().history, {})
  const nes = JSON.parse(storage.get('classic-mini.nes')!)
  assert.equal(nes.history['CLV-P-NAAAE'].playCount, 1)
})

test('preview never creates a WebSocket, including on launch or reconnect', async () => {
  const count = sockets.length
  const { canvas, window } = await open('?preview=famicom')
  assert.equal(canvas.hidden, false)
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Enter' }))
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(sockets.length, count)
})

test('a preview wakes on the game launched after Reset, even with another game in the URL', async t => {
  storage.clear()
  const count = sockets.length
  const { canvas, window, reset } = await open('?preview=famicom&playing=1&game=CLV-P-HAAUJ&test=wake')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  assert.equal(canvas.name, 'CLV-P-HAAUJ')
  reset.click()
  for (const code of ['ArrowRight', 'Enter']) {
    window.dispatchEvent(Object.assign(new Event('keydown'), { code }))
    window.dispatchEvent(Object.assign(new Event('keyup'), { code }))
  }
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.ok(!reset.hidden)
  window.dispatchEvent(new Event('online'))
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  assert.ok(!reset.hidden)
  assert.equal(sockets.length, count)
})

test('idle menu consumes the entire wake gesture and never sends an automatic launch', async t => {
  storage.clear()
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const { window, canvas, tick, label, standby } = await open('idle-wallpaper')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  const initial = canvas.name
  let home = canvas.sprites.includes('caption_title.png')
  function advance(ms: number) {
    canvas.sprites.length = 0
    tick(now += ms)
    if (canvas.sprites.length) home = canvas.sprites.includes('caption_title.png')
    return home
  }
  ws.receive('key 1 305 1')
  advance(61_000)
  ws.receive('key 1 305 0')
  assert.ok(advance(59_999))
  advance(1)
  assert.equal(advance(800), false)
  assert.ok(canvas.sprites.includes('menubar_U'))
  assert.equal(advance(6_000), false)
  pointer(canvas, 'pointerdown', 256, 360)
  assert.ok(advance(801))
  pointer(canvas, 'pointerup', 256, 360)
  assert.equal(canvas.name, initial)
  advance(60_000)
  assert.equal(advance(801), false)
  press(ws, PAD_A)
  assert.ok(advance(801))
  assert.deepEqual(ws.sent, [])
  press(ws, 705)
  assert.notEqual(canvas.name, initial)
  advance(60_000)
  assert.equal(advance(801), false)
  ws.receive('off')
  assert.equal(canvas.hidden, true)
  assert.equal(standby.hidden, false)
  assert.equal(label.textContent, 'консоль выключена')
})

test('shutdown displays the system image until USB detaches and blocks launches', async t => {
  const { window, canvas, label, fades } = await open('power-cycle')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  ws.receive('stopping')
  ws.receive('menu')
  assert.equal(canvas.hidden, true)
  assert.equal(label.hidden, false)
  assert.equal(label.image?.src, '/classic-mini/mini/shutdown.png')
  assert.equal(label.image?.alt, 'SHUTTING DOWN...')
  ws.receive('key 2 315 1')
  ws.receive('off')
  assert.equal(label.textContent, 'консоль выключена')
  ws.receive('connecting')
  ws.receive('menu')
  ws.receive('key 1 304 1')
  assert.equal(label.hidden, false)
  assert.equal(label.textContent, 'консоль выключена')
  assert.equal(fades.length, 1)
  assert.equal(canvas.hidden, true)
  assert.deepEqual(ws.sent, [])
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(canvas.hidden, false)
  assert.equal(label.hidden, true)
  assert.equal(fades.length, 2)
})

test('joining gameplay keeps the canvas and Reset hidden until the entire menu is ready', async t => {
  const { window, canvas, label, reset } = await open('menu-join-wait')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const { attempts } = await import('../web/src/menu/art.ts')
  const loading = Promise.withResolvers<void>()
  attempts.push(loading.promise)
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('playing CLV-P-NABVE')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(canvas.hidden && reset.hidden && !label.hidden && label.textContent)
  assert.equal(canvas.sprites.length, 0)
  loading.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!canvas.hidden && !reset.hidden && label.hidden)
  assert.ok(canvas.sprites.includes('caption_title.png'))
  ws.receive('menu')
  assert.ok(!canvas.hidden && reset.hidden && label.hidden)
})

test('a failed catalogue retries without waiting for another mode packet', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'error', () => {})
  const { window, canvas, label, blackout } = await open('menu-retry')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const { attempts } = await import('../web/src/menu/art.ts')
  const failed = Promise.withResolvers<void>()
  attempts.push(failed.promise)
  const ws = sockets.at(-1)!
  ws.receive('off')
  ws.receive('nes')
  ws.receive('region eu')
  ws.receive('menu')
  assert.ok(canvas.hidden && !label.hidden && label.textContent)
  failed.reject(Error('503'))
  await new Promise(resolve => setImmediate(resolve))
  assert.match(label.textContent, /Повторяем/)
  ws.receive('nes')
  ws.receive('key 1 705 1')
  ws.receive('key 1 705 0')
  t.mock.timers.tick(1500)
  await Promise.resolve()
  assert.ok(!canvas.hidden && label.hidden)
  assert.equal(blackout.style.opacity, '')
  assert.ok(ws.queries.length)
  const first = canvas.name
  press(ws, 705)
  assert.notEqual(canvas.name, first)
})

test('model heartbeats without a mode trigger a fresh handshake', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, canvas, label } = await open('menu-handshake')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  await Promise.resolve()
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(2000)
    ws.receive('nes')
    assert.ok(!label.hidden && label.textContent)
  }
  t.mock.timers.tick(500)
  assert.equal(ws.readyState, 3)
  t.mock.timers.tick(1500)
  const fresh = sockets.at(-1)!
  assert.notEqual(fresh, ws)
  fresh.receive('nes')
  fresh.receive('menu')
  await Promise.resolve()
  assert.ok(label.hidden && !canvas.hidden)
})

test('socket error followed by close reconnects once and ignores the old session', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, canvas, label } = await open('connection-loss')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const before = sockets.length
  const old = sockets.at(-1)!
  old.receive('nes')
  old.receive('menu')
  await Promise.resolve()
  old.onerror()
  old.onclose()
  assert.equal(old.readyState, 3)
  assert.equal(label.textContent, 'нет связи с MiSTer')
  t.mock.timers.tick(1500)
  assert.equal(sockets.length, before + 1)
  const fresh = sockets.at(-1)!
  fresh.receive('famicom')
  fresh.receive('menu')
  await Promise.resolve()
  old.receive('off')
  old.onerror()
  t.mock.timers.tick(1500)
  assert.equal(sockets.length, before + 1)
  assert.equal(canvas.hidden, false)
  assert.equal(label.dataset.state, 'famicom')
})

test('a failed send returns to the menu and clears the request timeout', async t => {
  storage.clear()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, label, reset } = await open('failed-send')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  t.mock.method(ws, 'send', () => { throw Error('socket closed') }, { times: 1 })
  press(ws, PAD_A)
  assert.equal(label.textContent, 'Не удалось запустить игру')
  assert.equal(label.dataset.error, '')
  t.mock.timers.tick(2000)
  assert.equal(label.dataset.error, undefined)
  assert.ok(label.hidden)
  ws.receive('nes')
  t.mock.timers.tick(6000)
  assert.ok(label.hidden)
  press(ws, PAD_A)
  assert.equal(ws.sent.length, 1)
  ws.receive('playing CLV-P-NAAAE')
  assert.ok(!reset.hidden)
})

test('a stale load cannot replace a newer session of the same model', async t => {
  const { window, canvas, label } = await open('menu-race')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const { attempts } = await import('../web/src/menu/art.ts')
  const stale = Promise.withResolvers<void>()
  attempts.push(stale.promise)
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('off')
  ws.receive('famicom')
  await Promise.resolve()
  assert.ok(canvas.hidden && !label.hidden && label.textContent)
  ws.receive('menu')
  stale.reject(Error('Disconnected'))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(label.hidden && !canvas.hidden)
})

test('silent startup fades immediately and only repeats on a power cycle or model change', async t => {
  const { window, fades, canvas } = await open('startup')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  let ws = sockets.at(-1)!
  ws.receive('famicom')
  await Promise.resolve()
  assert.equal(fades.length, 0)
  ws.receive('menu')
  assert.equal(fades[0].delay, 0)
  assert.equal(fades[0].duration, 300)
  const first = canvas.name
  ws.receive('key 2 705 1')
  assert.equal(fades[0].cancelled, true)
  assert.equal(canvas.style.opacity, '')
  assert.notEqual(canvas.name, first)
  ws.receive('key 2 705 0')
  ws.receive('famicom')
  ws.receive('menu')
  window.dispatchEvent(new Event('online'))
  ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('menu')
  assert.equal(fades.length, 1)
  ws.receive('off')
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(fades.length, 2)
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(fades.length, 3)
})

test('joining a launch shows the running game without repeating the startup fade on RESET', async t => {
  storage.clear()
  const { window, canvas, fades, blackout } = await open('return-fade')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('famicom')
  ws.receive('launching CLV-P-HABVJ')
  await Promise.resolve()
  assert.equal(canvas.hidden, true)
  ws.receive('playing CLV-P-HABVJ')
  assert.equal(fades.length, 0)
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.style.opacity, '')
  assert.equal(canvas.name, 'CLV-P-HABVJ')
  ws.receive('menu CLV-P-HABVJ')
  ws.receive('famicom')
  ws.receive('menu')
  assert.equal(fades.length, 0)
  assert.equal(canvas.hidden, false)
  assert.equal(canvas.style.opacity, '')
  ws.receive('off')
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(fades.length, 1)
  assert.equal(canvas.hidden, false)
  assert.equal(blackout.style.opacity, '1')
  ws.receive('off')
  assert.equal(canvas.hidden, true)
  assert.equal(fades[0].cancelled, true)
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(fades.length, 2)
  fades[0].onfinish!()
  assert.equal(blackout.style.opacity, '1')
  fades[1].onfinish!()
  assert.equal(blackout.style.opacity, '')
  assert.equal(canvas.hidden, false)
})

test('only a distinct tap on a selected cover launches, even after a drag back or a cancelled contact', async t => {
  storage.clear()
  const { canvas, window } = await open('touch-launch')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  pointer(canvas, 'pointerdown', 256, 360)
  pointer(canvas, 'pointermove', 512, 360)
  pointer(canvas, 'pointerup', 256, 360)
  pointer(canvas, 'pointerdown', 256, 360)
  pointer(canvas, 'pointercancel', 256, 360)
  pointer(canvas, 'pointerup', 256, 360)
  tap(canvas, 512, 360)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  tap(canvas, 660, 550)
  assert.deepEqual(ws.sent, [])
  pointer(canvas, 'pointerdown', 512, 360)
  pointer(canvas, 'lostpointercapture', 256, 360, 2)
  pointer(canvas, 'pointercancel', 256, 360, 2)
  pointer(canvas, 'pointerup', 512, 360)
  assert.deepEqual(ws.sent, ['launch nes CLV-P-NABVE rgb'])
})

test('carousel requests slots once at rest, and a tap brakes without launching', async t => {
  storage.clear()
  const { canvas, window, tick } = await open('touch-glide')
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  function flick() {
    pointer(canvas, 'pointerdown', 768, 360, 1, now)
    pointer(canvas, 'pointermove', 512, 360, 1, now += 80)
    pointer(canvas, 'pointerup', 512, 360, 1, now)
    pointer(canvas, 'lostpointercapture', 512, 360)
  }
  flick()
  tick(now += 100)
  assert.deepEqual(ws.queries, ['slots nes CLV-P-NAAAE'])
  tick(now += 600)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  assert.deepEqual(ws.queries, ['slots nes CLV-P-NAAAE', 'slots nes CLV-P-NABVE'])
  flick()
  tap(canvas, 512, 360)
  tick(now += 700)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  assert.equal(ws.queries.length, 2)
  assert.deepEqual(ws.sent, [])
})

test('a controller takes over a drag or glide immediately and keeps native repeat timing', async t => {
  storage.clear()
  const { canvas, window, tick } = await open('touch-controller')
  const ws = sockets.at(-1)!
  ws.receive('nes')
  ws.receive('menu')
  await Promise.resolve()
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    Reflect.deleteProperty(globalThis, 'matchMedia')
  })
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  pointer(canvas, 'pointerdown', 768, 360, 1, now)
  pointer(canvas, 'pointermove', 512, 360, 1, now += 80)
  ws.receive('key 1 705 1')
  pointer(canvas, 'pointerup', 256, 360)
  assert.equal(canvas.name, 'CLV-P-NAAAE')
  tick(now += 240)
  assert.equal(canvas.name, 'CLV-P-NAAAE')
  tick(now += 1)
  assert.equal(canvas.name, 'CLV-P-NABVE')
  ws.receive('key 1 705 0')
  tick(now += 500)
  pointer(canvas, 'pointerdown', 768, 360, 1, now)
  pointer(canvas, 'pointerup', 512, 360, 1, now += 80)
  press(ws, PAD_A)
  tick(now += 700)
  assert.deepEqual(ws.sent, ['launch nes CLV-P-NAAAE rgb'])
})

for (const [width, height] of [[1280, 480], [1180, 820], [1024, 768], [768, 1024], [844, 390]]) {
  test(`touch follows the visible menu at ${width} × ${height} and cancels across resize`, async t => {
    storage.clear()
    const { canvas, window } = await open('touch-' + width)
    t.after(() => window.dispatchEvent(new Event('pagehide')))
    const ws = sockets.at(-1)!
    ws.receive('famicom')
    ws.receive('menu')
    await Promise.resolve()
    const first = canvas.name
    canvas.resize(width, height)
    const scale = canvas.rect.width / 1280
    const x = canvas.rect.left + 512 * scale
    pointer(canvas, 'pointerdown', x, height / 2)
    window.dispatchEvent(new Event('resize'))
    pointer(canvas, 'pointerup', x, height / 2)
    assert.equal(canvas.name, first)
    tap(canvas, x, height / 2)
    assert.notEqual(canvas.name, first)
    pointer(canvas, 'pointerdown', x, height / 2)
    pointer(canvas, 'pointerup', x + scale * 80, height / 2)
    assert.equal(canvas.name, first)
    assert.deepEqual(ws.sent, [])
  })
}

test('standby sound and menu playback across power cycles and Reset', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const active = new Set<object>()
  const starts: { when: number, loop: boolean, name: string }[] = []
  let context!: AudioContext
  let silentFrames = 0
  class AudioContext {
    state = 'running'
    onstatechange?: () => void
    constructor() { context = this }
    async close() {
      this.state = 'closed'
      active.clear()
      this.onstatechange?.()
    }
    async resume() {
      await Promise.resolve()
      this.state = 'running'
      this.onstatechange?.()
    }
    currentTime = 23
    sampleRate = 44100
    createBuffer() { return { name: 'silence' } }
    decodeAudioData(name: string) { return { name, duration: name === 'boot' ? 87826 / 44100 : 1 } }
    createBufferSource() {
      return {
        loop: false,
        buffer: { name: '' },
        connect() {},
        start(when: number) {
          if (this.buffer.name === 'silence') { silentFrames++; return }
          active.add(this)
          starts.push({ when, loop: this.loop, name: this.buffer.name })
        },
        stop() { active.delete(this) },
      }
    }
  }
  const originalFetch = globalThis.fetch
  const session = { type: 'auto' }
  Object.assign(navigator, { audioSession: session })
  t.after(() => Reflect.deleteProperty(navigator, 'audioSession'))
  const requests = new Map<string, number>()
  let finishHome!: () => void
  const homeReady = new Promise<void>(resolve => { finishHome = resolve })
  Object.assign(globalThis, {
    AudioContext,
    fetch: async (url: string) => {
      const name = url.split('/').pop()!.split('.')[0]
      requests.set(name, (requests.get(name) ?? 0) + 1)
      if (name === 'home' && requests.get(name) === 1) return { ok: false, status: 503 }
      if (name === 'home') await homeReady
      return { ok: true, arrayBuffer: () => name }
    },
  })
  t.after(() => {
    globalThis.fetch = originalFetch
    Reflect.deleteProperty(globalThis, 'AudioContext')
  })
  const { window, fades, canvas, tick, standby, speaker } = await open('audio')
  t.after(() => window.dispatchEvent(new Event('pagehide')))
  await t.test('touch before Wi-Fi connects retries the missing track without duplicating loads', async t => {
    const warning = t.mock.method(console, 'warn', () => {})
    window.dispatchEvent(new Event('touchend'))
    assert.equal(silentFrames, 1)
    assert.equal(session.type, 'playback')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(warning.mock.calls.length, 1)
    assert.equal(requests.get('home'), 1)
    assert.equal(starts.length, 0)
  })
  const ws = sockets.at(-1)!
  ws.receive('off')
  assert.equal(standby.hidden, false)
  assert.equal(speaker.dataset.ready, 'true')
  ws.receive('connecting')
  assert.equal(requests.get('home'), 2)
  assert.equal(requests.get('boot'), 1)
  assert.equal(requests.get('cursor'), 1)
  assert.equal(standby.hidden, false)
  ws.receive('menu')
  assert.equal(active.size, 0)
  assert.equal(fades.length, 0)
  ws.receive('famicom')
  assert.equal(standby.hidden, true)
  // No touch is necessary when the browser already permits audio.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(active.size, 0)
  ws.receive('menu')
  await Promise.resolve()
  assert.deepEqual(starts, [{ name: 'boot', when: 23.02, loop: false }])
  assert.equal(fades[0].delay, (starts[0].when - 23) * 1000)
  assert.equal(fades[0].duration, 300)
  finishHome()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(starts, [
    { name: 'boot', when: 23.02, loop: false },
    { name: 'home', when: 23.02 + 87826 / 44100, loop: true },
  ])
  assert.equal(fades.length, 1)
  window.dispatchEvent(new Event('pointerdown'))
  ws.receive('famicom')
  ws.receive('menu')
  assert.equal(active.size, 2)
  assert.equal(starts.length, 2)
  const first = canvas.name
  ws.receive('key 1 705 1')
  assert.equal(fades[0].cancelled, true)
  assert.notEqual(canvas.name, first)
  assert.equal(active.size, 3)
  ws.receive('stopping')
  assert.equal(standby.hidden, true)
  assert.equal(active.size, 0)
  ws.receive('off')
  assert.equal(active.size, 0)
  ws.receive('famicom')
  ws.receive('menu')
  await Promise.resolve()
  assert.equal(active.size, 2)
  assert.equal(fades[1].delay, (starts[3].when - 23) * 1000)
  ws.receive('playing -')
  assert.equal(active.size, 0)
  assert.equal(fades[1].cancelled, true)
  assert.equal(canvas.hidden, false)
  tap(canvas, 448, 60)
  tap(canvas, 448, 360)
  assert.equal(active.size, 0)
  ws.receive('menu')
  assert.equal(fades.length, 2)
  assert.equal(active.size, 2)
  press(ws, 705)
  assert.equal(active.size, 3)
  assert.deepEqual(starts.map(s => s.name), ['boot', 'home', 'cursor', 'boot', 'home', 'boot', 'home', 'cursor'])

  const [startup] = fades.splice(0)
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) })
  t.after(() => Reflect.deleteProperty(globalThis, 'matchMedia'))
  const code = canvas.name
  // (201.4 + 100) - 201.4 falls just short of 100 in floating point.
  const now = 201.4
  t.mock.method(performance, 'now', () => now)
  press(ws, PAD_A)
  ws.receive('launching ' + code)
  tick(now + 99)
  assert.ok(active.size > 0)
  tick(now + 100)
  assert.equal(active.size, 0)
  assert.equal(fades.length, 0)
  ws.receive('playing ' + code)
  assert.equal(fades[0].duration, startup.duration)
  assert.equal(fades[0].delay, 0)
  ws.receive('point ' + code + ' 10 -')
  ws.receive('menu')
  assert.equal(fades[1].duration, 100)
  assert.equal(active.size, 0)
  fades[1].onfinish!()
  assert.equal(fades[2].duration, startup.duration)
  assert.equal(fades[2].delay, startup.delay)
  assert.equal(fades[2].easing, 'linear')
  assert.deepEqual(starts.slice(-2), starts.slice(0, 2))
  const played = starts.length
  ws.receive('menu')
  assert.equal(starts.length, played)
  window.dispatchEvent(new Event('online'))
  sockets.at(-1)!.receive('famicom')
  sockets.at(-1)!.receive('menu')
  assert.deepEqual(starts.slice(played).map(s => s.name), ['home'])

  await t.test('return from sleep retries after a failed tap without replaying the intro', async child => {
    const before = starts.length
    const resume = child.mock.method(context, 'resume', async () => { throw Error('busy') })
    Object.assign(document, { hidden: true })
    document.dispatchEvent(new Event('visibilitychange'))
    context.state = 'interrupted'
    context.onstatechange!()
    t.mock.timers.tick(5000)
    assert.equal(resume.mock.calls.length, 0)
    assert.equal(active.size, 0)

    Object.assign(document, { hidden: false })
    document.dispatchEvent(new Event('visibilitychange'))
    const live = sockets.at(-1)!
    live.receive('famicom')
    live.receive('menu')
    await Promise.resolve()
    assert.ok(resume.mock.calls.length > 0)
    window.dispatchEvent(new Event('touchend'))
    await Promise.resolve()
    assert.equal(active.size, 0)
    resume.mock.restore()
    t.mock.timers.tick(500)
    await Promise.resolve()
    assert.deepEqual(starts.slice(before).map(s => s.name), ['home'])
    assert.equal(active.size, 1)
  })

  await t.test('focus and pageshow immediately recover a suspension missed by statechange', async () => {
    const before = starts.length
    for (const event of ['focus', 'pageshow']) {
      context.state = 'suspended'
      window.dispatchEvent(new Event(event))
      await Promise.resolve()
      assert.equal(context.state, 'running')
    }
    assert.equal(starts.length, before)
  })

  await t.test('a stuck render clock is replaced without downloading or layering music', async () => {
    const frozen = context
    const before = starts.length
    for (let i = 0; i < 4; i++) {
      context.currentTime += 0.5
      t.mock.timers.tick(500)
    }
    assert.equal(context, frozen)
    t.mock.timers.tick(1500)
    assert.notEqual(context, frozen)
    assert.equal(frozen.state, 'closed')
    assert.deepEqual(starts.slice(before).map(s => s.name), ['home'])
    assert.equal(active.size, 1)
    assert.equal(requests.get('home'), 2)
  })

  await t.test('a pending automatic resume does not swallow the next gesture', async child => {
    const before = starts.length
    const resume = child.mock.method(context, 'resume', () => new Promise(() => {}), { times: 1 })
    context.state = 'suspended'
    context.onstatechange!()
    t.mock.timers.tick(1000)
    assert.equal(resume.mock.calls.length, 1)
    window.dispatchEvent(new Event('pointerup'))
    await Promise.resolve()
    assert.equal(context.state, 'running')
    assert.equal(starts.length, before)
  })

  await t.test('a hung resume after a tap cannot keep the menu silent or start a late duplicate', async child => {
    const stuck = context
    const before = starts.length
    const pending = Promise.withResolvers<void>()
    const resume = child.mock.method(stuck, 'resume', () => pending.promise)
    stuck.state = 'interrupted'
    window.dispatchEvent(new Event('touchend'))
    t.mock.timers.tick(3000)
    assert.equal(resume.mock.calls.length, 1)
    assert.equal(stuck.state, 'closed')
    assert.notEqual(context, stuck)
    pending.resolve()
    await Promise.resolve()
    assert.deepEqual(starts.slice(before).map(s => s.name), ['home'])
    assert.equal(active.size, 1)
  })

  await t.test('a touch restores interrupted tablet audio without starting a second loop', async () => {
    const count = starts.length
    const frames = silentFrames
    context.state = 'interrupted'
    context.onstatechange!()
    window.dispatchEvent(new Event('touchend'))
    assert.equal(silentFrames, frames + 1)
    await Promise.resolve()
    assert.equal(context.state, 'running')
    assert.equal(starts.length, count)
    assert.equal(requests.get('home'), 2)
  })

  await t.test('the standby speaker only unlocks audio, even after repeated taps', async child => {
    const live = sockets.at(-1)!
    live.receive('off')
    const before = starts.length
    // Autoplay stays blocked until a real click makes a fresh request.
    child.mock.method(context, 'resume', () => new Promise(() => {}), { times: 1 })
    context.state = 'suspended'
    context.onstatechange!()
    assert.equal(speaker.dataset.ready, 'false')
    assert.equal(speaker.ariaLabel, 'Включить звук меню')
    speaker.click()
    await Promise.resolve()
    assert.equal(speaker.dataset.ready, 'true')
    speaker.click()
    assert.equal(speaker.dataset.ready, 'true')
    assert.equal(speaker.ariaLabel, 'Звук меню включён')
    assert.equal(active.size, 0)

    // A second click must leave automatic recovery armed in standby.
    context.state = 'interrupted'
    t.mock.timers.tick(500)
    await Promise.resolve()
    assert.equal(context.state, 'running')
    assert.equal(speaker.dataset.ready, 'true')
    assert.equal(starts.length, before)
    live.receive('famicom')
    live.receive('menu')
    await Promise.resolve()
    assert.deepEqual(starts.slice(before).map(s => s.name), ['boot', 'home'])
    press(live, 705)
    assert.equal(starts.at(-1)?.name, 'cursor')
    live.receive('off')
    assert.equal(active.size, 0)
    assert.equal(speaker.dataset.ready, 'true')
    live.receive('famicom')
    live.receive('menu')
    await Promise.resolve()
    assert.deepEqual(starts.slice(before).map(s => s.name), ['boot', 'home', 'cursor', 'boot', 'home'])
  })

  await t.test('save clicks once on dispatch, including after a verified overwrite hold', () => {
    const live = sockets.at(-1)!
    for (const overwrite of [false, true]) {
      live.receive('point CLV-P-HABVJ 108 -')
      const current = slots(overwrite ? firstPoint : null, null, null, null)
      live.receive(current)
      press(live, 707)
      if (overwrite) {
        live.receive('key 1 304 1')
        assert.equal(starts.at(-1)?.name, 'push')
        tick(now + 420)
        assert.equal(starts.at(-1)?.name, 'push')
        live.receive(current)
      }
      const before = starts.length
      if (overwrite) {
        tick(now + 450)
        live.receive('key 1 304 0')
      } else press(live, PAD_A)
      assert.equal(live.sent.at(-1), 'save famicom CLV-P-HABVJ 0 ' + (overwrite ? firstPoint.id : '-'))
      assert.deepEqual(starts.slice(before), [{ name: 'click', when: context.currentTime, loop: false }])
      tick(now + 1700)
      live.receive(slots(newPoint, null, null, null))
      live.receive('point -')
      assert.equal(starts.length, before + 1)
    }
  })
})
