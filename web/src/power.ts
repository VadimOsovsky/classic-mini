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

const keys: Record<string, string> = {
  // The menu receives raw Clovercon codes, before MiSTer's uinput remap.
  304: 'A', 305: 'B', 314: 'SELECT', 315: 'START',
  704: '←', 705: '→', 706: '↑', 707: '↓',
}

export function parseKey(message: string) {
  const match = /^key ([12]) (\d+) ([01])$/.exec(message)
  if (!match || !keys[match[2]]) return
  return { player: Number(match[1]), button: keys[match[2]], down: match[3] === '1' }
}

export function parseState(message: string): Screen {
  if (message === 'stopping' || message === 'connecting') return message
  if (message === 'off' || message === 'nes' || message === 'famicom') return message
  return 'unknown'
}
