import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { assetRoot } from '../connection.ts'
import type { Menu } from './app.ts'
import { ManualGestures } from './manualGestures.ts'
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
  const gestures = new ManualGestures()
  const events = new AbortController()
  const { signal } = events
  let ratio = 1
  let sheetMotion: Animation | undefined
  let coast = 0
  let sharpen = 0
  const editions: Record<string, { url: string }> = palManuals
  const pal = info.region === 'eu' ? editions[info.code] : undefined
  const base = info.europeanManuals === undefined ? info.code + '.pdf' : manualFile(info.manual)
  const booklet = info.europeanManuals !== undefined ? regionalManual(info, info.region, info.language)
    : pal ? new URL(pal.url).pathname.split('/').pop() : palBooklet(info, info.region, info.language)
  let usePal = !!booklet

  function paint() {
    if (!sheet) return
    const { x, y, scale } = gestures.view
    sheet.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
    if (zoom.ariaPressed !== String(gestures.zoomed)) {
      stage.classList.toggle('zoom', gestures.zoomed)
      zoom.ariaPressed = String(gestures.zoomed)
    }
  }

  function stopMotion(interrupt = false) {
    cancelAnimationFrame(coast)
    clearTimeout(sharpen)
    // A touch can interrupt a zoom or page entry at any point.
    if (interrupt && sheet && sheetMotion?.playState === 'running') {
      const m = new DOMMatrix(getComputedStyle(sheet).transform)
      gestures.view = gestures.bounded({ x: m.e, y: m.f, scale: m.a })
    }
    sheetMotion?.cancel()
    sheetMotion = undefined
  }

  function settle(from?: string) {
    if (!sheet) return
    paint()
    const transform = sheet.style.transform
    if (from && from !== transform && motionEnabled()) {
      sheetMotion = sheet.animate([{ transform: from }, { transform }],
        { duration: 200, easing: 'cubic-bezier(.16, 1, .3, 1)' })
    }
    // Render once the fingers have stopped. Limit the backing store on tablets.
    clearTimeout(sharpen)
    if (!gestures.zoomed) return
    sharpen = window.setTimeout(() => {
      if (!sheet || !gestures.zoomed || rendering || number !== visiblePage || closing || closed) return
      const longest = Math.max(gestures.width, gestures.height)
      const pixels = longest * gestures.view.scale * window.devicePixelRatio
      const limit = Math.min(4096, Math.sqrt(9_000_000 * Math.max(ratio, 1 / ratio)))
      const target = Math.min(limit, Math.ceil(pixels / 512) * 512)
      if (target > Math.max(sheet.width, sheet.height) * 1.1) void show(number, target)
    }, 300)
  }

  function layout(reason: 'page' | 'resize' | 'detail') {
    if (!sheet || !stage.clientWidth || !stage.clientHeight) return
    // A detail render can finish in the middle of a new gesture.
    if (reason !== 'detail') gestures.layout(stage.clientWidth, stage.clientHeight, ratio, reason === 'page')
    sheet.style.width = gestures.width + 'px'
    sheet.style.height = gestures.height + 'px'
    if (gestures.active) paint()
    else settle()
  }

  function cancelGesture() {
    stopMotion()
    gestures.cancel()
    paint()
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

  async function show(pageNumber: number, resolution?: number) {
    if (closed || closing || !pdf || pageNumber < 1 || pageNumber > pdf.numPages) return
    const current = ++version
    rendering?.cancel()
    if (!resolution && gestures.active) cancelGesture()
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
      const viewport = page.getViewport({ scale: (resolution ?? 2048) / Math.max(size.width, size.height) })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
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
      const previous = sheet
      if (resolution && !gestures.zoomed) return
      if (!resolution) cancelGesture()
      sheet = canvas
      stage.replaceChildren(status, canvas)
      // Release the previous bitmap immediately on memory-limited tablets.
      if (previous) previous.width = 0
      if (resolution) return layout('detail')
      ratio = size.width / size.height
      status.hidden = true
      zoom.disabled = false
      layout('page')
      const direction = visiblePage ? Math.sign(number - visiblePage) : 0
      visiblePage = number
      const transform = canvas.style.transform
      sheetMotion = slide(canvas, t => {
        const offset = 36 * (1 - t)
        return { transform: (direction ? `translateX(${direction * offset}px) ` : `translateY(${offset}px) `) + transform }
      })
    } catch (reason) {
      if (current !== version) return
      rendering = undefined
      if (!resolution) failed(reason)
      else console.warn('Manual detail', info.code, reason)
    }
  }

  function dismiss() {
    if (closing) return
    closing = true
    cancelGesture()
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
    if (!sheet || zoom.disabled) return
    if (button === 'A') {
      cancelGesture()
      gestures.toggle()
      return settle(sheet.style.transform)
    }
    if (gestures.zoomed) {
      const x = button === '←' ? -1 : button === '→' ? 1 : 0
      const y = button === '↑' ? -1 : button === '↓' ? 1 : 0
      if (!x && !y) return
      cancelGesture()
      gestures.pan(-x * stage.clientWidth * 0.6, -y * stage.clientHeight * 0.6)
      return settle(sheet.style.transform)
    }
    if (button === '←') void show(number - 1)
    if (button === '→') void show(number + 1)
  }

  exit.onclick = dismiss
  prev.onclick = () => void show(number - 1)
  next.onclick = () => void show(number + 1)
  zoom.onclick = () => input('A')
  dialog.oncancel = event => { event.preventDefault(); dismiss() }
  let originX = 0, originY = 0
  function contact(event: PointerEvent) {
    return { x: event.clientX - originX, y: event.clientY - originY, time: event.timeStamp }
  }

  function glide(vx: number, vy: number) {
    let last = performance.now()
    function tick(now: number) {
      const dt = Math.max(0, now - last)
      last = now
      const decay = Math.exp(-dt / 170)
      const { x, y } = gestures.view
      gestures.pan(vx * 170 * (1 - decay), vy * 170 * (1 - decay))
      vx = gestures.view.x === x && dt ? 0 : vx * decay
      vy = gestures.view.y === y && dt ? 0 : vy * decay
      paint()
      if (Math.hypot(vx, vy) > 0.02) coast = requestAnimationFrame(tick)
    }
    coast = requestAnimationFrame(tick)
  }

  stage.addEventListener('pointerdown', event => {
    if (closing || !sheet || zoom.disabled || event.button !== 0) return
    if (!gestures.active) {
      stopMotion(true)
      const rect = stage.getBoundingClientRect()
      originX = rect.left + rect.width / 2
      originY = rect.top + rect.height / 2
    }
    stage.setPointerCapture(event.pointerId)
    gestures.down(event.pointerId, contact(event))
    paint()
  }, { signal })
  stage.addEventListener('pointermove', event => {
    if (!gestures.active) return
    gestures.move(event.pointerId, contact(event))
    paint()
  }, { signal })
  stage.addEventListener('pointerup', event => {
    if (!sheet || !gestures.has(event.pointerId)) return
    const result = gestures.up(event.pointerId, contact(event))
    if (gestures.active) return paint()
    settle(sheet.style.transform)
    if (result?.turn) void show(number + result.turn)
    else if (result?.velocity && motionEnabled()) glide(result.velocity.x, result.velocity.y)
  }, { signal })
  stage.addEventListener('pointercancel', cancelGesture, { signal })
  stage.addEventListener('lostpointercapture', event => {
    // Implicit release after pointerup must not cancel the other finger.
    if (gestures.has(event.pointerId)) cancelGesture()
  }, { signal })
  stage.addEventListener('wheel', event => {
    if (closing || !sheet || zoom.disabled || gestures.active) return
    event.preventDefault()
    cancelGesture()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1
    if (event.ctrlKey) {
      const rect = stage.getBoundingClientRect()
      gestures.zoom(gestures.view.scale * Math.exp(-event.deltaY * unit / 300), {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      })
    } else gestures.pan(-event.deltaX * unit, -event.deltaY * unit)
    settle()
  }, { signal, passive: false })
  window.addEventListener('blur', cancelGesture, { signal })
  const observer = new ResizeObserver(() => {
    cancelGesture()
    layout('resize')
  })
  dialog.showModal()
  observer.observe(stage)
  stage.classList.remove('zoom')
  zoom.ariaPressed = 'false'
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
      observer.disconnect()
      events.abort()
      cancelGesture()
      dialog.close()
      if (panel) {
        panel.onfinish = null
        panel.cancel()
      }
      version++
      rendering?.cancel()
      void loading?.destroy()
      exit.onclick = prev.onclick = next.onclick = zoom.onclick = null
      dialog.oncancel = null
      status.hidden = false
      stage.replaceChildren(status)
      if (sheet) sheet.width = 0
      sheet = undefined
    },
  }
}
