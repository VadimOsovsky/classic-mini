import { parseKey, parseState, screens, type Screen } from './power.ts'
import { Menu, type MenuCommand, type Settings } from './menu/app.ts'
import { menuLanguage, regions, type Region } from './menu/language.ts'
import type { Model } from './menu/types.ts'
import { openManual } from './menu/manual.ts'
import { blackOutMs, fadeFromBlack, motionEnabled } from './menu/motion.ts'
import { music, onSoundChange, prepareAudio, sound, unlock } from './menu/audio.ts'
import { preload, warmup } from './menu/art.ts'
import { assetRoot, socketUrl } from './connection.ts'
import { parsePoint, parseSlots, type SuspendPoint } from './menu/suspend.ts'
import { slotMask } from './menu/slots.ts'

const label = document.querySelector('main')!
const standby = document.querySelector<HTMLElement>('#standby')!
const speaker = document.querySelector<HTMLButtonElement>('#speaker')!
const shutdown = new Image(1280, 720)
shutdown.alt = screens.stopping
shutdown.crossOrigin = 'anonymous'
shutdown.src = assetRoot + 'shutdown.png'
const endpoint = socketUrl()
let socket: WebSocket | undefined
let retry: number | undefined
let watchdog: number | undefined
const canvas = document.querySelector('canvas')!
const blackout = document.querySelector<HTMLElement>('#blackout')!
const reset = document.querySelector<HTMLButtonElement>('#reset')!
const disk = document.querySelector<HTMLButtonElement>('#disk')!
let diskState: { pid: string, side: 'A' | 'B' } | undefined
let diskTimer: number | undefined
let menu: Menu | undefined
let loadAttempt = 0
let loadRetry: number | undefined
let manual: ReturnType<typeof openManual> | undefined
const params = new URLSearchParams(location.search)
const development = import.meta.env.DEV
const preview = params.get('preview')
let previewStarted = performance.now()
let pending: NonNullable<ReturnType<typeof parseKey>>[] = []
let gesture: { x: number, y: number, id: number, held: boolean, target?: string } | undefined
let suspended: (SuspendPoint & { model: string }) | undefined
let interruptedSave: { code: string, seconds: number, slot: number } | undefined
let slotsCode: string | undefined
let masks: Record<string, number> = {}
let region: Region = 'us'
let regionTimer: number | undefined
let settings: Settings | 'missing' | 'error' | undefined
let pendingSettings = 0
let editing: { ack: string, click: boolean } | undefined
type Mode = 'sync' | 'menu' | 'requested' | 'launching' | 'playing'
let mode: Mode = 'sync'
let launchCode: string | undefined
// Keep the confirmed game across a socket reconnect or a sleeping tab.
let returnGame: { model: string, code: string } | undefined
let lastReturn: string | undefined
let requestTimeout: number | undefined
let resetTimer: number | undefined
let ignoreTouchesUntil = 0
let errorTimeout: number | undefined
let shownModel: string | undefined
let reveal: Animation | undefined
let transition: 'launch' | 'return' | 'black' | undefined
let screenFade: Animation | undefined

// Keep the socket state current even if the core answers before fade-out.
// Only change the visible scene once both the animation and the core are ready.
function atBlack() {
  // The core may still be loading. Do not leave the menu theme playing
  // behind the black frame until the server confirms the game.
  const returning = transition === 'return'
  if (returning) hidePlayingControls()
  else music(false)
  transition = 'black'
  updateMenu(returning)
}

function changeScene(next: Mode) {
  if (next === 'launching' && mode === 'requested') return
  if (next === 'playing' && transition && transition !== 'return') return
  screenFade?.cancel()
  screenFade = undefined
  menu?.cancelLaunch()
  transition = undefined
  if (!menu || canvas.hidden || document.hidden || !motionEnabled()) return
  if (mode === 'menu' && (next === 'requested' || next === 'launching' || next === 'playing')) {
    finishReveal()
    transition = 'launch'
    menu.beginLaunch(atBlack)
  } else if (mode === 'playing' && next === 'menu') {
    transition = 'return'
    const fade = blackout.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: blackOutMs, easing: 'linear', fill: 'forwards' })
    screenFade = fade
    fade.onfinish = () => { if (screenFade === fade) atBlack() }
  }
}

function finishReveal() {
  blackout.style.opacity = ''
  reveal?.cancel()
  reveal = undefined
}

function clearError() {
  window.clearTimeout(errorTimeout)
  errorTimeout = undefined
  label.removeAttribute('style')
  if (menu) label.hidden = true
}

