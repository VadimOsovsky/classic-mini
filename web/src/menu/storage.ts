import { menuLanguage } from './language.ts'
import type { Navigation, Selection } from './navigation.ts'
import { validDendyDisplay, validToggles, type Settings } from './settings.ts'
import type { Game, Model } from './types.ts'

type History = Record<string, { playCount: number, recent: number }>
type StoredMenu = Selection & Partial<Settings> & {
  history?: History
  cursors?: Record<string, number>
}

const storageKey = (model: Model) => 'classic-mini.' + model

function readMenu(model: Model): StoredMenu {
  // Match the observed Famicom catalogue order until the user chooses another.
  const sort = model === 'famicom' ? 1 : 0
  try {
    const saved = localStorage.getItem(storageKey(model))
    if (saved) return { sort, ...JSON.parse(saved) }
  } catch { /* Storage may be disabled in a private tab. */ }
  return { sort }
}

function localDisplay(model: Model, display: unknown): Settings['display'] {
  // Earlier clients stored both consoles' analog setting as 'rf'.
  if (model === 'nes' && (display === 'av' || display === 'rf')) return 'av'
  if (model === 'famicom' && display === 'rf') return 'rf'
  return 'rgb'
}

function counter(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function loadMenuState(model: Model, games: readonly Game[]) {
  const saved = readMenu(model)
  const cursors: Record<string, number> = {}
  const catalogue = games.map(game => {
    const slot = saved.cursors?.[game.code]
    if (slot !== undefined && Number.isInteger(slot) && slot >= 0 && slot < 4) cursors[game.code] = slot
    const history = saved.history?.[game.code]
    return { ...game, playCount: counter(history?.playCount), recent: counter(history?.recent) }
  })
  return {
    catalogue,
    cursors,
    selection: { code: saved.code, offset: saved.offset, sort: saved.sort },
    language: menuLanguage(model, saved.language),
    options: {
      display: localDisplay(model, saved.display),
      ...(validDendyDisplay(model, saved.dendyDisplay) ? { dendyDisplay: saved.dendyDisplay } : {}),
      toggles: validToggles(saved.toggles) ? saved.toggles : [true, false, false],
    },
  }
}

// Keep preferences locally only for settings the connected Mini cannot store.
export function saveMenuState(model: Model, nav: Navigation, settings?: Partial<Settings>) {
  const { games, index, offset } = nav
  const history: History = {}
  for (const { code, playCount, recent } of games) {
    if (playCount && recent) history[code] = { playCount, recent }
  }
  const state = { code: games[index].code, offset, history, cursors: nav.panel.cursors, ...settings }
  try {
    localStorage.setItem(storageKey(model), JSON.stringify(state))
  } catch { /* Keep selection in memory. */ }
}
