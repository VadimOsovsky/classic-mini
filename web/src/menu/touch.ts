import type { Menu } from './app.ts'

const menuWidth = 1280
const dragThresholdPx = 9
const holdTolerance = 40

type Gesture = {
  menu: Menu
  id: number
  start: { x: number, y: number, time: number, threshold: number }
  kind: 'manual' | 'hold' | 'tap' | 'horizontal' | 'vertical' | 'carousel'
  target?: string
}

export function bindMenuTouch(
  canvas: HTMLCanvasElement,
  current: () => { menu: Menu, playing: boolean } | undefined,
  finishReveal: () => void,
  openManual: () => void,
) {
  let gesture: Gesture | undefined

  function coords(event: PointerEvent, menu: Menu) {
    const rect = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left) * menuWidth / rect.width,
      y: (event.clientY - rect.top) * menu.height / rect.height,
      time: event.timeStamp,
      threshold: dragThresholdPx * menuWidth / rect.width,
    }
  }

  function down(event: PointerEvent) {
    if (gesture || !event.isPrimary || event.button !== 0) return
    const scene = current()
    if (!scene) return
    const { menu, playing } = scene
    const start = coords(event, menu)
    const { x, y, time } = start
    if (playing && !menu.manualHit(x, y)) return

    finishReveal()
    const id = event.pointerId
    canvas.setPointerCapture(id)
    if (playing) {
      gesture = { menu, id, start, kind: 'manual' }
      return
    }
    // A hold can change the selected slot. Remember the target before it starts.
    const target = menu.touchTarget(x, y)
    const kind = menu.beginTouch(x, y, time) ? 'hold' : 'tap'
    gesture = { menu, id, start, kind, target }
  }

  // A scene change releases the menu itself. Discard its pending pointerup.
  function reset() {
    gesture = undefined
  }

  function cancel() {
    if (!gesture) return
    const { menu, kind } = gesture
    reset()
    menu.endTouch()
    menu.finishScroll()
    if (kind === 'hold') menu.input('A', false, 4)
  }

  function cancelPointer(event: PointerEvent) {
    if (gesture?.id === event.pointerId) cancel()
  }

  function move(event: PointerEvent) {
    if (!gesture && event.pointerType === 'mouse' && !event.buttons) {
      const scene = current()
      if (scene && !scene.playing) {
        const { x, y } = coords(event, scene.menu)
        scene.menu.focusLanguageRow(x, y)
      }
      return
    }
    if (!gesture || gesture.id !== event.pointerId) return
    const { menu, start, kind } = gesture
    const { x, y, time } = coords(event, menu)
    const dx = x - start.x, dy = y - start.y
    const distance = Math.hypot(dx, dy)
    if (kind === 'hold' || kind === 'manual') {
      if (distance > holdTolerance || (kind === 'manual' && !menu.manualHit(x, y))) return cancel()
    }
    // Lock the axis once. A drag returning to its origin can never become a tap.
    if (kind === 'tap' && distance > start.threshold) {
      if (Math.abs(dy) > Math.abs(dx)) gesture.kind = 'vertical'
      else gesture.kind = menu.startCarousel(start.y, start.time) ? 'carousel' : 'horizontal'
    }
    if (gesture.kind === 'carousel') menu.dragCarousel(dx, time)
    return { x, y, dx, dy }
  }

  function up(event: PointerEvent) {
    const point = move(event)
    if (!point || !gesture) return
    const { menu, kind, target } = gesture
    if (kind === 'hold') return cancel()
    reset()
    menu.endTouch()
    const { x, y, dx, dy } = point
    if (kind === 'manual') return openManual()
    if (kind === 'carousel') return menu.releaseCarousel()
    if (kind === 'horizontal') return menu.swipe(kind, dx)
    if (kind === 'vertical') return menu.swipe(kind, dy)
    const inside = x >= 0 && x < menuWidth && y >= 0 && y < menu.height
    if (inside && target === menu.touchTarget(x, y)) menu.tap(x, y)
    else menu.finishScroll()
  }

  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', cancelPointer)
  canvas.addEventListener('lostpointercapture', cancelPointer)
  canvas.addEventListener('contextmenu', event => event.preventDefault())
  return { cancel, reset }
}