// Measure the visible grid before drawing the first frame. An observer entry
// from the previous scene can still describe a hidden or differently sized canvas.
function fitCanvas() {
  const { width, height } = canvas.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  return menu?.resize(Math.round(width * ratio), Math.round(height * ratio))
}

function updateMenu(returning = false) {
  if (!menu) return
  if (transition && (transition !== 'black' || (mode !== 'menu' && mode !== 'playing'))) return
  const playing = mode === 'playing'
  // Keep the manual and the card tied to the same game, including on join.
  if (playing) {
    finishReveal()
    menu.focusGame(launchCode)
  } else if (mode === 'menu' && returnGame) {
    if (returnGame.model === label.dataset.state) {
      menu.focusGame(returnGame.code)
      menu.save()
      slotsCode = undefined
      lastReturn = returnGame.code
    }
    returnGame = undefined
  }
  if (playing || mode === 'menu') {
    // On reconnect the server sends its current point before the mode.
    // Only reopen if that exact pause still exists. Never resend the save.
    if (!playing && interruptedSave && suspended?.code === interruptedSave.code &&
        suspended.seconds === interruptedSave.seconds) {
      menu.restoreSave(suspended, interruptedSave.slot)
    }
    interruptedSave = undefined
    menu.setPoint(playing ? undefined : suspended)
    request({ type: 'slots' })
  }
  // Keep the launch animation visible until the core is ready.
  const launching = mode === 'requested' || mode === 'launching'
  const visible = !document.hidden && (mode === 'menu' || playing || (!canvas.hidden && launching))
  reset.hidden = !visible || !playing
  if (!visible) {
    canvas.hidden = true
    if (!document.hidden && (mode === 'sync' || launching)) {
      label.textContent = launching ? 'Запуск игры…' : 'Подключение к MiSTer…'
      label.hidden = false
    }
    finishReveal()
    menu.visible(false)
    music(false)
    return
  }
  if (errorTimeout === undefined) label.hidden = true
  const startup = !playing && shownModel !== label.dataset.state
  shownModel = label.dataset.state
  if (startup) {
    // Cover even the first paint, before the compositor samples the animation.
    finishReveal()
    blackout.style.opacity = '1'
  }
  canvas.hidden = false
  fitCanvas()
  if (playing) {
    menu.showPlaying(reset, disk)
    if (preview === 'famicom' && menu.isDisk) diskState ??= { pid: 'preview', side: 'A' }
    updateDisk()
  } else menu.visible(!manual || manual.closing)
  // Clover creates Main anew on Reset. A reconnect to the same menu
  // should only restore the loop, without replaying the opening cue.
  const delay = music(mode === 'menu', startup || returning)
  if (startup) {
    const fade = fadeFromBlack(blackout, delay)
    reveal = fade
    fade.onfinish = () => { if (reveal === fade) finishReveal() }
  }
  if (transition === 'black') {
    transition = undefined
    screenFade?.cancel()
    // The canvas and all touch controls emerge as one opaque scene.
    const fade = fadeFromBlack(blackout, delay)
    screenFade = fade
    fade.onfinish = () => {
      if (screenFade !== fade) return
      fade.cancel()
      screenFade = undefined
    }
  }
  if (settings === 'error') {
    settings = undefined
    showError('Не удалось прочитать настройки Mini')
  }
}

function hidePlayingControls() {
  reset.hidden = true
  reset.disabled = false
  disk.hidden = true
}

function setMode(next: Mode, code?: string) {
  if (next === mode && code === launchCode) return
  const returning = mode === 'playing' && next === 'menu'
  changeScene(next)
  if (reset.disabled && next === 'menu') {
    // The second tap of a double tap must not start a game under the button.
    ignoreTouchesUntil = performance.now() + 350
  }
  clearResetTimer()
  clearDiskTimer()
  diskState = undefined
  // Keep the playing controls in place until the screen is black.
  if (transition !== 'return') hidePlayingControls()
  manual?.close()
  manual = undefined
  // Don't deliver a pointerup from the toolbar or a slot across RESET.
  gesture = undefined
  // A reconnect or heartbeat can report a game already running. Only a
  // matching launch acknowledgement followed by gameplay updates history.
  if (mode === 'launching' && next === 'playing' && code && code === launchCode) {
    menu?.played(code)
  }
  window.clearTimeout(requestTimeout)
  clearError()
  mode = next
  launchCode = code
  if (next === 'playing') {
    lastReturn = undefined
    suspended = undefined
    const model = label.dataset.state
    returnGame = model && code ? { model, code } : undefined
  }
  if (next === 'sync' || next === 'playing') slotsCode = undefined
  if (mode !== 'menu') {
    editing = undefined
    if (menu) {
      menu.editPending = false
      const save = menu.finishSave()
      if (next === 'sync') {
        if (save) interruptedSave = { code: save.point.code, seconds: save.point.seconds, slot: save.slot }
        menu.setSlots()
      }
    }
    pending = []
    menu?.release()
  }
  updateMenu(returning)
}

