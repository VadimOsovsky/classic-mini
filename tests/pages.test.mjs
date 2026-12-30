import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'

const read = file => readFileSync('dist/' + file, 'utf8')
const worker = read('sw.js')

test('Pages installs and precaches the Classic Mini app in its own scope', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'))
  for (const key of ['id', 'start_url', 'scope']) assert.equal(manifest[key], './')
  assert.equal(manifest.display, 'standalone')
  assert.match(read('index.html'), /\/classic-mini\/registerSW\.js/)
  assert.match(read('registerSW.js'), /\/classic-mini\/sw\.js/)
  for (const file of ['index.html', 'registerSW.js', 'manifest.webmanifest', 'favicon.svg',
    'fonts/inter/medium.woff2', 'fonts/mplus2/medium.woff2']) assert.ok(worker.includes(file), file)
  for (const icon of [...manifest.icons, { src: 'apple-touch-icon.png', sizes: '180x180' }]) {
    const png = readFileSync('dist/' + icon.src)
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), icon.sizes)
    assert.ok(worker.includes(icon.src), icon.src)
  }
})

test('an open menu keeps its precached PDF reader until the session ends', () => {
  const assets = readdirSync('dist/assets')
  const reader = assets.find(file => /^pdf-.*\.js$/.test(file))
  const decoder = assets.find(file => /^pdf\.worker\.min-.*\.mjs$/.test(file))
  assert.ok(reader && decoder)
  for (const file of [reader, decoder]) assert.ok(worker.includes('assets/' + file), file)
  assert.ok(!/index-[\w-]+\.js/.test(read('assets/' + reader)), 'reader imports the menu bundle')
  assert.ok(worker.includes('SKIP_WAITING'), 'activation must wait for existing clients to close')
  assert.doesNotMatch(worker, /\.clientsClaim\(/)
})

test('Pages leaves console resources and commands on MiSTer', () => {
  assert.equal(existsSync('dist/mini'), false)
  assert.doesNotMatch(worker, /\/mini\/|\/ws\b/)
  const files = readdirSync('dist', { recursive: true })
  assert.deepEqual(files.filter(path => /\.(wav|pdf|fnt|nes|fds|qd|rbf|desktop)$/i.test(path)), [])
  const entry = files.find(file => /^assets[\\/]index-.*\.js$/.test(file))
  const origin = process.env.VITE_MISTER_ORIGIN || 'https://mister-playroom.duckdns.org'
  assert.equal(new URL(origin).protocol, 'https:')
  assert.equal(new URL(origin).origin, origin)
  assert.ok(read(entry).includes(origin))
})
