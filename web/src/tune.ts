import { gameCode } from './protocol.ts'

// Hide the temporary panel after calibration without changing the saved profile.
const SHOW_DENDY_TUNING = true
const labels = ['Красный', 'Зелёный', 'Синий', 'Яркость', 'Насыщенность']

function parseTune(message: string, game: string) {
  const [, code, pid, ...values] = message.split(' ')
  if (code !== game || !gameCode.test(code) || !/^[1-9][0-9]*$/.test(pid) ||
      values.length !== 5 || values.some(v => !/^(?:[0-7]|-[1-8])$/.test(v))) return
  return { code, pid, values: values.map(Number) }
}

// Calibration is only advertised by a running Junior AV session. Never replay
// requests across a game change, a new Main process or a socket reconnect.
export function bindDendyTune(reset: HTMLButtonElement, send: (message: string) => boolean, prepare: () => void) {
  const open = document.querySelector<HTMLButtonElement>('#tune')!
  const panel = document.querySelector<HTMLDialogElement>('#tune-panel')!
  const clearAll = panel.querySelector<HTMLButtonElement>('#tune-zero')!
  const close = panel.querySelector<HTMLButtonElement>('#tune-close')!
  const alert = panel.querySelector<HTMLElement>('[role="alert"]')!
  const rows = Array.from(panel.querySelectorAll('.tune-row'), row => ({
    label: row.querySelector('label')!,
    buttons: row.querySelectorAll('button'),
    output: row.querySelector('output')!,
  }))
  let confirmed: ReturnType<typeof parseTune>
  let values: number[] = []
  let pending: string | undefined
  let timeout: number | undefined
  let repeat: number | undefined
  let pointer: number | undefined

  function stop() {
    window.clearTimeout(repeat)
    pointer = undefined
  }

  function clear() {
    stop()
    window.clearTimeout(timeout)
    confirmed = pending = undefined
    open.hidden = true
    alert.textContent = ''
    if (panel.open) panel.close()
  }

  function paint() {
    clearAll.disabled = !values.some(Boolean)
    rows.forEach(({ output, buttons }, i) => {
      const value = values[i]
      output.value = value > 0 ? '+' + value : String(value)
      buttons[0].disabled = value <= -8
      buttons[1].disabled = value >= 7
    })
  }

  function failed() {
    if (!confirmed || !pending) return
    stop()
    window.clearTimeout(timeout)
    pending = undefined
    values = confirmed.values.slice()
    alert.textContent = 'Не удалось применить настройки'
    paint()
  }

  function flush() {
    if (!confirmed || pending || values.every((v, i) => v === confirmed!.values[i])) return
    pending = `dendy-tune ${confirmed.code} ${confirmed.pid} ${values.join(' ')}`
    timeout = window.setTimeout(failed, 6000)
    if (!send(pending)) failed()
  }

  function receive(message: string, game: string) {
    if (!SHOW_DENDY_TUNING) return
    if (message === 'dendy-tune -') return clear()
    if (message === 'dendy-tune-failed') return failed()
    const next = parseTune(message, game)
    if (!next) return
    if (confirmed?.pid !== next.pid || confirmed.code !== next.code) clear()
    confirmed = next
    if (pending) {
      // Ignore other clients' snapshots until our own change is confirmed.
      if (message !== pending) return
      window.clearTimeout(timeout)
      pending = undefined
      flush()
    } else {
      values = next.values.slice()
      paint()
    }
    open.hidden = false
  }

  function step(index: number, direction: number) {
    if (!confirmed || !panel.open || document.hidden) return
    const next = values[index] + direction
    if (next < -8 || next > 7) return
    values[index] = next
    alert.textContent = ''
    paint()
    flush()
  }

  rows.forEach(({ buttons }, index) => buttons.forEach((button, side) => {
    const adjust = () => step(index, side ? 1 : -1)
    function tick() {
      if (pointer === undefined || button.disabled) return stop()
      adjust()
      if (button.disabled) stop()
      else if (pointer !== undefined) repeat = window.setTimeout(tick, 130)
    }
    button.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || pointer !== undefined || button.disabled) return
      event.preventDefault()
      button.setPointerCapture(event.pointerId)
      pointer = event.pointerId
      adjust()
      if (button.disabled) stop()
      else if (pointer !== undefined) repeat = window.setTimeout(tick, 400)
    })
    button.addEventListener('pointermove', event => {
      if (event.pointerId !== pointer) return
      const { left, right, top, bottom } = button.getBoundingClientRect()
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) stop()
    })
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      button.addEventListener(type, event => { if (pointer === event.pointerId) stop() })
    }
    // A keyboard or accessibility click has no corresponding pointerdown.
    button.addEventListener('click', event => { if (!event.detail) adjust() })
  }))

  // This temporary panel stays in Russian even on the Japanese Mini.
  open.lang = panel.lang = 'ru'
  open.textContent = 'Отладка'
  panel.querySelector('#tune-title')!.textContent = 'Отладка · Dendy AV'
  clearAll.textContent = 'Сбросить'
  close.textContent = 'Готово'
  rows.forEach(({ label, buttons }, i) => {
    label.textContent = labels[i]
    buttons[0].ariaLabel = labels[i] + ' −'
    buttons[1].ariaLabel = labels[i] + ' +'
  })

  open.addEventListener('click', () => {
    if (!confirmed || document.hidden || reset.hidden || reset.disabled || panel.open) return
    prepare()
    panel.showModal()
  })
  clearAll.addEventListener('click', () => {
    if (!confirmed || !panel.open || document.hidden) return
    stop()
    values.fill(0)
    alert.textContent = ''
    paint()
    flush()
  })
  close.addEventListener('click', () => panel.close())
  panel.addEventListener('contextmenu', event => event.preventDefault())
  panel.addEventListener('close', stop)
  window.addEventListener('blur', stop)
  window.addEventListener('resize', stop)
  return { clear, receive }
}