function launchError(reason: string) {
  if (!menu || mode === 'sync') return
  if (regionTimer !== undefined && ['region', 'region-point', 'busy', 'unavailable', 'settings'].includes(reason)) {
    window.clearTimeout(regionTimer)
    regionTimer = undefined
    if (reason === 'unavailable') reason = 'region'
  }
  if (reason === 'disk') {
    clearDiskTimer()
    if (mode !== 'playing' || disk.hidden) return
  }
  if (development && resetTimer !== undefined && reason === 'unavailable') {
    // Only fall back on explicit rejection from pre-WebSocket Reset firmware.
    // A timeout may mean the command succeeded, so never retry on timeout.
    const timer = resetTimer
    void fetch(new URL('reset', document.baseURI), {
      method: 'POST', headers: { 'X-Classic-Mini': 'reset' },
    }).then(response => {
      if (response.status !== 204 && timer === resetTimer) launchError('suspend')
    }, () => { if (timer === resetTimer) launchError('suspend') })
    return
  }
  if (reset.disabled && ['suspend', 'busy', 'not-ready', 'unavailable'].includes(reason)) {
    clearResetTimer()
    reset.disabled = false
    reason = 'suspend'
  }
  const serviceSlot = reason === 'full' || (reason === 'slots' && (mode === 'playing' || mode === 'launching'))
  if (reason === 'save' || reason === 'edit' || (serviceSlot && (menu.savePending || menu.editPending))) {
    if ((reason === 'save' && !menu.savePending) || (reason === 'edit' && !menu.editPending)) return
    window.clearTimeout(requestTimeout)
    menu.editPending = false
    editing = undefined
    const restoring = menu.savePending
    if (restoring) {
      gesture = undefined
      manual?.close()
      manual = undefined
    }
    menu.failed()
    if (restoring) {
      slotsCode = menu.code
      menu.setMasks(masks)
      menu.visible(!document.hidden)
    }
    if (reason === 'edit') {
      slotsCode = undefined
      request({ type: 'slots' })
    }
  }
  if (reason === 'slots') {
    if (mode === 'requested') return
    if (mode === 'menu') slotsCode = undefined
  }
  if (mode === 'playing') {
    // Saving can fail while the core is still running. Leave controls there.
    if (!serviceSlot && reason !== 'suspend' && reason !== 'resume' && reason !== 'disk') return
  } else setMode('menu')
  showError(reason === 'unavailable' ? 'Игра недоступна' :
    reason === 'settings' ? 'Не удалось сохранить настройки на Mini' :
    reason === 'region' && label.dataset.state === 'famicom' ? 'Не удалось сменить регион Famicom на MiSTer' :
    reason === 'region' ? 'Не удалось сменить регион. Проверьте PAL-каталог на MiSTer' :
    reason === 'region-point' ? 'Сначала сохраните временную точку' :
    reason === 'disk' ? 'Не удалось перевернуть дискету' :
    serviceSlot ? 'Нет свободного служебного слота MiSTer' :
    reason === 'slots' ? 'Не удалось загрузить сохранения' :
    reason === 'save' ? 'Не удалось сохранить точку' :
    reason === 'edit' ? 'Не удалось изменить точку' :
    reason === 'suspend' ? 'Не удалось создать временную точку' :
    reason === 'resume' ? 'Не удалось продолжить игру' :
    reason === 'busy' ? 'MiSTer занят' :
    reason === 'not-ready' ? 'Консоль не готова' : 'Не удалось запустить игру')
}

function showError(message: string) {
  clearError()
  label.textContent = message
  label.style.cssText = 'position:fixed;bottom:15%;z-index:1;background:#000e;color:#fff;padding:.5em 1em;pointer-events:none'
  label.hidden = false
  errorTimeout = window.setTimeout(clearError, 2000)
  sound('ng')
}

function input(button: string, down: boolean, player: number) {
  if (transition) return
  if (manual) {
    if (down) manual.input(button)
    return
  }
  menu?.input(button, down, player)
}

