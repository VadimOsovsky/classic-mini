import type { Language, Model } from './types.ts'

export type Region = 'us' | 'eu'

export const nesLabels = {
  en: ['Menu language', 'Game region', 'America', 'Europe'],
  fr: ['Langue du menu', 'Région des jeux', 'Amérique', 'Europe'],
  de: ['Menüsprache', 'Spielregion', 'Amerika', 'Europa'],
  it: ['Lingua del menu', 'Regione dei giochi', 'America', 'Europa'],
  es: ['Idioma del menú', 'Región de los juegos', 'América', 'Europa'],
  nl: ['Menutaal', 'Spelregio', 'Amerika', 'Europa'],
  pt: ['Idioma do menu', 'Região dos jogos', 'América', 'Europa'],
  ru: ['Язык меню', 'Регион игр', 'Америка', 'Европа'],
} as const

const europeanTitles: Record<string, string> = {
  'CLV-P-NABVE': 'Probotector II - Return of the Evil Forces',
  'CLV-P-NACBE': 'Shadow Warriors',
}

export function regionalTitle(code: string, region: Region) {
  return region === 'eu' ? europeanTitles[code] : undefined
}

const choices: Record<Model, readonly Language[]> = {
  famicom: ['ja', 'en', 'ru'],
  nes: ['en', 'fr', 'de', 'it', 'es', 'nl', 'pt', 'ru'],
}

const names = {
  ja: '日本語', en: 'English', fr: 'Français', de: 'Deutsch', it: 'Italiano',
  es: 'Español', nl: 'Nederlands', pt: 'Português (Europeu)', ru: 'Русский',
}

export const returnToMenu = {
  ja: 'メニューにもどる',
  en: 'Return to Menu',
  fr: 'Retour au menu',
  de: 'Zurück zum Menü',
  it: 'Torna al menu',
  es: 'Volver al menú',
  nl: 'Terug naar menu',
  pt: 'Voltar ao menu',
  ru: 'Вернуться в меню',
} as const

export const displayNames = {
  ja: { pixel: 'ピクセル', analog: 'アナログ' },
  en: { pixel: 'Pixel', analog: 'Analog' },
  fr: { pixel: 'Pixel', analog: 'Analogique' },
  de: { pixel: 'Pixel', analog: 'Analog' },
  it: { pixel: 'Pixel', analog: 'Analogico' },
  es: { pixel: 'Píxel', analog: 'Analógico' },
  nl: { pixel: 'Pixel', analog: 'Analoog' },
  pt: { pixel: 'Píxel', analog: 'Analógico' },
  ru: { pixel: 'Пиксельный', analog: 'Аналоговый' },
} as const

export function languageChoices(model: Model) {
  return choices[model]
}

export function languageName(language: Language) {
  return names[language]
}

export function menuLanguage(model: Model, saved: unknown): Language {
  const options = languageChoices(model)
  return options.find(lang => lang === saved) ?? options[0]
}
