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

test('an employee saved before pinning reads as unpinned, and a pin is kept', () => {
  store.listBots()
  const saved = JSON.parse(fs.readFileSync(botsFile, 'utf8'))
  fs.writeFileSync(botsFile, JSON.stringify(saved.map(({ pinned, ...bot }) => bot)))
  for (const bot of store.listBots()) assert.equal(bot.pinned, false, bot.id)
  store.updateBot('builder', { pinned: true })
  assert.deepEqual(store.listBots().filter((b) => b.pinned).map((b) => b.id), ['builder'])
})

test('Dr Egg starts hidden, also for a team saved before hiding, and a choice is kept', () => {
  const hidden = () => store.listBots().filter((b) => b.hidden).map((b) => b.id)
  assert.deepEqual(hidden(), ['egg'])
  const saved = JSON.parse(fs.readFileSync(botsFile, 'utf8'))
  fs.writeFileSync(botsFile, JSON.stringify(saved.map(({ hidden, ...bot }) => bot)))
  assert.deepEqual(hidden(), ['egg'])
  store.updateBot('egg', { hidden: false })
  store.updateBot('builder', { hidden: true })
  assert.deepEqual(hidden(), ['builder'])
})

test('a fact about the user lands in the handbook once', () => {
  store.appendAboutMe('Prefers  short replies.', 'chief')
  assert.deepEqual(store.readHandbook().aboutMe.map((e) => e.text), ['Prefers short replies.'])
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'handbook.json'), 'utf8'))
  assert.equal(saved.versions.length, 1)
  assert.equal(saved.versions[0].by, 'chief')
  store.appendAboutMe('  prefers short REPLIES. ', 'research')
  assert.equal(store.readHandbookVersions().length, 1)
  assert.deepEqual(store.readHandbook().aboutMe.map((e) => e.text), ['Prefers short replies.'])
})

test('an unreadable handbook falls back to the default but is never overwritten', () => {
  const file = path.join(tmp, 'data', 'handbook.json')
  fs.writeFileSync(file, '{ not json')
  assert.match(store.readHandbook().howWeWork, /in-your-own-words/)
  assert.throws(() => store.saveHandbook({ howWeWork: 'New text', aboutMe: [] }, 'user'))
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json')
  fs.rmSync(file)
})
