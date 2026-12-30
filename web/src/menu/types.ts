import type { Fonts } from './fonts.ts'
import type { WallpaperArt } from './wallpaper.ts'

export type Model = 'nes' | 'famicom'
export type Language = 'ja' | 'en' | 'fr' | 'de' | 'it' | 'es' | 'nl' | 'pt' | 'ru'

export interface Game {
  id: number
  code: string
  name: string
  players: number
  simultaneous: boolean
  releaseDate: string
  saveCount: number
  disk?: boolean
  europeanCover?: boolean
  europeanName?: string | null
  manual?: string | null
  europeanManuals?: Partial<Record<Language | 'default', string>>
  palBooklets?: Partial<Record<Language, string>>
  useEuropeanCover?: boolean
  saveMask?: number
  title: string
  publisher: string
  copyright: string
  playCount?: number
  recent?: number
}

export interface Art {
  model: Model
  wallpaper?: WallpaperArt
  readonly language: Language
  setLanguage(language: Language): void
  fonts: Fonts
  previews: Record<'analog' | 'pixel', HTMLImageElement>
  optionArrows: HTMLImageElement
  cover(game: Game, small?: boolean): HTMLImageElement
  sprite(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, width?: number, height?: number,
         shadow?: boolean): void
  animation(name: string, ms: number): string
  text(key: string): string
}

