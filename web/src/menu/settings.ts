import { menuLanguage } from './language.ts'
import type { DisplayMode } from './panel.ts'
import type { Language, Model } from './types.ts'

export type Settings = { language: Language, display: DisplayMode, toggles: boolean[], sort: number }
type Snapshot = Settings | 'missing' | 'error'

export function validToggles(value: unknown): value is boolean[] {
  return Array.isArray(value) && value.length === 3 && value.every(toggle => typeof toggle === 'boolean')
}

function isSettings(model: Model, value: unknown): value is Settings {
  if (!value || typeof value !== 'object') return false
  if (!('language' in value && 'display' in value && 'sort' in value && 'toggles' in value)) return false
  const { language, display, sort, toggles } = value
  const analog = model === 'nes' ? 'av' : 'rf'
  return menuLanguage(model, language) === language &&
    (display === 'rgb' || display === analog) &&
    typeof sort === 'number' && Number.isInteger(sort) && sort >= 0 && sort < 6 &&
    validToggles(toggles)
}

function parseSnapshot(model: Model, payload: string): Snapshot | undefined {
  if (payload === '-') return 'missing'
  if (payload === 'error') return 'error'
  try {
    const value: unknown = JSON.parse(payload)
    if (isSettings(model, value)) return value
  } catch { /* Keep the last complete snapshot. */ }
}

function changedSettings(previous: Settings, next: Settings) {
  const changes: Partial<Settings> = {}
  if (previous.display !== next.display) changes.display = next.display
  if (previous.language !== next.language) changes.language = next.language
  if (next.toggles.some((toggle, i) => toggle !== previous.toggles[i])) changes.toggles = next.toggles
  if (previous.sort !== next.sort) changes.sort = next.sort
  return changes
}

// Each connection starts without a snapshot. Only an explicit '-' from
// the Mini allows the browser to import its local preferences.
export class MiniSettings {
  private snapshot?: Snapshot
  private pending = 0

  get value() { return this.snapshot }

  takeReadError() {
    if (this.snapshot !== 'error') return false
    this.snapshot = undefined
    return true
  }

  receive(model: Model, payload: string) {
    const failed = payload.startsWith('failed ')
    if (failed || payload.startsWith('ok ')) {
      this.pending = Math.max(0, this.pending - 1)
      payload = payload.slice(failed ? 7 : 3)
    }
    // An earlier acknowledgement must not undo the next tap on the language arrow.
    if (this.pending) return { failed, apply: false }
    const snapshot = parseSnapshot(model, payload)
    if (!snapshot) return { failed, apply: false }
    this.snapshot = snapshot
    // After a failed import retry on the next change, never on this reply.
    return { failed, apply: !failed || snapshot !== 'missing' }
  }

  save(model: Model, next: Settings, send: (message: string) => boolean) {
    const previous = this.snapshot
    if (!previous || previous === 'error') return true
    const initial = previous === 'missing'
    const changes = initial ? next : changedSettings(previous, next)
    if (!Object.keys(changes).length) return true
    const command = initial ? 'settings-init' : 'settings'
    if (!send(`${command} ${model} ${JSON.stringify(changes)}`)) return false
    this.snapshot = next
    this.pending++
    return true
  }
}
