import { assetRoot } from '../connection.ts'

const names = ['cursor', 'click', 'cancel', 'ng', 'click_game', 'push', 'bounce', 'lock', 'unlock', 'smoke'] as const
export type Effect = typeof names[number]
const sounds = new Map<string, AudioBuffer>()
let audio: AudioContext | undefined
let muted = false
let reportSound: ((enabled: boolean) => void) | undefined
let intro: AudioBufferSourceNode | undefined
let loop: AudioBufferSourceNode | undefined
const effects = new Set<AudioBufferSourceNode>()
let playing = false
let startWithIntro = false
let bootMissing = false
let homeAt: number | undefined

// Return the time until the first note, so the fade starts with the intro.
// The larger home track may still be decoding when the pads become ready.
function playMusic(): number {
  const song = sounds.get('home')
  const boot = startWithIntro && sounds.get('boot')
  if (!audio || loop || !playing || !soundEnabled()) return 0
  if (startWithIntro && !boot && !bootMissing) return 0
  if (!boot && !song) return 0
  const start = audio.currentTime + 0.02
  if (boot) {
    const source = audio.createBufferSource()
    intro = source
    source.buffer = boot
    source.connect(audio.destination)
    source.onended = () => { if (intro === source) intro = undefined }
    source.start(start)
    homeAt = start + boot.duration
  }
  startWithIntro = false
  if (song) {
    loop = audio.createBufferSource()
    loop.buffer = song
    loop.loop = true
    loop.connect(audio.destination)
    loop.start(homeAt ?? start)
  }
  return Math.max(0, (start - audio.currentTime) * 1000)
}

// Decode alongside the menu. A browser that allows autoplay can then
// start the intro without a tablet tap, including on a physical Reset.
export function prepareAudio() {
  if (audio || typeof AudioContext === 'undefined') return
  try {
    audio = new AudioContext()
  } catch {
    // Some browsers only allow creating the context inside a user gesture.
    return
  }
  const context = audio
  context.onstatechange = () => {
    reportSound?.(soundEnabled())
    playMusic()
  }
  reportSound?.(soundEnabled())
  for (const name of ['boot', 'home', ...names]) {
    fetch(assetRoot + 'sounds/' + name + '.wav').then(r => r.arrayBuffer())
      .then(data => context.decodeAudioData(data))
      .then(buffer => { sounds.set(name, buffer); playMusic() })
      .catch(error => {
        if (name === 'boot') {
          bootMissing = true
          playMusic()
        }
        console.warn(name, error)
      })
  }
}

// A controller message from the socket cannot grant browser audio permission.
export function unlock() {
  if (muted) return
  prepareAudio()
  if (audio && audio.state !== 'running' && audio.state !== 'closed') {
    void audio.resume().then(playMusic).catch(console.warn)
  }
}

function soundEnabled() {
  return !muted && audio?.state === 'running'
}

export function onSoundChange(listener: (enabled: boolean) => void) {
  reportSound = listener
  listener(soundEnabled())
}

// Only available in standby, after music(false) has stopped all sources.
export function setStandbySound(enabled: boolean) {
  muted = !enabled
  if (!muted) unlock()
  reportSound?.(soundEnabled())
}

export function music(on: boolean, withIntro = false): number {
  if (on && !playing) startWithIntro = withIntro
  playing = on
  if (!on) {
    startWithIntro = false
    homeAt = undefined
    intro?.stop()
    intro = undefined
    loop?.stop()
    loop = undefined
    for (const source of effects) source.stop()
    effects.clear()
    return 0
  }
  return playMusic()
}

export function sound(effect: Effect, delayMs = 0) {
  const buffer = sounds.get(effect)
  if (!playing || !buffer || !audio || !soundEnabled()) return
  const source = audio.createBufferSource()
  source.buffer = buffer
  source.connect(audio.destination)
  source.onended = () => effects.delete(source)
  effects.add(source)
  source.start(audio.currentTime + delayMs / 1000)
}

