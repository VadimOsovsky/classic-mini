import { spawn } from 'node:child_process'
import { createServer } from 'vite'

const host = process.env.CLASSIC_HOST ?? '192.168.0.110'
const mister = process.env.MISTER_IP ?? '192.168.0.118'
const server = await createServer({ server: { host, proxy: {
  '/classic-mini/mini/nes/menu.json': 'http://127.0.0.1:18196',
  '/classic-mini/mini/famicom/menu.json': 'http://127.0.0.1:18196',
  '^/classic-mini/mini/(nes|famicom)/covers(-eu)?/': 'http://127.0.0.1:18196',
} } })
await server.listen()
server.printUrls()

let tunnel, retry
let stopping = false
function connect() {
  tunnel = spawn('ssh', [
    '-N', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=5',
    '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2',
    '-L', '127.0.0.1:18196:127.0.0.1:8196', 'root@' + mister,
  ], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
  tunnel.on('error', error => console.error(error.message))
  tunnel.on('close', () => {
    if (!stopping) retry = setTimeout(connect, 3000)
  })
}

async function close() {
  stopping = true
  clearTimeout(retry)
  tunnel?.kill()
  await server.close()
}

process.once('SIGINT', close)
process.once('SIGTERM', close)
process.on('exit', () => tunnel?.kill())
connect()
