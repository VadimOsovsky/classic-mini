import { assetRoot, MisterConnection } from './connection.ts'
import { errorText, isModel, parseKey, parseState, screens, type Key, type Screen } from './power.ts'
import { createPreview } from './preview.ts'
import { gameCode, parseDisk, parseMasks, parsePoint, parseSlots } from './protocol.ts'
import { createTransitions, type Mode } from './transitions.ts'
import { bindDendyTune } from './tune.ts'
import { Menu, type GameCommand, type MenuCommand } from './menu/app.ts'
import { preload, warmup } from './menu/art.ts'
import { music, onSoundChange, prepareAudio, sound, unlock } from './menu/audio.ts'
import { regions, type Region } from './menu/language.ts'
import { openManual } from './menu/manual.ts'
import { MiniSettings } from './menu/settings.ts'
import { slotMask } from './menu/slots.ts'
import type { SuspendPoint } from './menu/suspend.ts'
import { bindMenuTouch } from './menu/touch.ts'
import type { Model } from './menu/types.ts'

const label = document.querySelector('main')!
const canvas = document.querySelector('canvas')!
const blackout = document.querySelector<HTMLElement>('#blackout')!
const standby = document.querySelector<HTMLElement>('#standby')!
const speaker = document.querySelector<HTMLButtonElement>('#speaker')!
const reset = document.querySelector<HTMLButtonElement>('#reset')!
const disk = document.querySelector<HTMLButtonElement>('#disk')!
const shutdown = new Image(1280, 720)
shutdown.alt = screens.stopping
shutdown.crossOrigin = 'anonymous'
shutdown.src = assetRoot + 'shutdown.png'

const development = import.meta.env.DEV
const preview = createPreview(location.search, development)
const connection = new MisterConnection()
const tune = bindDendyTune(reset, message => {
  if (preview?.tune) {
    queueMicrotask(() => receive(message))
    return true
  }
  return connection.send(message)
}, () => {
  touch.reset()
  clearError()
})
let retry: number | undefined
let currentScreen: Screen | undefined
let mode: Mode = 'sync'
let launchCode: string | undefined
let requestTimeout: number | undefined

let menu: Menu | undefined
let manual: ReturnType<typeof openManual> | undefined
let shownModel: Screen | undefined
let loadAttempt = 0
let loadRetry: number | undefined
let pendingKeys: Key[] = []
let errorTimeout: number | undefined

let settings = new MiniSettings()
let region: Region = 'us'
let regionTimer: number | undefined
let slotsCode: string | undefined
let masks: Record<string, number> = {}

// Keep the confirmed game and pause across a socket reconnect or a sleeping tab.
let returnGame: { model: Model, code: string } | undefined
let lastReturn: string | undefined
let suspended: (SuspendPoint & { model: Model }) | undefined
let interruptedSave: { code: string, seconds: number, slot: number } | undefined

let diskState: { pid: string, side: 'A' | 'B' } | undefined
let diskTimer: number | undefined
let resetTimer: number | undefined
let ignoreTouchesUntil = 0

const transitions = createTransitions(canvas, blackout, returning => {
  // Don't play the menu theme behind the black frame while the core loads.
  if (returning) hidePlayingControls()
  else music(false)
  updateMenu(returning)
})

// Measure the visible grid before drawing the first frame. An observer entry
// from the previous scene can still describe a hidden or differently sized canvas.
function fitCanvas() {
  const { width, height } = canvas.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  return menu?.resize(Math.round(width * ratio), Math.round(height * ratio))
}