function clearDiskTimer() {
  window.clearTimeout(diskTimer)
  diskTimer = undefined
  disk.disabled = false
}

function updateDisk() {
  if (!menu || mode !== 'playing') return
  disk.hidden = reset.hidden || !menu.isDisk || !diskState
  if (disk.hidden || !diskState) {
    delete reset.dataset.disk
    return
  }
  reset.dataset.disk = ''
  disk.lang = reset.lang
  const side = diskState.side
  disk.dataset.side = side
  disk.ariaLabel = reset.lang === 'ja' ? `ディスクを裏返す（現在${side}面）` :
    reset.lang === 'ru' ? `Перевернуть дискету (сейчас сторона ${side})` : `Flip disk (currently side ${side})`
}

function confirmDisk(pid: string, side: 'A' | 'B') {
  if (diskState?.pid === pid && diskState.side !== side) {
    clearDiskTimer()
    disk.disabled = true
    diskTimer = window.setTimeout(clearDiskTimer, 1700)
  }
  diskState = { pid, side }
  updateDisk()
}

disk.addEventListener('click', () => {
  if (!menu || mode !== 'playing' || manual || document.hidden || reset.disabled ||
      disk.hidden || disk.disabled || !diskState || !menu.isDisk) return
  gesture = undefined
  clearError()
  const { pid, side } = diskState
  if (preview !== null) return confirmDisk(pid, side === 'A' ? 'B' : 'A')
  if (socket?.readyState !== WebSocket.OPEN || launchCode !== menu.code) return launchError('disk')
  disk.disabled = true
  diskTimer = window.setTimeout(() => launchError('disk'), 3500)
  try {
    socket.send(`flip famicom ${launchCode} ${pid} ${side}`)
  } catch {
    launchError('disk')
  }
})

function clearResetTimer() {
  window.clearTimeout(resetTimer)
  resetTimer = undefined
}

reset.addEventListener('click', () => {
  if (!menu || mode !== 'playing' || document.hidden || manual || reset.disabled) return
  gesture = undefined
  clearError()
  reset.disabled = true
  if (preview !== null) {
    // Preview the pause flow locally. Never contact a console from a preview.
    params.delete('playing')
    const since = performance.now()
    suspended = { model: preview, code: menu.code, seconds: Math.floor((since - previewStarted) / 1000), since }
    setMode('menu')
    return
  }
  // Only the launcher's point + menu messages confirm that the core is paused.
  resetTimer = window.setTimeout(() => launchError('suspend'), 8000)
  try {
    if (socket?.readyState !== WebSocket.OPEN) return launchError('suspend')
    socket.send(`reset ${label.dataset.state} ${launchCode ?? '-'}`)
  } catch {
    launchError('suspend')
  }
})

function previewRegionKey(model: 'nes' | 'famicom') {
  return model === 'nes' ? 'classic-mini.preview.region' : 'classic-mini.preview.famicom.region'
}

function saveSettings(model: Model) {
  if (!menu || !settings || settings === 'error' || socket?.readyState !== WebSocket.OPEN) return
  const next = menu.settings
  const previous = settings
  const initial = previous === 'missing'
  const changes = initial ? next : Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    JSON.stringify(previous[key as keyof Settings]) !== JSON.stringify(value)))
  if (!Object.keys(changes).length) return
  try {
    socket.send(`${initial ? 'settings-init' : 'settings'} ${model} ${JSON.stringify(changes)}`)
    settings = next
    pendingSettings++
  } catch {
    showError('Не удалось сохранить настройки на Mini')
  }
}

function applySettings(model: Model) {
  if (settings === 'missing') saveSettings(model)
  else if (settings && settings !== 'error') menu?.applySettings(settings)
}

function receiveSettings(model: Model, payload: string) {
  const failed = payload.startsWith('failed ')
  if (failed || payload.startsWith('ok ')) {
    pendingSettings = Math.max(0, pendingSettings - 1)
    if (failed) showError('Не удалось сохранить настройки на Mini')
    payload = payload.slice(failed ? 7 : 3)
  }
  // An earlier acknowledgement must not undo the next tap on the language arrow.
  if (pendingSettings) return
  if (payload === '-') settings = 'missing'
  else if (payload === 'error') settings = 'error'
  else {
    let value: Settings
    try { value = JSON.parse(payload) } catch { return }
    if (!value || menuLanguage(model, value.language) !== value.language ||
      !['rgb', model === 'nes' ? 'av' : 'rf'].includes(value.display) ||
      !Number.isInteger(value.sort) || value.sort < 0 || value.sort > 5 ||
      !Array.isArray(value.toggles) || value.toggles.length !== 3 ||
      !value.toggles.every(v => typeof v === 'boolean')) return
    settings = value
  }
  // Keep the local copy if the initial write failed. Retry on the next change.
  if (!failed || settings !== 'missing') applySettings(model)
}

