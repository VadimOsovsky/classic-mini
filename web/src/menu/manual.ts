import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { assetRoot } from '../connection.ts'
import type { Menu } from './app.ts'
import { manualFile, palBooklet, regionalManual, selectManualLanguage } from './manualLanguage.ts'
import palManuals from './palManuals.json' with { type: 'json' }
import { motionEnabled, slide } from './motion.ts'

const labels = {
  en: ['Previous page', 'Next page', 'Zoom', 'Could not open this manual.'],
  fr: ['Page précédente', 'Page suivante', 'Zoom', 'Impossible d’ouvrir ce manuel.'],
  de: ['Vorherige Seite', 'Nächste Seite', 'Zoom', 'Die Anleitung konnte nicht geöffnet werden.'],
  it: ['Pagina precedente', 'Pagina successiva', 'Zoom', 'Impossibile aprire il manuale.'],
  es: ['Página anterior', 'Página siguiente', 'Zoom', 'No se ha podido abrir el manual.'],
  nl: ['Vorige pagina', 'Volgende pagina', 'Zoomen', 'De handleiding kon niet worden geopend.'],
  pt: ['Página anterior', 'Página seguinte', 'Zoom', 'Não foi possível abrir o manual.'],
  ja: ['前のページ', '次のページ', '拡大・縮小', '説明書を開けませんでした。'],
  ru: ['Предыдущая страница', 'Следующая страница', 'Масштаб', 'Не удалось открыть инструкцию.'],
}