function syncSelection(menu: Menu, playing: boolean) {
  // Keep the manual and the card tied to the same game, including on join.
  if (playing) {
    transitions.finishOpening()
    menu.focusGame(launchCode)
  } else if (returnGame) {
    if (returnGame.model === currentScreen) {
      menu.focusGame(returnGame.code)
      menu.save()
      slotsCode = undefined
      lastReturn = returnGame.code
    }
    returnGame = undefined
  }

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

function updateMenu(returning = false) {
  if (!menu || !transitions.ready(mode)) return
  const playing = mode === 'playing'
  if (playing || mode === 'menu') syncSelection(menu, playing)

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
    transitions.finishOpening()
    menu.visible(false)
    music(false)
    return
  }
  if (errorTimeout === undefined) label.hidden = true
  const startup = !playing && shownModel !== currentScreen
  shownModel = currentScreen
  if (startup) transitions.cover()
  canvas.hidden = false
  fitCanvas()
  if (playing) {
    menu.showPlaying(reset, disk)
    if (preview?.screen === 'famicom' && menu.isDisk) diskState ??= { pid: 'preview', side: 'A' }
    updateDisk()
  } else menu.visible(!manual || manual.closing)
  // Clover creates Main anew on Reset. A reconnect to the same menu
  // should only restore the loop, without replaying the opening cue.
  const delay = music(mode === 'menu', startup || returning)
  transitions.reveal(startup, delay)
  if (settings.takeReadError()) showError('settings-read')
}

function hidePlayingControls() {
  reset.hidden = true
  reset.disabled = false
  disk.hidden = true
}

function leaveMenu(next: Mode) {
  pendingKeys = []
  if (!menu) return
  menu.pendingEdit = undefined
  const save = menu.finishSave()
  if (next === 'sync') {
    if (save) interruptedSave = { code: save.point.code, seconds: save.point.seconds, slot: save.slot }
    menu.setSlots()
  }
  menu.release()
}

function setMode(next: Mode, code?: string) {
  if (next === mode && code === launchCode) return
  tune.clear()
  const returning = mode === 'playing' && next === 'menu'
  transitions.change(mode, next, menu)
  if (reset.disabled && next === 'menu') {
    // The second tap of a double tap must not start a game under the button.
    ignoreTouchesUntil = performance.now() + 350
  }
  clearResetTimer()
  clearDiskTimer()
  diskState = undefined
  // Keep the playing controls in place until the screen is black.
  if (transitions.stage !== 'return') hidePlayingControls()
  closeManual()
  // Don't deliver a pointerup from the toolbar or a slot across RESET.
  touch.reset()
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
    const model = currentScreen
    returnGame = isModel(model) && code ? { model, code } : undefined
  }
  if (next === 'sync' || next === 'playing') slotsCode = undefined
  if (next !== 'menu') leaveMenu(next)
  updateMenu(returning)
}

function clearError() {
  window.clearTimeout(errorTimeout)
  errorTimeout = undefined
  delete label.dataset.error
  if (menu) label.hidden = true
}

function showError(reason: string) {
  clearError()
  label.textContent = errorText(reason, currentScreen)
  label.dataset.error = ''
  label.hidden = false
  errorTimeout = window.setTimeout(clearError, 2000)
  sound('ng')
}

// Only retry an explicitly rejected Reset on older firmware during development.
// A timeout alone could mean the pause already succeeded.
async function legacyReset(timer: number) {
  try {
    const response = await fetch(new URL('reset', document.baseURI), {
      method: 'POST', headers: { 'X-Classic-Mini': 'reset' },
    })
    if (response.status === 204) return
  } catch { /* Report the same failure as a rejected WebSocket request. */ }
  if (timer === resetTimer) handleError('suspend')
}

function rollbackSlot(menu: Menu, reason: string) {
  window.clearTimeout(requestTimeout)
  menu.pendingEdit = undefined
  const restoring = menu.savePending
  if (restoring) {
    touch.reset()
    closeManual()
  }
  menu.failed()
  if (restoring) {
    slotsCode = menu.code
    menu.setMasks(masks)
    menu.visible(!document.hidden)
  } else if (reason === 'edit') {
    slotsCode = undefined
    request({ type: 'slots' })
  }
}

