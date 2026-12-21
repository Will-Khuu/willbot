import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-store-'))
const sourceDir = new URL('.', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
const store = await import('./store.ts')
process.chdir(originalCwd)
hooks.deregister()
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const botsFile = path.join(tmp, 'data', 'bots.json')

test('every built-in employee starts with the router on', () => {
  const bots = store.listBots()
  assert.ok(bots.length > 0)
  for (const bot of bots) assert.equal(bot.router, true, bot.id)
})

test('a saved employee with no router setting reads as on', () => {
  store.listBots()
  const saved = JSON.parse(fs.readFileSync(botsFile, 'utf8'))
  fs.writeFileSync(botsFile, JSON.stringify(saved.map(({ router, ...bot }) => bot)))
  for (const bot of store.listBots()) assert.equal(bot.router, true, bot.id)
})

test('a router turned off stays off', () => {
  store.updateBot('research', { router: false })
  assert.equal(store.getBot('research').router, false)
})