export function openManual(info: ReturnType<Menu['manual']>, revealMenu: () => void, back: () => void) {
  const dialog = document.querySelector('dialog')!
  const stage = dialog.querySelector('section')!
  const status = dialog.querySelector('p')!
  const counter = dialog.querySelector('output')!
  const prev = dialog.querySelector<HTMLButtonElement>('#prev')!
  const next = dialog.querySelector<HTMLButtonElement>('#next')!
  const zoom = dialog.querySelector<HTMLButtonElement>('#zoom')!
  const exit = dialog.querySelector<HTMLButtonElement>('#back')!
  const [previous, following, scale, error] = labels[info.language]
  dialog.lang = info.language
  dialog.querySelector('strong')!.textContent = info.title
  dialog.querySelector('span')!.textContent = exit.ariaLabel = info.back
  prev.ariaLabel = previous
  next.ariaLabel = following
  zoom.ariaLabel = scale
  prev.disabled = next.disabled = zoom.disabled = true
  counter.textContent = ''
  status.textContent = motionEnabled() ? '' : '…'
  let loading: PDFDocumentLoadingTask | undefined
  let pdf: PDFDocumentProxy | undefined
  let layers: ReturnType<PDFDocumentProxy['getOptionalContentConfig']> | undefined
  let rendering: RenderTask | undefined
  let number = 0
  let visiblePage = 0
  let version = 0
  let closed = false
  let closing = false
  let panel: Animation | undefined
  let sheet: HTMLCanvasElement | undefined
  let sheetMotion: Animation | undefined
  const editions: Record<string, { url: string }> = palManuals
  const pal = info.region === 'eu' ? editions[info.code] : undefined
  const base = info.europeanManuals === undefined ? info.code + '.pdf' : manualFile(info.manual)
  const booklet = info.europeanManuals !== undefined ? regionalManual(info, info.region, info.language)
    : pal ? new URL(pal.url).pathname.split('/').pop() : palBooklet(info, info.region, info.language)
  let usePal = !!booklet

  function magnify(on: boolean) {
    stage.classList.toggle('zoom', on)
    zoom.ariaPressed = String(on)
    stage.scrollTop = 0
    stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2
  }

  function toggleZoom() {
    if (!sheet || zoom.disabled) return
    const on = !stage.classList.contains('zoom')
    if (!motionEnabled()) return magnify(on)
    // Lay out the real scroll area first, then interpolate from the visible
    // sheet, including any pan or unfinished zoom.
    const from = sheet.getBoundingClientRect()
    sheetMotion?.cancel()
    magnify(on)
    const to = sheet.getBoundingClientRect()
    if (!to.width || !from.width) return
    const dx = from.left - to.left, dy = from.top - to.top
    const ratio = from.width / to.width
    sheetMotion = slide(sheet, t => ({
      transform: `translate(${dx * (1 - t)}px, ${dy * (1 - t)}px) scale(${ratio + (1 - ratio) * t})`,
    }))
  }

  function failed(reason: unknown) {
    if (closed || closing) return
    if (usePal && base) {
      usePal = false
      version++
      void loading?.destroy()
      pdf = layers = rendering = undefined
      visiblePage = number = 0
      prev.disabled = next.disabled = zoom.disabled = true
      counter.textContent = ''
      void openFile(base)
      return
    }
    console.warn('Manual', info.code, reason)
    status.hidden = false
    status.textContent = error
    stage.replaceChildren(status)
    zoom.disabled = true
  }

  async function show(pageNumber: number) {
    if (closing || !pdf || pageNumber < 1 || pageNumber > pdf.numPages) return
    const current = ++version
    rendering?.cancel()
    number = pageNumber
    prev.disabled = number === 1
    next.disabled = number === pdf.numPages
    counter.textContent = number + ' / ' + pdf.numPages
    try {
      const page = await pdf.getPage(number)
      if (current !== version) return
      // Keep just the visible sheet and the one being drawn in memory.
      const canvas = document.createElement('canvas')
      const size = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 2048 / Math.max(size.width, size.height) })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      canvas.style.setProperty('--ratio', String(canvas.width / canvas.height))
      layers ??= pdf.getOptionalContentConfig().then(config => {
        selectManualLanguage(config, info.language)
        return config
      })
      rendering = page.render({ canvas, viewport, optionalContentConfigPromise: layers })
      try {
        await rendering.promise
      } finally {
        page.cleanup()
      }
      if (current !== version) return
      rendering = undefined
      sheetMotion?.cancel()
      sheet = canvas
      stage.replaceChildren(status, canvas)
      status.hidden = true
      zoom.disabled = false
      magnify(stage.classList.contains('zoom'))
      const direction = visiblePage ? Math.sign(number - visiblePage) : 0
      visiblePage = number
      sheetMotion = slide(canvas, t => {
        const offset = 36 * (1 - t)
        return { transform: direction ? `translateX(${direction * offset}px)` : `translateY(${offset}px)` }
      })
    } catch (reason) {
      if (current === version) failed(reason)
    }
  }

  function dismiss() {
    if (closing) return
    closing = true
    version++
    rendering?.cancel()
    revealMenu()
    if (!panel) return back()
    // Keep the dialog modal and the last page intact until it clears the
    // menu. Reversing mid-entry starts from its current visible position.
    panel.onfinish = back
    panel.reverse()
  }

  function input(button: string) {
    if (closing) return
    if (button === 'B') return dismiss()
    if (button === 'A') return toggleZoom()
    if (stage.classList.contains('zoom')) {
      const x = button === '←' ? -1 : button === '→' ? 1 : 0
      const y = button === '↑' ? -1 : button === '↓' ? 1 : 0
      stage.scrollBy(x * stage.clientWidth * 0.6, y * stage.clientHeight * 0.6)
      return
    }
    if (button === '←') void show(number - 1)
    if (button === '→') void show(number + 1)
  }

  exit.onclick = dismiss
  prev.onclick = () => void show(number - 1)
  next.onclick = () => void show(number + 1)
  zoom.onclick = () => input('A')
  dialog.oncancel = event => { event.preventDefault(); dismiss() }
  let swipe: PointerEvent | undefined
  stage.onpointerdown = event => {
    swipe = event.isPrimary && !stage.classList.contains('zoom') ? event : undefined
  }
  stage.onpointerup = event => {
    if (!swipe || swipe.pointerId !== event.pointerId) return
    const dx = event.clientX - swipe.clientX
    const dy = event.clientY - swipe.clientY
    swipe = undefined
    if (Math.abs(dx) > Math.max(40, Math.abs(dy))) input(dx < 0 ? '→' : '←')
  }
  dialog.showModal()
  magnify(false)
  // Hold the offscreen position until the reverse finish event closes the dialog.
  panel = slide(dialog, t => ({ transform: `translateY(${(t - 1) * 100}%)` }), 'both')
  // Loading the PDF engine must never delay booting the carousel.
  async function openFile(file: string) {
    try {
      const { loadManual } = await import('./pdf.ts')
      if (closed || closing) return
      loading = loadManual(file, assetRoot)
      pdf = await loading.promise
      if (!closed && !closing) await show(1)
    } catch (reason) { failed(reason) }
  }
  const file = booklet ?? base
  if (file) void openFile(file)
  else failed(Error('Missing manual link'))

  return {
    input,
    get closing() { return closing },
    close() {
      closed = true
      dialog.close()
      if (panel) {
        panel.onfinish = null
        panel.cancel()
      }
      sheetMotion?.cancel()
      version++
      rendering?.cancel()
      void loading?.destroy()
      exit.onclick = prev.onclick = next.onclick = zoom.onclick = null
      stage.onpointerdown = stage.onpointerup = dialog.oncancel = null
      status.hidden = false
      stage.replaceChildren(status)
    },
  }
}
