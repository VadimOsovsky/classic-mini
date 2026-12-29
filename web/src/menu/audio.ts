import { assetRoot } from '../connection.ts'

const names = ['cursor', 'click', 'cancel', 'ng', 'click_game', 'push', 'bounce', 'lock', 'unlock', 'smoke'] as const
export type Effect = typeof names[number]
const sounds = new Map<string, AudioBuffer>()
const loading = new Set<string>()
let audio: AudioContext | undefined
let primed = false
let muted = false
let reportSound: ((enabled: boolean) => void) | undefined
let intro: AudioBufferSourceNode | undefined
let loop: AudioBufferSourceNode | undefined
const effects = new Set<AudioBufferSourceNode>()
let playing = false
let startWithIntro = false
let bootMissing = false
let homeAt: number | undefined
let retryHome: ReturnType<typeof setTimeout> | undefined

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

// Use the media volume for menu audio on iPadOS, including standalone web apps.
function playbackSession() {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
    if (session && session.type !== 'playback') session.type = 'playback'
  } catch {
    // Audio Session is optional. Web Audio also works without it.
  }
}

async function loadSound(context: AudioContext, name: string, retry = true) {
  if (name === 'home') clearTimeout(retryHome)
  loading.add(name)
  try {
    const response = await fetch(assetRoot + 'sounds/' + name + '.wav', {
      signal: AbortSignal.timeout?.(30000),
    })
    if (!response.ok) throw Error('Audio HTTP ' + response.status)
    const buffer = await context.decodeAudioData(await response.arrayBuffer())
    sounds.set(name, buffer)
  } catch (error) {
    if (name === 'boot') bootMissing = true
    if (retry && name === 'home') {
      retryHome = setTimeout(() => {
        if (audio === context && !muted) void loadSound(context, name, false)
      }, 1500)
    }
    console.warn(name, error)
  } finally {
    loading.delete(name)
  }
  playMusic()
}

// A tap can come before the local gateway is reachable. Retry only missing
// files on the next gesture or connection, even if the context already exists.
export function prepareAudio() {
  if (typeof AudioContext === 'undefined') return
  if (!audio || audio.state === 'closed') {
    try {
      playbackSession()
      audio = new AudioContext()
    } catch {
      return
    }
    intro = loop = undefined
    effects.clear()
    homeAt = undefined
    primed = false
    audio.onstatechange = () => {
      if (audio?.state !== 'running') primed = false
      reportSound?.(soundEnabled())
      playMusic()
    }
    reportSound?.(soundEnabled())
  }
  for (const name of ['boot', 'home', ...names]) {
    if (!sounds.has(name) && !loading.has(name)) void loadSound(audio, name)
  }
}

// A controller message from the socket cannot grant browser audio permission.
export function unlock() {
  if (muted) return
  prepareAudio()
  if (!audio) return
  if (audio.state !== 'running') {
    void audio.resume().then(playMusic).catch(console.warn)
  }
  // Start a silent frame synchronously in the gesture. Waiting for the WAV
  // fetch or resume promise loses the user activation in some WebKit sessions.
  if (!primed) {
    playbackSession()
    const source = audio.createBufferSource()
    source.buffer = audio.createBuffer(1, 1, audio.sampleRate)
    source.connect(audio.destination)
    source.start()
    primed = audio.state === 'running'
  }
  playMusic()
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

