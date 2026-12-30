import type { Game, Language } from './types.ts'
import type { Region } from './language.ts'

export function manualFile(link?: string | null) {
  if (!link) return
  const local = /^\/classic-mini\/mini\/manuals\/([A-Za-z0-9_-]+\.pdf)$/.exec(link)
  if (local) return local[1]
  if (!link.startsWith('https://') || /[\s\\]/.test(link)) return
  try {
    const url = new URL(link)
    if (!url.username && !url.password) return url.href
  } catch { /* malformed link */ }
}

export function regionalManual(game: Pick<Game, 'europeanManuals'>, region: Region, language: Language) {
  if (region !== 'eu') return
  const links = game.europeanManuals
  return manualFile(links?.[language] ?? links?.default ?? links?.en)
}

// Scans come from the connected console's menu. Only accept a local file
// belonging to this card. Other languages fall back to the English manual.
export function palBooklet(game: Pick<Game, 'code' | 'palBooklets'>, region: Region, language: Language) {
  if (region !== 'eu') return
  const file = game.palBooklets?.[language] ?? game.palBooklets?.en
  if (file?.startsWith(game.code + '-') && /^CLV-P-N[A-Z]{4}-[a-z]{2}-[a-f0-9]{12}\.pdf$/.test(file)) return file
}

// Only our language groups are mutually exclusive. Keep artwork and other
// optional content at the document's default visibility.
export function selectManualLanguage(
  layers: Iterable<[string, { name: string }]> & { setVisibility(id: string, visible: boolean): void },
  language: Language,
) {
  const translations = [...layers].filter(([, group]) => /^lang:[a-z]{2}$/.test(group.name))
  const selected = translations.find(([, group]) => group.name === 'lang:' + language)
    ?? translations.find(([, group]) => group.name === 'lang:en')
  if (!selected) return
  for (const [id] of translations) layers.setVisibility(id, id === selected[0])
}
