import { execFile } from 'node:child_process'
import { cpSync } from 'node:fs'
import { basename, join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Older tablet.py sessions support --reset but not WebSocket reset.
// Restarting the service would discard the current in-memory pause point.
const legacyReset: Plugin = {
  name: 'classic-mini-legacy-reset',
  apply: 'serve',
  configureServer(dev) {
    if (basename(process.argv[1] ?? '') !== 'dev-wifi.mjs') return
    const host = dev.config.server.host + ':' + dev.config.server.port
    const mister = process.env.MISTER_IP ?? '192.168.0.118'
    let pending = false
    dev.middlewares.use('/classic-mini/reset', (req, res) => {
      if (req.method !== 'POST' || req.url !== '/' || req.headers.host !== host ||
          req.headers.origin !== 'http://' + host || req.headers['x-classic-mini'] !== 'reset') {
        return res.writeHead(403).end()
      }
      if (pending) return res.writeHead(409).end()
      pending = true
      execFile('ssh', [
        '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=3',
        'root@' + mister, 'python3 -B /media/fat/linux/classic-mini/tablet.py --reset',
      ], { timeout: 5000, windowsHide: true }, error => {
        pending = false
        res.writeHead(error ? 502 : 204).end()
      })
    })
  },
}

// A local checkout may contain the entire console export. Only publish the shell.
const pagesFiles: Plugin = {
  name: 'classic-mini-pages-files',
  writeBundle({ dir }) {
    for (const file of ['fonts', 'manifest.webmanifest', 'favicon.svg', 'apple-touch-icon.png',
      'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png']) {
      cpSync(join('web/public', file), join(dir!, file), { recursive: true })
    }
  },
}

export default defineConfig(({ mode }) => ({
  root: 'web',
  base: '/classic-mini/',
  plugins: [
    legacyReset,
    mode === 'pages' && pagesFiles,
    mode === 'pages' && VitePWA({
      manifest: false, // Use the same static manifest as the local app.
      // Let the new worker wait until open menus release their lazy PDF assets.
      registerType: 'prompt',
      workbox: {
        cleanupOutdatedCaches: true,
        globPatterns: ['index.html', 'assets/**/*.{js,mjs,css,png,svg}', 'fonts/**/*.woff2',
          '*.png', 'favicon.svg', 'manifest.webmanifest', 'registerSW.js'],
      },
    }),
  ],
  build: { outDir: '../dist', emptyOutDir: true, copyPublicDir: mode !== 'pages' },
  server: {
    port: 5173,
    strictPort: true,
    fs: { allow: ['.', '../node_modules'] },
    proxy: {
      '/classic-mini/ws': { target: 'ws://127.0.0.1:18196', ws: true },
    },
  },
}))