function handleError(reason: string) {
  if (!menu || mode === 'sync') return
  if (regionTimer !== undefined && ['region', 'region-point', 'busy', 'unavailable', 'settings'].includes(reason)) {
    clearRegionTimer()
    if (reason === 'unavailable') reason = 'region'
  }
  if (reason === 'disk') {
    clearDiskTimer()
    if (mode !== 'playing' || disk.hidden) return
  }
  if (development && resetTimer !== undefined && reason === 'unavailable') {
    void legacyReset(resetTimer)
    return
  }
  if (reset.disabled && ['suspend', 'busy', 'not-ready', 'unavailable'].includes(reason)) {
    clearResetTimer()
    reset.disabled = false
    reason = 'suspend'
  }

  // While the core is running, 'slots' refers to its temporary service slot.
  if (reason === 'slots' && (mode === 'playing' || mode === 'launching')) reason = 'full'
  if (reason === 'save' && !menu.savePending) return
  if (reason === 'edit' && !menu.pendingEdit) return
  if (reason === 'save' || reason === 'edit' || (reason === 'full' && (menu.savePending || menu.pendingEdit))) {
    rollbackSlot(menu, reason)
  }
  if (reason === 'slots') {
    if (mode === 'requested') return
    if (mode === 'menu') slotsCode = undefined
  }
  if (mode === 'playing') {
    // Saving can fail while the core is still running. Leave controls there.
    if (!['full', 'suspend', 'resume', 'disk'].includes(reason)) return
  } else setMode('menu')
  showError(reason)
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

function receiveDisk(message: string) {
  if (mode !== 'playing' || currentScreen !== 'famicom') return
  const next = parseDisk(message)
  if (next === null) {
    clearDiskTimer()
    diskState = undefined
    updateDisk()
  } else if (next && next.code === launchCode) {
    confirmDisk(next.pid, next.side)
  }
}

disk.addEventListener('click', () => {
  if (!menu || mode !== 'playing' || manual || document.hidden || reset.disabled ||
      disk.hidden || disk.disabled || !diskState || !menu.isDisk) return
  touch.reset()
  clearError()
  const { pid, side } = diskState
  if (preview) return confirmDisk(pid, side === 'A' ? 'B' : 'A')
  if (launchCode !== menu.code) return handleError('disk')
  disk.disabled = true
  diskTimer = window.setTimeout(() => handleError('disk'), 3500)
  if (!connection.send(`flip famicom ${launchCode} ${pid} ${side}`)) handleError('disk')
})

function clearResetTimer() {
  window.clearTimeout(resetTimer)
  resetTimer = undefined
}

reset.addEventListener('click', () => {
  if (!menu || mode !== 'playing' || !isModel(currentScreen) || document.hidden || manual || reset.disabled) return
  touch.reset()
  clearError()
  reset.disabled = true
  if (preview) {
    suspended = preview.pause(currentScreen, menu.code)
    setMode('menu')
    return
  }
  // Only the launcher's point + menu messages confirm that the core is paused.
  resetTimer = window.setTimeout(() => handleError('suspend'), 8000)
  if (!connection.send(`reset ${currentScreen} ${launchCode ?? '-'}`)) handleError('suspend')
})

function saveSettings(model: Model) {
  if (menu && connection.ready && !settings.save(model, menu.settings, connection.send)) {
    showError('settings')
  }
}

function applySettings(model: Model, imported = false) {
  const snapshot = settings.value
  if (snapshot === 'missing') saveSettings(model)
  else if (snapshot && snapshot !== 'error' && menu) {
    // Only the reply to settings-init tells us whether the Mini supports Dendy.
    const local = imported && snapshot.dendyDisplay && menu.settings.dendyDisplay
    if (local && local !== snapshot.dendyDisplay) {
      menu.applySettings({ ...snapshot, dendyDisplay: local })
      saveSettings(model)
    } else menu.applySettings(snapshot)
  }
}

function receiveSettings(model: Model, payload: string) {
  const { failed, apply, imported } = settings.receive(model, payload)
  if (failed) showError('settings')
  if (apply) applySettings(model, imported)
}

function clearRegionTimer() {
  window.clearTimeout(regionTimer)
  regionTimer = undefined
}

function confirmRegion(next: Region) {
  if (regionTimer !== undefined) {
    clearRegionTimer()
    clearError()
    sound('click')
  }
  if (region === next) return
  tune.clear()
  region = next
  masks = {}
  slotsCode = undefined
  menu?.setRegion(next)
  menu?.setMasks(masks)
  if (menu && mode === 'menu') request({ type: 'slots' })
}

function requestRegion(model: Model, next: Region) {
  if (regionTimer !== undefined) return
  if (preview) {
    preview.saveRegion(model, next)
    confirmRegion(next)
    if (suspended) receivePoint(model, 'point -')
    sound('click')
    return
  }
  if (!connection.ready) return handleError('not-ready')
  // The Mini write can take up to five seconds, plus a preceding settings change.
  regionTimer = window.setTimeout(() => handleError('region'), settings.value ? 11000 : 4000)
  if (!connection.send(`region ${model} ${next}`)) handleError('region')
}

function closeManual() {
  manual?.close()
  manual = undefined
}

function showManual(active: Menu) {
  if (manual || (mode !== 'menu' && mode !== 'playing')) return
  touch.reset()
  active.visible(false)
  manual = openManual(active.manual(), () => {
    // The paused canvas may have been cleared by a resize or frozen mid-move.
    if (mode === 'menu') menu?.visible(true)
  }, () => {
    closeManual()
    sound('cancel')
  })
}

function request(command: MenuCommand) {
  if (!menu || menu.pendingEdit || document.hidden) return
  if (command.type === 'manual') return showManual(menu)
  if (menu.savePending && command.type !== 'slots') return

  // Lock and save have already started animating and need a rollback if offline.
  if ((command.type === 'lock' || command.type === 'save') &&
      (mode !== 'menu' || preview || !connection.ready)) {
    menu.failed()
    if (mode === 'menu' && !preview) handleError('not-ready')
    return
  }
  // Gameplay only allows the separate Reset action and metadata reads.
  if (mode !== 'menu' && !(mode === 'playing' && command.type === 'slots')) return
  if (!isModel(currentScreen)) return
  if (command.type === 'settings') return saveSettings(currentScreen)
  if (command.type === 'region') return requestRegion(currentScreen, command.region)
  if (regionTimer !== undefined && command.type !== 'slots') return
  if (preview) {
    if (preview.request(menu, command, suspended)) setMode('playing', menu.code)
    return
  }
  if (!connection.ready) return handleError('not-ready')
  requestGame(menu, currentScreen, command)
}

function sendRequest(message: string, error: string) {
  requestTimeout = window.setTimeout(() => handleError(error), 8000)
  if (connection.send(message)) return true
  handleError(error)
  return false
}

function requestGame(menu: Menu, model: Model, command: GameCommand) {
  const { code, display } = menu
  const target = `${model} ${code}`
  switch (command.type) {
    case 'slots':
      if (!command.verifyHold) {
        if (slotsCode === code) return
        slotsCode = code
        menu.setSlots()
      }
      if (!connection.send(`slots ${target}`)) handleError('slots')
      return
    case 'save': {
      const { slot, id } = command
      menu.beginSave(slot)
      menu.setMasks(masks)
      if (sendRequest(`save ${target} ${slot} ${id}`, 'save')) sound('click')
      return
    }
    case 'lock':
    case 'delete':
    case 'move': {
      const { type, slot, id } = command
      const dest = command.type === 'move' ? ` ${command.dest} ${command.other}` : ''
      menu.pendingEdit = { code, type, id }
      if (!sendRequest(`${type} ${target} ${slot} ${id}${dest}`, 'edit')) return
      if (type === 'lock') sound(masks[code] & (16 << slot) ? 'unlock' : 'lock')
      return
    }
    case 'launch':
    case 'resume':
    case 'resumePoint': {
      if (command.type !== 'resumePoint') menu.discardOnLaunch()
      setMode('requested', code)
      const action = command.type === 'launch' ? 'launch' : 'resume'
      const slot = command.type === 'resume' ? ` ${command.slot} ${command.id}` : ''
      sendRequest(`${action} ${target}${slot} ${display}`, action === 'launch' ? 'failed' : 'resume')
    }
  }
}

function show(screen: Screen) {
  if (currentScreen === screen) return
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
  transitions.finishOpening()
  clearError()
  currentScreen = screen
  label.dataset.state = screen
  settings = new MiniSettings()
  clearRegionTimer()
  masks = {}
  menu?.destroy()
  menu = undefined
  pendingKeys = []
  touch.reset()
  setMode(preview ? 'menu' : 'sync')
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
  if (!isModel(screen)) {
    if (label.textContent !== screens[screen]) label.textContent = screens[screen]
    return
  }
  region = preview?.readRegion(screen) ?? regions[screen][0]
  label.textContent = 'Загрузка меню…'
  void loadMenu(screen, attempt)
  prepareAudio()
}

async function loadMenu(screen: Model, attempt: number) {
  try {
    const { art, games } = await preload(screen)
    if (attempt !== loadAttempt) return
    menu = new Menu(canvas, art, games, request)
    applySettings(screen)
    if (preview?.saver) menu.previewSaver()
    menu.setRegion(region)
    menu.setMasks(masks)
    updateMenu()
    for (const key of pendingKeys) {
      if (mode !== 'menu') break
      if (key.down) transitions.finishOpening()
      input(key.button, key.down, key.player)
    }
    pendingKeys = []
  } catch (error) {
    if (attempt !== loadAttempt) return
    console.error(error)
    menu?.destroy()
    menu = undefined
    canvas.hidden = true
    transitions.finishOpening()
    label.hidden = false
    label.textContent = 'Не удалось загрузить меню. Повторяем…'
    // Heartbeats repeat the model, but the service only sends a mode when
    // it changes. Keep the confirmed mode, region and point across retries.
    loadRetry = window.setTimeout(() => void loadMenu(screen, attempt), 1500)
  }
}

function disconnect() {
  menu?.save()
  settings = new MiniSettings()
  setMode('sync')
  // Standby has no Menu instance to stop the audio monitor on pagehide.
  music(false)
  window.clearTimeout(retry)
  clearRegionTimer()
  connection.close()
}

function connect() {
  disconnect()
  if (document.hidden) return
  if (menu || !currentScreen) {
    label.textContent = 'Подключение к MiSTer…'
    label.hidden = false
  }
  if (!standby.hidden) prepareAudio()
  if (preview) {
    setMode('menu')
    show(preview.screen)
    if (preview.session) setMode('playing', preview.session.code)
    if (preview.tune && preview.session?.code) {
      confirmRegion('dendy')
      receive(`dendy-tune ${preview.session.code} 1 0 0 0 0 0`)
    }
    return
  }
  // A wakeup can reuse the same menu. Start each socket with Japan in
  // case a legacy Famicom service sends no region before the first mode.
  if (region === 'dendy') confirmRegion('jp')
  connection.open({
    waitingForMode: () => mode === 'sync' && isModel(currentScreen) ? currentScreen : undefined,
    receive,
    lost() {
      disconnect()
      show('disconnected')
      retry = window.setTimeout(connect, 1500)
    },
  })
}

function input(button: string, down: boolean, player: number) {
  if (transitions.stage) return
  if (manual) {
    if (down) manual.input(button)
    return
  }
  if (down) touch.cancel()
  menu?.input(button, down, player)
}

function receiveKey(message: string) {
  if (mode !== 'menu' || !isModel(currentScreen)) return
  const key = parseKey(message)
  if (!key) return
  if (key.down) transitions.finishOpening()
  window.dispatchEvent(new CustomEvent('classic-input', { detail: key }))
  if (menu) input(key.button, key.down, key.player)
  else if (pendingKeys.length < 64) pendingKeys.push(key)
}

function receiveSlots(message: string) {
  const result = parseSlots(message, suspended, menu?.code)
  if (!result) return
  const { code, slots } = result
  masks[code] = slotMask(slots)
  menu?.setMasks(masks)
  if (menu?.code === code && slotsCode === code) menu.receiveSlots(slots)
}

function confirmEdit(message: string) {
  if (!menu?.pendingEdit) return
  const { code, type, id } = menu.pendingEdit
  if (message !== `edited ${code} ${type} ${id}`) return
  window.clearTimeout(requestTimeout)
  menu.pendingEdit = undefined
  menu.save()
  clearError()
  if (type !== 'lock') sound('click')
}

function receivePoint(model: Model, message: string) {
  const next = parsePoint(message)
  if (next === undefined) return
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
    if (transitions.stage !== 'launch') menu?.setPoint()
    return
  }
  // The server sends its point before MENU, including on reconnect.
  // A repeated snapshot must not steal focus after the user moved away.
  const fresh = mode === 'playing' || next.code !== suspended?.code || next.seconds !== suspended.seconds
  suspended = { ...next, model }
  if (fresh) {
    returnGame = { model, code: next.code }
    if (mode === 'menu') updateMenu()
  } else if (mode === 'menu') menu?.setPoint(next)
}