function confirmRegion(next: Region) {
  if (regionTimer !== undefined) {
    window.clearTimeout(regionTimer)
    regionTimer = undefined
    clearError()
    sound('click')
  }
  if (region === next) return
  region = next
  masks = {}
  slotsCode = undefined
  menu?.setRegion(next)
  menu?.setMasks(masks)
  if (menu && mode === 'menu') request({ type: 'slots' })
}

function request(command: MenuCommand) {
  if (!menu || menu.editPending || document.hidden) return
  if (menu.savePending && command.type !== 'slots' && command.type !== 'manual') return
  if (command.type === 'manual') {
    if (manual || (mode !== 'menu' && mode !== 'playing')) return
    gesture = undefined
    menu.visible(false)
    manual = openManual(menu.manual(), () => {
      // The paused canvas may have been cleared by a resize or frozen mid-move.
      if (mode === 'menu') menu?.visible(true)
    }, () => {
      manual?.close()
      manual = undefined
      sound('cancel')
    })
    return
  }
  if ((command.type === 'lock' || command.type === 'save') &&
      (mode !== 'menu' || preview !== null || socket?.readyState !== WebSocket.OPEN)) {
    menu.failed()
    if (mode === 'menu' && preview === null) launchError('not-ready')
    return
  }
  // Gameplay only allows the separate Reset action and metadata reads.
  if (mode !== 'menu' && !(mode === 'playing' && command.type === 'slots')) return
  const model = label.dataset.state
  if (model !== 'famicom' && model !== 'nes') return
  if (command.type === 'settings') return saveSettings(model)
  const code = menu.code
  if (command.type === 'region') {
    if (regionTimer !== undefined) return
    if (suspended) return launchError('region-point')
    if (preview !== null) {
      try { localStorage.setItem(previewRegionKey(model), command.region) } catch { /* private tab */ }
      confirmRegion(command.region)
      sound('click')
      return
    }
    if (socket?.readyState !== WebSocket.OPEN) return launchError('not-ready')
    // The Mini write can take up to five seconds, plus a preceding settings change.
    regionTimer = window.setTimeout(() => launchError('region'), settings ? 11000 : 4000)
    try { socket.send(`region ${model} ${command.region}`) } catch { launchError('region') }
    return
  }
  if (regionTimer !== undefined && command.type !== 'slots') return
  if (command.type === 'slots' && preview !== null) {
    menu.setSlots([null, null, null, null])
    return
  }
  if (preview !== null) {
    // Let the same preview exercise both directions of the transition.
    if (command.type === 'launch' || command.type === 'resumePoint') {
      params.set('playing', '1')
      previewStarted = performance.now() - (command.type === 'resumePoint' ? suspended?.seconds ?? 0 : 0) * 1000
      if (command.type === 'launch') menu.discardOnLaunch()
      setMode('playing', code)
    }
    return
  }
  if (!socket || socket.readyState !== WebSocket.OPEN) return launchError('not-ready')
  const action = command.type === 'resumePoint' ? 'resume' : command.type
  let message = `${action} ${model} ${code}`
  if ('slot' in command) message += ` ${command.slot} ${command.id}`
  if (command.type === 'move') message += ` ${command.dest} ${command.other}`
  if (action === 'launch' || action === 'resume') message += ` ${menu.display}`
  const edit = action === 'lock' || action === 'delete' || action === 'move'
  const error = action === 'launch' ? 'failed' : edit ? 'edit' : action
  if (command.type === 'slots') {
    if (!command.verifyHold) {
      if (slotsCode === code) return
      slotsCode = code
      menu.setSlots()
    }
  } else {
    if (edit && 'slot' in command) {
      menu.editPending = true
      editing = { ack: `edited ${code} ${action} ${command.id}`, click: action !== 'lock' }
    } else if (command.type === 'save') {
      menu.beginSave(command.slot)
      menu.setMasks(masks)
    } else {
      if (command.type === 'launch' || command.type === 'resume') menu.discardOnLaunch()
      setMode('requested', code)
    }
    requestTimeout = window.setTimeout(() => launchError(error), 8000)
  }
  try {
    socket.send(message)
  } catch {
    return launchError(error)
  }
  if (command.type === 'save') sound('click')
  if (command.type === 'lock') sound(masks[code] & (16 << command.slot) ? 'unlock' : 'lock')
}

