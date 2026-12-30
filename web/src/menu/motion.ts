// Clover slide_in and slide_out_up use different exponential tweens.
export const duration = 200
export function enter(ms: number) {
  return ms <= 0 ? 0 : ms >= duration ? 1 : (1 - 2 ** (-10 * ms / duration)) * 1.001
}
export function exit(ms: number) {
  return ms <= 0 ? 0 : ms >= duration ? 1 : 2 ** (10 * (ms / duration - 1)) - 0.001
}

export function motionEnabled() {
  return globalThis.matchMedia?.('(prefers-reduced-motion: no-preference)').matches
}

// Use the panel's timing for DOM elements as well as canvas sprites.
export function slide(element: HTMLElement, frame: (progress: number) => Keyframe, fill: FillMode = 'none') {
  if (!motionEnabled()) return
  const frames = Array.from({ length: 13 }, (_, i) => frame(enter(i * duration / 12)))
  return element.animate(frames, { duration, fill })
}

// sys_boot uses the same linear fade-in at startup and when restoring
// the scene. The shorter fade-out matches sys_game_card.expandAnimation.
export const blackOutMs = 100
const revealMs = 300

export function fadeFromBlack(blackout: HTMLElement, delay: number) {
  return blackout.animate([{ opacity: 1 }, { opacity: 0 }],
    { duration: revealMs, delay, easing: 'linear', fill: 'both' })
}