function receiveMenu(code: string) {
  // A menu heartbeat may already be in flight when we send launch.
  if (mode === 'requested') return
  // Only restore a missed launch once, before the next manual selection.
  if (mode !== 'menu' && isModel(currentScreen) && gameCode.test(code) && code !== lastReturn) {
    returnGame = { model: currentScreen, code }
  }
  setMode('menu')
}

function receive(message: string) {
  if (message === 'menu') return receiveMenu('')
  if (message === 'dendy-tune-failed' || message.startsWith('dendy-tune ')) {
    if (mode === 'playing' && currentScreen === 'famicom' && region === 'dendy' && launchCode) {
      tune.receive(message, launchCode)
    }
    return
  }
  // Only single words announce a screen. Ignore unknown event types.
  const separator = message.indexOf(' ')
  if (separator < 0) return show(parseState(message))
  const event = message.slice(0, separator)
  const payload = message.slice(separator + 1)
  const model = currentScreen
  switch (event) {
    case 'menu': return receiveMenu(payload)
    case 'launching': return setMode('launching', payload)
    case 'playing': return setMode('playing', payload)
    case 'error': return handleError(payload)
    case 'key': return receiveKey(message)
    case 'disk': return receiveDisk(message)
    case 'edited': return confirmEdit(message)
    case 'slots': return receiveSlots(message)
    case 'masks': {
      const next = parseMasks(payload)
      if (!next) return
      masks = next
      menu?.setMasks(masks)
      return
    }
    case 'point':
      if (isModel(model)) receivePoint(model, message)
      return
    case 'settings':
      if (isModel(model)) receiveSettings(model, payload)
      return
    case 'region': {
      if (!isModel(model)) return
      const next = regions[model].find(choice => choice === payload)
      if (next) confirmRegion(next)
    }
  }
}