onSoundChange(ready => {
  speaker.dataset.ready = String(ready)
  speaker.ariaLabel = ready ? 'Звук меню включён' : 'Включить звук меню'
})
speaker.addEventListener('click', unlock)

function show(screen: Screen) {
  if (label.dataset.state === screen) return
  window.clearTimeout(loadRetry)
  const attempt = ++loadAttempt
  // Losing Wi-Fi or changing tabs is not another physical power cycle.
  if (screen === 'off' || screen === 'stopping') {
    shownModel = undefined
    lastReturn = undefined
    interruptedSave = undefined
  }
  if (screen !== 'disconnected' && screen !== suspended?.model) suspended = undefined
  if (screen !== 'disconnected' && screen !== returnGame?.model) returnGame = undefined
  canvas.hidden = true
  finishReveal()
  clearError()
  label.dataset.state = screen
  settings = undefined
  pendingSettings = 0
  window.clearTimeout(regionTimer)
  regionTimer = undefined
  masks = {}
  menu?.destroy()
  menu = undefined
  pending = []
  gesture = undefined
  setMode(preview !== null ? 'menu' : 'sync')
  music(false)
  label.hidden = false
  standby.hidden = screen !== 'off' && screen !== 'connecting'
  if (!standby.hidden) {
    warmup()
    prepareAudio()
  }
  if (screen === 'stopping') {
    label.replaceChildren(shutdown)
    return
  }
  if (screen !== 'nes' && screen !== 'famicom') {
    if (label.textContent !== screens[screen]) label.textContent = screens[screen]
    return
  }
  const [first, second] = regions[screen]
  region = first
  if (preview === screen) {
    try { if (localStorage.getItem(previewRegionKey(screen)) === second) region = second } catch { /* private tab */ }
  }
  label.textContent = 'Загрузка меню…'
  void loadMenu(screen, attempt)
  prepareAudio()
}

async function loadMenu(screen: 'nes' | 'famicom', attempt: number) {
  try {
    const { art, games } = await preload(screen)
    if (attempt !== loadAttempt) return
    menu = new Menu(canvas, art, games, request)
    applySettings(screen)
    if (development && preview && params.get('saver') === '1') menu.previewSaver()
    menu.setRegion(region)
    menu.setMasks(masks)
    updateMenu()
    for (const key of pending) {
      if (mode !== 'menu') break
      if (key.down) finishReveal()
      input(key.button, key.down, key.player)
    }
    pending = []
  } catch (error) {
    if (attempt !== loadAttempt) return
    console.error(error)
    menu?.destroy()
    menu = undefined
    canvas.hidden = true
    finishReveal()
    label.hidden = false
    label.textContent = 'Не удалось загрузить меню. Повторяем…'
    // Heartbeats repeat the model, but the service only sends a mode when
    // it changes. Keep the confirmed mode, region and point across retries.
    loadRetry = window.setTimeout(() => void loadMenu(screen, attempt), 1500)
  }
}

function disconnect() {
  menu?.save()
  settings = undefined
  pendingSettings = 0
  setMode('sync')
  // Standby has no Menu instance to stop the audio monitor on pagehide.
  music(false)
  window.clearTimeout(retry)
  window.clearTimeout(watchdog)
  window.clearTimeout(regionTimer)
  regionTimer = undefined
  socket?.close()
  socket = undefined
}

