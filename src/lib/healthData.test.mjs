import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { loadLib } from './testing.mjs'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-health-')))
fs.cpSync('marketplace', path.join(tmp, 'marketplace'), { recursive: true })
// No entry requires an account today, so one is made to.
const drafterFile = path.join(tmp, 'marketplace/followup-drafter/employee.json')
const drafter = JSON.parse(fs.readFileSync(drafterFile, 'utf8'))
drafter.connectors = [{ name: 'Gmail', why: 'Saves drafts.', required: true }, { name: 'Notion', why: 'Notes.', required: false }]
fs.writeFileSync(drafterFile, JSON.stringify(drafter))
const store = await loadLib('store.ts', tmp)
const { hireFromCatalog } = await loadLib('hire.ts', tmp)
const { teamHealth } = await loadLib('healthData.ts', tmp)
const { closeRunStore, suggestionsOf } = await loadLib('runStore.ts', tmp)
// Windows can't delete a folder while the database in it is open.
const clear = (dir) => {
  closeRunStore()
  fs.rmSync(dir, { recursive: true, force: true })
}
after(() => clear(tmp))
beforeEach(() => clear(path.join(tmp, 'data')))

const noProbe = () => assert.fail('no account is needed, so Claude Code must not start')
const caps = (connectors) => async () => ({ plugins: [], skills: [], connectors, models: {} })

function files(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => path.join(f.parentPath, f.name)).sort().map((f) => [f, fs.readFileSync(f, 'utf8')])
}

test('a new team is healthy, checked without starting Claude Code', async () => {
  store.listBots()
  assert.deepEqual(await teamHealth(new Date(), noProbe), { findings: [], unchecked: [] })
})

test('it finds a problem in the files and changes none of them', async () => {
  store.listBots()
  store.updateBot('research', { folder: path.join(tmp, 'gone') })
  store.upsertChatItem('research', { kind: 'user', id: 'u', text: 'hi', at: new Date().toISOString() })
  // The app has its task records from the start. Closed, they are one plain file.
  suggestionsOf('research')
  closeRunStore()
  const before = files(path.join(tmp, 'data'))
  const { findings } = await teamHealth(new Date(), noProbe)
  assert.deepEqual(findings.map((f) => [f.id, f.kind]), [['research', 'folder']])
  closeRunStore()
  assert.deepEqual(files(path.join(tmp, 'data')), before)
})

test("a teammate's cards count for the teammate, wherever they were asked", async () => {
  store.listBots()
  const at = new Date(Date.now() - 3_600_000).toISOString()
  for (const id of ['a', 'b']) store.upsertChatItem('chief', { kind: 'approval', id, botId: 'builder', action: 'Run', detail: null, body: null, plan: false, state: 'expired', at })
  const { findings } = await teamHealth(new Date(), noProbe)
  assert.deepEqual(findings.map((f) => [f.id, f.kind]), [['builder', 'cards']])
})

test('Dr Egg does not report on himself', async () => {
  store.listBots()
  const later = new Date(Date.now() + 40 * 86_400_000)
  const { findings } = await teamHealth(later, noProbe)
  assert.deepEqual(findings.map((f) => f.id), ['research', 'builder'])
})

test('an unreadable file is named, and the rest is still checked', async (t) => {
  t.mock.method(console, 'error', () => {})
  store.listBots()
  store.updateBot('research', { folder: path.join(tmp, 'gone') })
  store.upsertChatItem('research', { kind: 'user', id: 'u', text: 'hi', at: new Date().toISOString() })
  fs.writeFileSync(path.join(tmp, 'data/routine-runs.json'), 'broken')
  fs.writeFileSync(path.join(tmp, 'data/chats/builder.json'), 'broken')
  const { findings, unchecked } = await teamHealth(new Date(), noProbe)
  assert.deepEqual(findings.map((f) => f.kind), ['folder'])
  assert.deepEqual(unchecked, ["Couldn't read the routine history.", "Couldn't read Builder Bot's chat."])
})

test('accounts are checked for a hired employee that requires one', async () => {
  hireFromCatalog('followup-drafter')
  const gmail = (status) => caps([{ name: 'Gmail', status, tools: 1 }, { name: 'Slow one', status: 'pending', tools: 0 }])
  assert.deepEqual((await teamHealth(new Date(), gmail('connected'))).findings, [])
  assert.deepEqual((await teamHealth(new Date(), gmail('needs-auth'))).findings.map((f) => f.kind), ['account'])
  for (const failing of [gmail('pending'), async () => ({ error: 'no login' }), async () => { throw new Error('gone') }]) {
    assert.deepEqual(await teamHealth(new Date(), failing), { findings: [], unchecked: ["Couldn't check whether accounts are signed in."] })
  }
})

test('an employee whose chat cannot be read is not called unused', async (t) => {
  t.mock.method(console, 'error', () => {})
  store.listBots()
  fs.mkdirSync(path.join(tmp, 'data/chats'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'data/chats/builder.json'), 'broken')
  const { findings } = await teamHealth(new Date(Date.now() + 40 * 86_400_000), noProbe)
  assert.deepEqual(findings.map((f) => f.id), ['research'])
})
