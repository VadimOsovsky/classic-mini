import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { selectManualLanguage } from './manualLanguage.ts'
import type { Language } from './types.ts'

type Page = { canvas: HTMLCanvasElement, ratio: number }
type Entry = {
  pending?: Promise<Page | undefined>
  task?: RenderTask
  ready?: Page
}

// A turn can promote an in-flight prefetch to the visible page. Both callers
// share the render, including its language layers, until it leaves the window.
export class ManualPages {
  private entries = new Map<number, Entry>()
  private detail?: Entry
  private layers?: ReturnType<PDFDocumentProxy['getOptionalContentConfig']>
  private language: Language
  private pdf: PDFDocumentProxy

  constructor(pdf: PDFDocumentProxy, language: Language) {
    this.pdf = pdf
    this.language = language
  }

  peek(n: number) { return this.entries.get(n)?.ready }

  get(n: number) {
    const existing = this.entries.get(n)
    if (existing) return existing.pending!
    const entry: Entry = {}
    this.entries.set(n, entry)
    entry.pending = this.render(n, entry)
    return entry.pending
  }

  // A zoom render belongs only to the current view, never to its neighbours.
  detailPage(n: number, resolution: number) {
    this.cancelDetail()
    this.detail = {}
    return this.render(n, this.detail, resolution)
  }

  cancelDetail() {
    this.detail?.task?.cancel()
    this.detail = undefined
  }

  private async render(n: number, entry: Entry, resolution?: number) {
    const current = () => (resolution ? this.detail : this.entries.get(n)) === entry
    let canvas: HTMLCanvasElement | undefined
    try {
      const page = await this.pdf.getPage(n)
      if (!current()) return
      try {
        const size = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: (resolution ?? 2048) / Math.max(size.width, size.height) })
        canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        this.layers ??= this.pdf.getOptionalContentConfig().then(config => {
          selectManualLanguage(config, this.language)
          return config
        })
        entry.task = page.render({ canvas, viewport, optionalContentConfigPromise: this.layers })
        await entry.task.promise
        if (current()) return entry.ready = { canvas, ratio: size.width / size.height }
      } finally {
        entry.task = undefined
        page.cleanup()
      }
    } catch (reason) {
      if (current()) {
        if (!resolution) this.entries.delete(n)
        throw reason
      }
    } finally {
      if (canvas && !entry.ready) canvas.width = 0
    }
  }

  prefetch(n: number) {
    if (n < 1 || n > this.pdf.numPages) return
    // A speculative failure must not replace the current page or edition.
    void this.get(n).catch(() => {})
  }

  retain(center?: number, visible?: number) {
    this.cancelDetail()
    for (const [n, entry] of this.entries) {
      if (center !== undefined && (Math.abs(n - center) <= 1 || n === visible)) continue
      this.entries.delete(n)
      entry.task?.cancel()
      if (entry.ready) entry.ready.canvas.width = 0
    }
  }
}