function connect() {
  disconnect()
  if (document.hidden) return
  if (menu || !label.dataset.state) {
    label.textContent = 'Подключение к MiSTer…'
    label.hidden = false
  }
  if (!standby.hidden) prepareAudio()
  if (preview !== null) {
    setMode('menu')
    show(development && (preview === 'famicom' || preview === 'nes' || preview === 'stopping' || preview === 'off')
      ? preview : 'unknown')
    if (params.get('playing') === '1') setMode('playing', params.get('game') ?? undefined)
    return
  }
  // A wakeup can reuse the same menu. Start each socket with Japan in
  // case a legacy Famicom service sends no region before the first mode.
  if (region === 'dendy') confirmRegion('jp')
  const ws = new WebSocket(endpoint)
  socket = ws
  function lost() {
    if (socket !== ws) return
    disconnect()
    show('disconnected')
    retry = window.setTimeout(connect, 1500)
  }
  watchdog = window.setTimeout(lost, 5000)
  ws.onclose = lost
  ws.onerror = lost
  ws.onmessage = event => {
    if (socket !== ws) return
    const data = event.data
    if (typeof data !== 'string') return
    // A model heartbeat alone cannot finish a handshake. Reconnect for a
    // fresh snapshot if the service never follows it with a mode.
    const model = label.dataset.state
    const syncing = mode === 'sync' && (model === 'nes' || model === 'famicom')
    if (!syncing || data === 'menu' || /^(menu|playing|launching) /.test(data) ||
        (!data.includes(' ') && data !== model)) {
      window.clearTimeout(watchdog)
      watchdog = window.setTimeout(lost, 6500)
    }
    if (data.startsWith('settings ')) {
      if (model === 'nes' || model === 'famicom') receiveSettings(model, data.slice(9))
      return
    }
    if (data.startsWith('region ')) {
      if (model === 'nes' || model === 'famicom') {
        const next = regions[model].find(choice => choice === data.slice(7))
        if (next) confirmRegion(next)
      }
      return
    }
    if (data.startsWith('disk ')) {
      if (mode !== 'playing' || model !== 'famicom') return
      const match = /^disk (CLV-P-H[A-Z]{3}J) ([1-9][0-9]*) ([AB])$/.exec(data)
      if (match && match[1] === launchCode) confirmDisk(match[2], match[3] as 'A' | 'B')
      else if (data === 'disk -') {
        clearDiskTimer()
        diskState = undefined
        updateDisk()
      }
      return
    }
    if (data.startsWith('key ')) {
      if (mode !== 'menu') return
      const key = parseKey(data)
      if (!key || !['nes', 'famicom'].includes(model ?? '')) return
      if (key.down) finishReveal()
      window.dispatchEvent(new CustomEvent('classic-input', { detail: key }))
      if (menu) input(key.button, key.down, key.player)
      else if (pending.length < 64) pending.push(key)
      return
    }
    if (data.startsWith('masks ')) {
      try {
        const values = JSON.parse(data.slice(6))
        if (values && typeof values === 'object' && Object.entries(values).every(([k, v]) =>
          /^CLV-P-[A-Z0-9]{5}$/.test(k) && typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255)) {
          masks = values
          menu?.setMasks(masks)
        }
      } catch { /* Leave the last complete snapshot intact. */ }
      return
    }
    if (data.startsWith('edited ')) {
      if (editing?.ack === data && menu) {
        window.clearTimeout(requestTimeout)
        menu.editPending = false
        menu.save()
        clearError()
        if (editing.click) sound('click')
        editing = undefined
      }
      return
    }
    if (data.startsWith('slots ')) {
      const result = parseSlots(data, suspended, menu?.code)
      if (!result) return
      masks[result.code] = slotMask(result.slots)
      menu?.setMasks(masks)
      if (menu && menu.code === slotsCode && result.code === slotsCode) menu.receiveSlots(result.slots)
      return
    }
    if (data.startsWith('point ')) {
      if (model !== 'famicom' && model !== 'nes') return
      const next = parsePoint(data)
      if (next === null) {
        suspended = undefined
        if (menu?.savePending) {
          window.clearTimeout(requestTimeout)
          menu.finishSave()
          menu.setMasks(masks)
          clearError()
          menu.save()
        }
        // MiSTer sends "point -" before "launching". Keep the outgoing
        // scene intact until updateMenu applies the new state at black.
        if (transition !== 'launch') menu?.setPoint()
        return
      }
      if (!next) return
      // The server sends its point before MENU, including on reconnect.
      // A repeated snapshot must not steal focus after the user moved away.
      const fresh = mode === 'playing' || next.code !== suspended?.code || next.seconds !== suspended.seconds
      suspended = { ...next, model }
      if (fresh) {
        returnGame = { model, code: next.code }
        if (mode === 'menu') updateMenu()
      } else if (mode === 'menu') menu?.setPoint(next)
      return
    }
    if (data === 'menu' || data.startsWith('menu ')) {
      // An older menu heartbeat may still be in flight when we send launch.
      if (mode === 'requested') return
      const code = data.slice(5)
      // Servers can include the last confirmed game if the tab missed its
      // launch. Replaying a menu snapshot must not override a later selection.
      if (mode !== 'menu' && model && /^CLV-P-[A-Z0-9]{5}$/.test(code) && code !== lastReturn) {
        returnGame = { model, code }
      }
      setMode('menu')
    } else if (data.startsWith('launching ')) setMode('launching', data.slice(10))
    else if (data.startsWith('playing ')) setMode('playing', data.slice(8))
    else if (data.startsWith('error ')) launchError(data.slice(6))
    // Model announcements are single words. Ignore newer event types.
    else if (!data.includes(' ')) show(parseState(data))
  }
}

