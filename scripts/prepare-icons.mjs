import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readFileSync, writeFileSync } from 'node:fs'

const svg = readFileSync('web/src/icon.svg', 'utf8')
const icon = await loadImage(Buffer.from(svg))
// Keep the cabinet inside the 40% safe radius while the background fills any mask.
const maskable = await loadImage(Buffer.from(svg.replace('<g id="console">',
  '<g transform="translate(64 64) scale(.75)">')))

function save(name, size, image, rounded = false) {
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  if (rounded) {
    ctx.roundRect(0, 0, size, size, size * .22)
    ctx.clip()
  }
  ctx.imageSmoothingQuality = 'medium'
  ctx.drawImage(image, 0, 0, size, size)
  writeFileSync('web/public/' + name, canvas.toBuffer('image/png'))
}

save('apple-touch-icon.png', 180, icon)
save('pwa-192x192.png', 192, icon, true)
save('pwa-512x512.png', 512, icon, true)
save('pwa-maskable-512x512.png', 512, maskable)
