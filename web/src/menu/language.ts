import type { Language, Model } from './types.ts'

export const regions = { nes: ['us', 'eu'], famicom: ['jp', 'dendy'] } as const
export type Region = typeof regions[Model][number]

export const nesLabels = {
  en: ['Menu language', 'Game region', 'USA', 'Europe'],
  fr: ['Langue du menu', 'Région des jeux', 'USA', 'Europe'],
  de: ['Menüsprache', 'Spielregion', 'USA', 'Europa'],
  it: ['Lingua del menu', 'Regione dei giochi', 'USA', 'Europa'],
  es: ['Idioma del menú', 'Región de los juegos', 'USA', 'Europa'],
  nl: ['Menutaal', 'Spelregio', 'USA', 'Europa'],
  pt: ['Idioma do menu', 'Região dos jogos', 'USA', 'Europa'],
  ru: ['Язык меню', 'Регион игр', 'США', 'Европа'],
} as const

const famicomLabels = {
  ja: ['メニューの言語', 'ゲームのリージョン', '日本', 'デンディー'],
  en: ['Menu language', 'Game region', 'Japan', 'Dendy'],
  ru: ['Язык меню', 'Регион игр', 'Япония', 'Денди'],
} as const

export function regionLabels(model: Model, language: Language) {
  if (model === 'famicom') return famicomLabels[language === 'ja' || language === 'ru' ? language : 'en']
  return nesLabels[language === 'ja' ? 'en' : language]
}

export const regionHint: Record<Language, string> = {
  ja: 'リージョンを変更すると、未保存の中断ポイントが消えます。',
  en: 'Changing the region will discard your unsaved suspend point.',
  fr: 'Changer de région effacera le point de suspension non enregistré.',
  de: 'Beim Regionswechsel geht der ungespeicherte Fortsetzungspunkt verloren.',
  it: 'Cambiando regione perderai il punto di sospensione non salvato.',
  es: 'Si cambias de región, perderás el punto de suspensión sin guardar.',
  nl: 'Als je van regio wisselt, verlies je het niet-opgeslagen onderbrekingspunt.',
  pt: 'Se mudares de região, perderás o ponto de suspensão não guardado.',
  ru: 'При смене региона временное сохранение пропадёт.',
}

const europeanTitles: Record<string, string> = {
  'CLV-P-NXCOE': 'Probotector',
  'CLV-P-NABVE': 'Probotector II - Return of the Evil Forces',
  'CLV-P-NACBE': 'Shadow Warriors',
}

export function regionalTitle(code: string, region: Region, name?: string | null) {
  // Only legacy menus lack the field. Explicit null means the same title.
  if (region === 'eu') return name === undefined ? europeanTitles[code] : name ?? undefined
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