document.addEventListener('visibilitychange', connect)
window.addEventListener('online', connect)
window.addEventListener('pagehide', disconnect)
function wakeAudio() {
  if (mode === 'menu' || !standby.hidden) prepareAudio()
}
window.addEventListener('pageshow', event => {
  if (event.persisted) connect()
  else wakeAudio()
})
window.addEventListener('focus', wakeAudio)
window.addEventListener('blur', () => {
  cancelGesture()
  menu?.release()
})
const buttons: Record<string, string> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  KeyZ: 'A', KeyX: 'B', Enter: 'A', Escape: 'B', Backspace: 'B', Space: 'SELECT', KeyS: 'START',
}
function keyboard(e: KeyboardEvent) {
  if (e.type === 'keydown' && !e.repeat) unlock()
  if (!menu || (!manual && mode !== 'menu') || !buttons[e.code]) return
  if (e.type === 'keydown' && (e.metaKey || e.ctrlKey || e.altKey)) return
  e.preventDefault()
  if (e.repeat) return
  if (e.type === 'keydown') finishReveal()
  input(buttons[e.code], e.type === 'keydown', 3)
}
window.addEventListener('keydown', keyboard)
window.addEventListener('keyup', keyboard)
window.addEventListener('pointerdown', unlock)
window.addEventListener('pointerup', unlock)
window.addEventListener('touchend', unlock, { passive: true })
window.addEventListener('click', event => { if (event.target !== speaker) unlock() })
function coords(e: PointerEvent) {
  const rect = canvas.getBoundingClientRect()
  return { x: (e.clientX - rect.left) * 1280 / rect.width,
    y: (e.clientY - rect.top) * (menu?.height ?? 720) / rect.height, id: e.pointerId }
}
canvas.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button !== 0 || !menu || manual || transition || reset.disabled || performance.now() < ignoreTouchesUntil ||
      (mode !== 'menu' && mode !== 'playing')) return
  const point = coords(e)
  if (mode === 'playing' && !menu.manualHit(point.x, point.y)) return
  finishReveal()
  canvas.setPointerCapture(e.pointerId)
  gesture = mode === 'playing' ? { ...point, held: false }
    : { ...point, target: menu.touchTarget(point.x, point.y), held: menu.beginTouch(point.x, point.y) }
})
// Don't combine coordinates from two layouts into a swipe or game launch.
function cancelGesture() {
  if (gesture) menu?.endTouch()
  if (gesture?.held) menu?.input('A', false, 4)
  gesture = undefined
}
window.addEventListener('resize', cancelGesture)
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => {
    if (!menu || canvas.hidden || transition || (mode !== 'menu' && mode !== 'playing')) return
    if (fitCanvas()) {
      cancelGesture()
      if (mode === 'playing') menu.showPlaying(reset, disk)
    }
  }).observe(canvas)
}
canvas.addEventListener('lostpointercapture', cancelGesture)
canvas.addEventListener('pointercancel', cancelGesture)
canvas.addEventListener('contextmenu', e => e.preventDefault())
canvas.addEventListener('pointermove', e => {
  if (!gesture || gesture.id !== e.pointerId || (!gesture.held && mode !== 'playing')) return
  const { x, y } = coords(e)
  if (Math.hypot(x - gesture.x, y - gesture.y) > 40 || (mode === 'playing' && !menu?.manualHit(x, y))) cancelGesture()
})
canvas.addEventListener('pointerup', e => {
  if (!gesture || gesture.id !== e.pointerId || (mode !== 'menu' && mode !== 'playing')) return
  if (gesture.held) return cancelGesture()
  menu?.endTouch()
  const { x, y } = coords(e)
  const dx = x - gesture.x, dy = y - gesture.y
  const target = gesture.target
  gesture = undefined
  const swipe = Math.hypot(dx, dy) > 40
  if (mode === 'playing') {
    if (!swipe && menu?.manualHit(x, y)) request({ type: 'manual' })
    return
  }
  if (swipe) menu?.swipe(dx, dy)
  else if (menu && x >= 0 && x < 1280 && y >= 0 && y < menu.height && target === menu.touchTarget(x, y)) menu.tap(x, y)
})
connect()
