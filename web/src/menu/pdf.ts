import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { assetRoot } from '../connection.ts'

GlobalWorkerOptions.workerSrc = worker

export function loadManual(code: string) {
  return getDocument({ url: assetRoot + 'manuals/' + code + '.pdf', wasmUrl: assetRoot + 'pdf/' })
}
