import type { GameCommand, Menu } from './menu/app.ts'
import { regions, type Region } from './menu/language.ts'
import type { SuspendPoint } from './menu/suspend.ts'
import type { Model } from './menu/types.ts'
import { isModel, type Screen } from './power.ts'

function regionKey(model: Model) {
  return model === 'nes' ? 'classic-mini.preview.region' : 'classic-mini.preview.famicom.region'
}

function readRegion(model: Model) {
  const [first, second] = regions[model]
  try {
    if (localStorage.getItem(regionKey(model)) === second) return second
  } catch { /* Storage may be disabled in a private tab. */ }
  return first
}

function saveRegion(model: Model, region: Region) {
  try { localStorage.setItem(regionKey(model), region) } catch { /* private tab */ }
}

// Even an unsupported preview URL must never open a live connection.
export function createPreview(search: string, development: boolean) {
  const params = new URLSearchParams(search)
  const requested = params.get('preview')
  if (requested === null) return
  const screen: Screen = development && (isModel(requested) || requested === 'stopping' || requested === 'off')
    ? requested : 'unknown'
  const saver = development && params.get('saver') === '1'
  const tune = screen === 'famicom' && params.get('tune') === '1'

  // The URL seeds the initial game only. Reconnecting resumes the most recent launch.
  let session = params.get('playing') === '1'
    ? { code: params.get('game') ?? undefined, started: performance.now() }
    : undefined

  function request(menu: Menu, command: GameCommand, point?: SuspendPoint) {
    if (command.type === 'slots') menu.setSlots([null, null, null, null])
    if (command.type !== 'launch' && command.type !== 'resumePoint') return false
    const seconds = command.type === 'resumePoint' ? point?.seconds ?? 0 : 0
    session = { code: menu.code, started: performance.now() - seconds * 1000 }
    if (command.type === 'launch') menu.discardOnLaunch()
    return true
  }

  function pause(model: Model, code: string) {
    const since = performance.now()
    const seconds = session ? Math.floor((since - session.started) / 1000) : 0
    session = undefined
    return { model, code, since, seconds }
  }

  return { screen, saver, tune, get session() { return session }, request, pause, readRegion, saveRegion }
}
