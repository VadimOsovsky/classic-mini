import { assetRoot } from '../connection.ts'

const names = ['cursor', 'click', 'cancel', 'ng', 'click_game', 'push', 'bounce', 'lock', 'unlock', 'smoke'] as const
const tracks = ['boot', 'home', ...names]
export type Effect = typeof names[number]
const sounds = new Map<string, AudioBuffer>()
const loading = new Set<string>()
let audio: AudioContext | undefined
let primed = false
let reportSound: ((enabled: boolean) => void) | undefined
let intro: AudioBufferSourceNode | undefined
let loop: AudioBufferSourceNode | undefined
const effects = new Set<AudioBufferSourceNode>()
let playing = false
let startWithIntro = false
let bootMissing = false
let homeAt: number | undefined
let monitor: ReturnType<typeof setInterval> | undefined
let resuming: Promise<void> | undefined
let lastTime: number | undefined
let stalled = 0
let retryIn = 1500
const checkMs = 500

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
    const source = audio.createBufferSource()
    loop = source
    source.buffer = song
    source.loop = true
    source.connect(audio.destination)
    source.onended = () => {
      if (loop !== source) return
      loop = undefined
      playMusic()
    }
    source.start(homeAt ?? start)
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

async function loadSound(context: AudioContext, name: string) {
  loading.add(name)
  try {
    const response = await fetch(assetRoot + 'sounds/' + name + '.wav', {
      signal: AbortSignal.timeout?.(30000),
      priority: name === 'boot' ? 'auto' : 'low',
    })
    if (!response.ok) throw Error('Audio HTTP ' + response.status)
    const buffer = await context.decodeAudioData(await response.arrayBuffer())
    sounds.set(name, buffer)
  } catch (error) {
    if (name === 'boot') bootMissing = true
    console.warn(name, error)
  } finally {
    loading.delete(name)
  }
  playMusic()
}

function loadAudio() {
  if (typeof AudioContext === 'undefined') return
  if (!audio || audio.state === 'closed') {
    if (audio) audio.onstatechange = null
    audio = undefined
    try {
      audio = new AudioContext()
    } catch {
      return
    }
    intro = loop = undefined
    effects.clear()
    homeAt = undefined
    primed = false
    resuming = undefined
    lastTime = undefined
    stalled = 0
    audio.onstatechange = () => {
      stalled = 0
      if (audio?.state !== 'running') primed = false
      reportSound?.(soundEnabled())
      if (monitor !== undefined) recoverAudio()
    }
  }
  for (const name of tracks) {
    if (!sounds.has(name) && !loading.has(name)) void loadSound(audio, name)
  }
}

// A blocked autoplay request can stay pending. Gestures and returning to the
// foreground must be able to resume immediately despite an older request.
function recoverAudio(wake = false) {
  if (document.hidden) return 0
  if (wake || audio?.state !== 'running') playbackSession()
  if (wake || !audio || audio.state === 'closed') loadAudio()
  reportSound?.(soundEnabled())
  const context = audio
  if (!context) return 0
  if (context.state === 'running') {
    if (resuming) stalled = 0
    resuming = undefined
    lastTime ??= context.currentTime
    return playMusic()
  }
  primed = false
  if (!resuming || wake) {
    const attempt = context.resume()
    resuming = attempt
    const done = () => {
      if (resuming !== attempt) return
      resuming = undefined
      reportSound?.(soundEnabled())
      playMusic()
    }
    attempt.then(done, done)
  }
  return playMusic()
}

function checkAudio() {
  if (document.hidden) return
  // After sleep the render clock can freeze even in "running", or resume()
  // can hang. Leave idle contexts and initial autoplay blocks alone.
  if (audio && playing && lastTime !== undefined) {
    const running = audio.state === 'running'
    const frozen = running ? audio.currentTime === lastTime : !!resuming
    stalled = frozen ? stalled + 1 : 0
    lastTime = audio.currentTime
    if (stalled * checkMs >= (running ? 1500 : 3000)) {
      audio.onstatechange = null
      void audio.close().catch(console.warn)
      audio = undefined
    }
  }
  // Retry missing files after gateway outages without refetching healthy tracks.
  if (audio && sounds.size < tracks.length) {
    retryIn -= checkMs
    if (retryIn <= 0) {
      retryIn = 5000
      loadAudio()
    }
  }
  recoverAudio()
}

function stopMonitoring() {
  clearInterval(monitor)
  monitor = undefined
  stalled = 0
  retryIn = 1500
  primed = false
}

export function prepareAudio() {
  if (document.hidden || typeof AudioContext === 'undefined') return 0
  monitor ??= setInterval(checkAudio, checkMs)
  return recoverAudio(true)
}

// A controller message from the socket cannot grant browser audio permission.
export function unlock() {
  if (document.hidden) return
  recoverAudio(true)
  if (!audio) return
  lastTime ??= audio.currentTime
  // Start a silent frame synchronously in the gesture. Waiting for the WAV
  // fetch or resume promise loses the user activation in some WebKit sessions.
  if (!primed) {
    const source = audio.createBufferSource()
    source.buffer = audio.createBuffer(1, 1, audio.sampleRate)
    source.connect(audio.destination)
    source.start()
    primed = audio.state === 'running'
  }
}

function soundEnabled() {
  return !document.hidden && audio?.state === 'running'
}

export function onSoundChange(listener: (enabled: boolean) => void) {
  let previous: boolean | undefined
  reportSound = enabled => {
    if (previous !== enabled) listener(enabled)
    previous = enabled
  }
  reportSound(soundEnabled())
}

export function music(on: boolean, withIntro = false): number {
  if (on && playing) return playMusic()
  playing = on
  startWithIntro = on && withIntro
  if (on) return prepareAudio()
  stopMonitoring()
  homeAt = undefined
  intro?.stop()
  intro = undefined
  loop?.stop()
  loop = undefined
  for (const source of effects) source.stop()
  effects.clear()
  return 0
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

