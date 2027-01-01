import type { Menu } from './menu/app.ts'
import { blackOutMs, fadeFromBlack, motionEnabled } from './menu/motion.ts'

export type Mode = 'sync' | 'menu' | 'requested' | 'launching' | 'playing'
type Stage = 'launch' | 'return' | 'black'

// A launch can be confirmed before or after fade-out. Keep the outgoing
// scene until the core is ready and the animation has reached black.
export function createTransitions(canvas: HTMLCanvasElement, blackout: HTMLElement, onBlack: (returning: boolean) => void) {
  let stage: Stage | undefined
  let fade: Animation | undefined
  let opening: Animation | undefined

  function atBlack() {
    const returning = stage === 'return'
    stage = 'black'
    onBlack(returning)
  }

  function finishOpening() {
    blackout.style.opacity = ''
    opening?.cancel()
    opening = undefined
  }

  function change(from: Mode, to: Mode, menu?: Menu) {
    if (to === 'launching' && from === 'requested') return
    if (to === 'playing' && (stage === 'launch' || stage === 'black')) return
    fade?.cancel()
    fade = undefined
    menu?.cancelLaunch()
    stage = undefined
    if (!menu || canvas.hidden || document.hidden || !motionEnabled()) return
    if (from === 'menu' && (to === 'requested' || to === 'launching' || to === 'playing')) {
      finishOpening()
      stage = 'launch'
      menu.beginLaunch(atBlack)
    } else if (from === 'playing' && to === 'menu') {
      stage = 'return'
      const animation = blackout.animate([{ opacity: 0 }, { opacity: 1 }],
        { duration: blackOutMs, easing: 'linear', fill: 'forwards' })
      fade = animation
      animation.onfinish = () => { if (fade === animation) atBlack() }
    }
  }

  function cover() {
    // Hide the first paint, before the compositor samples the animation.
    finishOpening()
    blackout.style.opacity = '1'
  }

  function reveal(startup: boolean, delay: number) {
    if (startup) {
      const animation = fadeFromBlack(blackout, delay)
      opening = animation
      animation.onfinish = () => { if (opening === animation) finishOpening() }
    }
    if (stage !== 'black') return
    stage = undefined
    fade?.cancel()
    // The canvas and all touch controls emerge as one opaque scene.
    const animation = fadeFromBlack(blackout, delay)
    fade = animation
    animation.onfinish = () => {
      if (fade !== animation) return
      animation.cancel()
      fade = undefined
    }
  }

  function ready(mode: Mode) {
    return !stage || (stage === 'black' && (mode === 'menu' || mode === 'playing'))
  }

  return { get stage() { return stage }, change, ready, cover, reveal, finishOpening }
}
