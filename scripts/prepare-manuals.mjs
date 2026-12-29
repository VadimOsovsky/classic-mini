// Like the cover art, the PDFs stay local and out of version control.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../web/public/mini/', import.meta.url))
const dest = join(root, 'manuals')
mkdirSync(dest, { recursive: true })
const jobs = []
for (const [model, lang] of [['nes', 'en'], ['famicom', 'ja']]) {
  const { catalogue } = JSON.parse(readFileSync(join(root, model, 'menu.json'), 'utf8'))
  for (const { code } of catalogue) {
    if (!/^CLV-P-[A-Z0-9]{5}$/.test(code)) throw Error(code)
    const file = join(dest, code + '.pdf')
    if (!existsSync(file)) jobs.push({ file, url: `https://www.nintendo.co.jp/clv/manuals/${lang}/pdf/${code}.pdf` })
  }
}

async function download() {
  while (jobs.length) {
    const { file, url } = jobs.shift()
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
        if (!response.ok) throw Error('HTTP ' + response.status)
        const data = Buffer.from(await response.arrayBuffer())
        if (!data.subarray(0, 5).equals(Buffer.from('%PDF-')) || !data.subarray(-1024).includes('%%EOF')) {
          throw Error('Invalid PDF')
        }
        writeFileSync(file + '.part', data)
        renameSync(file + '.part', file)
        console.log(url, data.length)
        break
      } catch (error) {
        if (attempt === 3) {
          console.error(url, error)
          process.exitCode = 1
        }
      }
    }
  }
}
await Promise.all(Array.from({ length: 4 }, download))
