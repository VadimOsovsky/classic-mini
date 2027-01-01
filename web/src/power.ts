import type { Model } from './menu/types.ts'

const poweredOff = 'консоль выключена'

export const screens = {
  off: poweredOff,
  stopping: 'SHUTTING DOWN...',
  connecting: poweredOff,
  nes: 'NES Classic Mini',
  famicom: 'Famicom Mini',
  unknown: 'модель консоли не определена',
  disconnected: 'нет связи с MiSTer',
}

export type Screen = keyof typeof screens

export function errorText(reason: string, screen?: Screen) {
  switch (reason) {
    case 'unavailable': return 'Игра недоступна'
    case 'settings-read': return 'Не удалось прочитать настройки Mini'
    case 'settings': return 'Не удалось сохранить настройки на Mini'
    case 'region': return screen === 'famicom'
      ? 'Не удалось сменить регион Famicom на MiSTer'
      : 'Не удалось сменить регион. Проверьте PAL-каталог на MiSTer'
    case 'region-point': return 'Для смены региона на паузе обновите службу MiSTer'
    case 'disk': return 'Не удалось перевернуть дискету'
    case 'full': return 'Нет свободного служебного слота MiSTer'
    case 'slots': return 'Не удалось загрузить сохранения'
    case 'save': return 'Не удалось сохранить точку'
    case 'edit': return 'Не удалось изменить точку'
    case 'suspend': return 'Не удалось создать временную точку'
    case 'resume': return 'Не удалось продолжить игру'
    case 'busy': return 'MiSTer занят'
    case 'not-ready': return 'Консоль не готова'
    default: return 'Не удалось запустить игру'
  }
}

export function isModel(screen: string | undefined): screen is Model {
  return screen === 'nes' || screen === 'famicom'
}

export type Key = { player: number, button: string, down: boolean }

const keys: Record<string, string> = {
  // The menu receives raw Clovercon codes, before MiSTer's uinput remap.
  304: 'A', 305: 'B', 314: 'SELECT', 315: 'START',
  704: '←', 705: '→', 706: '↑', 707: '↓',
}

export function parseKey(message: string): Key | undefined {
  const match = /^key ([12]) (\d+) ([01])$/.exec(message)
  if (!match || !keys[match[2]]) return
  return { player: Number(match[1]), button: keys[match[2]], down: match[3] === '1' }
}

export function parseState(message: string): Screen {
  if (message === 'stopping' || message === 'connecting') return message
  if (message === 'off' || isModel(message)) return message
  return 'unknown'
}