onSoundChange(ready => {
  speaker.dataset.ready = String(ready)
  speaker.ariaLabel = ready ? 'Звук меню включён' : 'Включить звук меню'
})
speaker.addEventListener('click', unlock)

function wakeAudio() {
  if (mode === 'menu' || !standby.hidden) prepareAudio()
}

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
  if (e.type === 'keydown') transitions.finishOpening()
  input(buttons[e.code], e.type === 'keydown', 3)
}

document.addEventListener('visibilitychange', connect)
window.addEventListener('online', connect)
window.addEventListener('pagehide', disconnect)
window.addEventListener('pageshow', event => {
  if (event.persisted) connect()
  else wakeAudio()
})
window.addEventListener('focus', wakeAudio)
window.addEventListener('blur', () => {
  touch.cancel()
  menu?.release()
})
window.addEventListener('keydown', keyboard)
window.addEventListener('keyup', keyboard)
window.addEventListener('pointerdown', unlock)
window.addEventListener('pointerup', unlock)
window.addEventListener('touchend', unlock, { passive: true })
window.addEventListener('click', event => { if (event.target !== speaker) unlock() })

const touch = bindMenuTouch(canvas, () => {
  if (!menu || manual || transitions.stage || reset.disabled || performance.now() < ignoreTouchesUntil) return
  if (mode === 'menu' || mode === 'playing') return { menu, playing: mode === 'playing' }
}, transitions.finishOpening, () => request({ type: 'manual' }))

// Don't combine coordinates from two layouts into a swipe or game launch.
window.addEventListener('resize', touch.cancel)
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => {
    if (!menu || canvas.hidden || transitions.stage || (mode !== 'menu' && mode !== 'playing')) return
    if (fitCanvas()) {
      touch.cancel()
      if (mode === 'playing') menu.showPlaying(reset, disk)
    }
  }).observe(canvas)
}

connect()
