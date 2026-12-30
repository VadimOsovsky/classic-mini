import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = worker

// Importing the menu here would change the reader URL on every menu update.
export function loadManual(file: string, assetRoot: string) {
  const url = file.startsWith('https://') ? file : assetRoot + 'manuals/' + file
  return getDocument({ url, wasmUrl: assetRoot + 'pdf/' })
}
