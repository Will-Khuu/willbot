// Runs the built will-bot on a made-up scene until Ctrl-C:
//   node scripts/fixtures/dashboard/run.mjs --scene busy|cleared|empty [--port 3117] [--extra]
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { scene: { type: 'string', default: 'busy' }, port: { type: 'string', default: '3117' }, extra: { type: 'boolean', default: false } } })
const here = import.meta.dirname
const repo = path.resolve(here, '../../..')
if (!fs.existsSync(path.join(repo, '.next/BUILD_ID'))) throw new Error('Build will-bot first: npm run build')

const url = `http://127.0.0.1:${args.port}`
if (await fetch(url).then(() => true, () => false)) throw new Error(`Something already runs at ${url}. Give another --port.`)

const data = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'willbot-scene-')))
const seeded = spawnSync(process.execPath, [path.join(here, 'seed.mjs'), '--scene', args.scene, '--data', data, ...(args.extra ? ['--extra'] : [])], { stdio: ['ignore', 'ignore', 'inherit'] })
if (seeded.status !== 0) process.exit(1)

// Only what the server needs, so no key, setting or data folder of this computer gets in.
const kept = Object.fromEntries(['PATH', 'LANG', 'TZ', 'TMPDIR', 'SystemRoot'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])))
const server = spawn(process.execPath, [path.join(repo, 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', args.port], {
  cwd: repo, stdio: 'inherit',
  env: { ...kept, HOME: path.join(data, 'home'), WILLBOT_DATA: data, NODE_OPTIONS: `--import=${new URL('scripted-claude.mjs', import.meta.url).href}`, NEXT_TELEMETRY_DISABLED: '1' },
})
server.once('exit', (code) => process.exit(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill('SIGTERM'))

const get = async (route) => (await fetch(`${url}${route}`)).json()
async function until(what, ready) {
  for (let i = 0; i < 150; i++) {
    if (await ready().catch(() => false)) return
    await pause(200)
  }
  console.error(`Gave up waiting: ${what}.`)
  server.kill('SIGTERM')
}

await until('the server did not start', async () => Array.isArray(await get('/api/bots')))
if (args.scene === 'busy') {
  const { id } = (await get('/api/bots')).find((b) => b.template === 'ams-marketing')
  await fetch(`${url}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ botId: id, message: 'Help me settle the customer day. (scene question)' }),
  })
  await until('the question did not appear', async () => (await get('/api/approvals')).length === 1)
}
console.log(`\nScene:  ${args.scene}${args.extra ? ' with extras' : ''}\nOpen:   ${url}\nData:   ${data}\nBreak:  node ${path.join(here, 'break.mjs')} dashboard|export|restore --data ${data}\nStop:   Ctrl-C\n`)
