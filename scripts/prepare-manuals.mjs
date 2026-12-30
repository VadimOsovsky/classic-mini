// Like the cover art, the PDFs stay local and out of version control.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import palManuals from '../web/src/menu/palManuals.json' with { type: 'json' }

const root = fileURLToPath(new URL('../web/public/mini/', import.meta.url))
const dest = join(root, 'manuals')
mkdirSync(dest, { recursive: true })
const jobs = []
const digest = data => createHash('sha256').update(data).digest('hex')
for (const [model, lang] of [['nes', 'en'], ['famicom', 'ja']]) {
  const { catalogue } = JSON.parse(readFileSync(join(root, model, 'menu.json'), 'utf8'))
  for (const { code } of catalogue) {
    if (!/^CLV-P-[A-Z0-9]{5}$/.test(code)) throw Error(code)
    const file = join(dest, code + '.pdf')
    if (code.startsWith('CLV-P-NX')) {
      if (!existsSync(file)) throw Error('Missing local collection manual ' + code)
      continue
    }
    if (!existsSync(file)) jobs.push({ file, url: `https://www.nintendo.co.jp/clv/manuals/${lang}/pdf/${code}.pdf` })
    // The bucket does not allow cross-origin browser reads. Keep each PAL
    // revision next to the stock PDF so the tablet can also read it offline.
    const pal = model === 'nes' && palManuals[code]
    if (pal) {
      const name = new URL(pal.url).pathname.split('/').pop()
      if (!/^[a-z0-9]+_manual_pal_[a-f0-9]{12}\.pdf$/.test(name) ||
          !name.endsWith('_' + pal.sha256.slice(0, 12) + '.pdf')) throw Error(pal.url)
      const cached = join(dest, name)
      if (existsSync(cached)) {
        if (digest(readFileSync(cached)) === pal.sha256) continue
        // A failed refresh must not leave the reader pointing at an unverified PDF.
        renameSync(cached, cached + '.invalid-' + Date.now())
      }
      jobs.push({ file: cached, ...pal })
    }
  }
}

async function download() {
  while (jobs.length) {
    const { file, url, sha256 } = jobs.shift()
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
        if (!response.ok) throw Error('HTTP ' + response.status)
        const data = Buffer.from(await response.arrayBuffer())
        if (!data.subarray(0, 5).equals(Buffer.from('%PDF-')) || !data.subarray(-1024).includes('%%EOF')) {
          throw Error('Invalid PDF')
        }
        if (sha256 && digest(data) !== sha256) throw Error('PAL manual SHA-256 mismatch')
        writeFileSync(file + '.part', data)
        renameSync(file + '.part', file)
        console.log(url, data.length)
        break
      } catch (error) {
        if (attempt === 3) {
          if (sha256) console.warn('PAL manual unavailable, keeping the Nintendo original', url, error)
          else {
            console.error(url, error)
            process.exitCode = 1
          }
        }
      }
    }
  }
}
await Promise.all(Array.from({ length: 4 }, download))
