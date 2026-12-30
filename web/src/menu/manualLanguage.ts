import type { Language } from './types.ts'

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
