import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { loadLib } from './testing.mjs'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hire-')))
fs.cpSync('marketplace', path.join(tmp, 'marketplace'), { recursive: true })
const store = await loadLib('store.ts', tmp)
const { hireFromCatalog, pickNewest } = await loadLib('hire.ts', tmp)
after(() => fs.rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true }))

test('hiring creates the employee, its routines switched off and its welcome', () => {
  const { bot, relinked } = hireFromCatalog('job-scout')
  assert.equal(bot.name, 'Job Scout')
  assert.equal(bot.template, 'job-scout')
  assert.equal(bot.browser, true)
  assert.equal(bot.router, true)
  assert.deepEqual(relinked, [])
  assert.deepEqual(store.readRoutines().map((r) => [r.botId, r.name, r.enabled]), [[bot.id, 'Check for new postings', false]])
  const chat = store.readChat(bot.id)
  assert.equal(chat.sessionId, null)
  assert.equal(chat.items.length, 1)
  assert.equal(chat.items[0].kind, 'assistant')
  assert.equal(chat.items[0].welcome, true)
  assert.match(chat.items[0].text, /Job Scout/)
})

test('the drafter reads the tracker folder, whichever is hired first', () => {
  const tracker = hireFromCatalog('application-tracker').bot
  const drafter = hireFromCatalog('followup-drafter').bot
  assert.deepEqual(drafter.extraFolders, [store.ensureFolder(tracker)])

  store.deleteBot(tracker.id)
  store.deleteBot(drafter.id)
  const first = hireFromCatalog('followup-drafter').bot
  const later = hireFromCatalog('application-tracker')
  assert.deepEqual(later.relinked, [first.id])
  assert.deepEqual(store.getBot(first.id).extraFolders, [store.ensureFolder(later.bot)])
})

test('an employee can be hired once, and again after it is deleted', () => {
  const { bot } = hireFromCatalog('interview-coach')
  assert.throws(() => hireFromCatalog('interview-coach'), { status: 409, message: /already on your team/ })
  store.deleteBot(bot.id)
  assert.equal(hireFromCatalog('interview-coach').bot.template, 'interview-coach')
})

test('unknown and unlisted employees cannot be hired', () => {
  assert.throws(() => hireFromCatalog('nobody'), { status: 404 })
  assert.throws(() => hireFromCatalog('../job-scout'), { status: 404 })
  const file = path.join(tmp, 'marketplace/interview-coach/employee.json')
  const text = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(text), listed: false }))
  try {
    assert.throws(() => hireFromCatalog('interview-coach'), { status: 404 })
  } finally {
    fs.writeFileSync(file, text)
  }
})

test('a full team refuses a hire', () => {
  while (store.listBots().length < store.MAX_BOTS) store.createBot('Helper', 'Helps.')
  assert.throws(() => hireFromCatalog('job-scout'), { status: 400, message: /full/ })
})

test('a failed hire leaves no employee and no folder link behind', (t) => {
  t.mock.method(console, 'error', () => {})
  const drafter = hireFromCatalog('followup-drafter').bot
  const before = store.listBots()
  const routines = path.join(tmp, 'data/routines.json')
  fs.writeFileSync(routines, 'broken')
  assert.throws(() => hireFromCatalog('application-tracker'), { status: 500, message: /Could not hire Application Tracker/ })
  assert.deepEqual(store.listBots(), before)
  assert.deepEqual(store.getBot(drafter.id).extraFolders, [])
})

test('pickNewest goes by hire date, not order or name', () => {
  const older = { id: 'a', template: 'x', createdAt: '2026-12-01T00:00:00Z' }
  const newest = { id: 'b', template: 'x', createdAt: '2026-12-03T00:00:00Z' }
  assert.equal(pickNewest([newest, older], 'x'), newest)
  assert.equal(pickNewest([older], 'y'), null)
})

test('old stored employees default to no template', async () => {
  const { StoredBotSchema } = await loadLib('types.ts')
  const old = { id: 'tracker', name: 'Tracker', job: 'Tracks.', paused: false, builtin: null, createdAt: '2026-12-01T00:00:00.000Z' }
  assert.equal(StoredBotSchema.parse(old).template, null)
})

test('a Can hire setting saved by an older version is ignored', async () => {
  const { StoredBotSchema } = await loadLib('types.ts')
  const old = { id: 'egg', name: 'Dr Egg', job: 'Hires.', hire: true, paused: false, builtin: null, createdAt: '2026-12-01T00:00:00.000Z' }
  assert.equal('hire' in StoredBotSchema.parse(old), false)
})
