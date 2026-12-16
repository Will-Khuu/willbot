import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, beforeEach, test } from 'node:test'
import * as items from './items.ts'

const now = new Date('2026-12-15T12:00:00Z')
const make = (status = 'doing', extra = {}) => ({
  ...items.newItem('builder', { title: 'Tracked work', status }, now), ...extra,
})

test('item schema validates and trims external input', () => {
  assert.equal(make('doing', { title: 'title' }).status, 'doing')
  assert.equal(items.newItem('b', { title: '  title  ', status: 'doing' }, now).title, 'title')
  for (const patch of [{ title: '' }, { title: 'x'.repeat(121) }, { due: '2026-02-30' }, { link: 'bad' }]) {
    assert.equal(items.ItemSchema.safeParse({ ...make(), ...patch }).success, false)
  }
})

test('waiting transitions start a three-day check-back and other changes preserve it', () => {
  const waiting = items.patchItem(make(), { status: 'waiting' }, now)
  assert.equal(waiting.checkBackAt, '2026-12-18T12:00:00.000Z')
  assert.equal(items.patchItem(waiting, { title: 'Renamed' }, new Date(+now + 1000)).checkBackAt, waiting.checkBackAt)
  assert.equal(items.patchItem(waiting, { status: 'done' }, now).checkBackAt, null)
  assert.equal(make('waiting').checkBackAt, waiting.checkBackAt)
})

test('overdue and inbox ordering put overdue first, then dates, then newest', () => {
  const late = make('needs_you', { id: 'late', due: '2026-12-14' })
  const soon = make('needs_you', { id: 'soon', due: '2026-12-15' })
  const old = make('needs_you', { id: 'old' })
  const newer = make('needs_you', { id: 'new', createdAt: '2026-12-16T00:00:00Z' })
  const input = [old, soon, newer, late]
  assert.deepEqual(items.inboxOrder(input, '2026-12-15').map((i) => i.id), ['late', 'soon', 'new', 'old'])
  assert.equal(input[0], old)
  assert.equal(items.isOverdue({ ...late, status: 'done' }, '2026-12-15'), false)
  assert.equal(items.isOverdue(soon, '2026-12-15'), false)
})

test('check-backs, overdue nudges and pruning obey their boundaries', () => {
  const waiting = make('waiting', { checkBackAt: now.toISOString() })
  assert.deepEqual(items.checkBacksDue([waiting, make('needs_you'), make()], now), [waiting])
  const late = make('doing', { due: '2026-12-14' })
  assert.deepEqual(items.overdueNudgesDue([late], '2026-12-15'), [late])
  const nudged = { ...late, nudgedFor: late.due }
  assert.deepEqual(items.overdueNudgesDue([nudged], '2026-12-15'), [])
  const changed = items.patchItem(nudged, { due: '2026-12-13' }, now)
  assert.deepEqual(items.overdueNudgesDue([changed], '2026-12-15'), [changed])
  const boundary = make('done', { updatedAt: new Date(+now - 30 * 86400000).toISOString() })
  const expired = { ...boundary, updatedAt: new Date(Date.parse(boundary.updatedAt) - 1).toISOString() }
  assert.deepEqual(items.prune([boundary, expired, { ...expired, status: 'dropped' }, waiting], now), [boundary, waiting])
})

test('caps allow the boundary and reject excess open items', () => {
  const sixty = Array.from({ length: 60 }, () => make())
  items.assertItemCaps(sixty)
  assert.throws(() => items.assertItemCaps([...sixty, make()]), /60 open/)
  const total = Array.from({ length: 300 }, (_, i) => make('doing', { botId: `bot-${i % 5}` }))
  items.assertItemCaps(total)
  assert.throws(() => items.assertItemCaps([...total, make('doing', { botId: 'extra' })]), /300 open/)
  items.assertItemCaps([...total, make('done')])
})

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-items-'))
const originalCwd = process.cwd()
const delivered = []
const notices = []
globalThis.__itemTest = { delivered, notices }
const sourceDir = new URL('.', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    let source
    if (context.parentURL?.endsWith('/scheduler.ts')) {
      if (specifier === './agent') source = `export const save = () => {}; export const sendMessage = (bot, text) => globalThis.__itemTest.delivered.push({ botId: bot.id, text })`
      if (specifier === './env') source = 'export const billingOverride = async () => null'
    }
    if (specifier === './telegram' && context.parentURL?.endsWith('/itemTools.ts')) {
      source = 'export const sendItemNotice = async (item) => globalThis.__itemTest.notices.push(item)'
    }
    if (specifier === '@anthropic-ai/claude-agent-sdk') source = 'export const tool = (...args) => args; export const resolveSettings = async () => ({ effective: {}, sources: [] })'
    if (source) return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
    if (specifier.startsWith('@/lib/')) return nextResolve(new URL(specifier.slice(6) + '.ts', sourceDir).href, context)
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(root)
const store = await import('./store.ts')
const scheduler = await import('./scheduler.ts')
const runtime = await import('./runtime.ts')
const { itemTools, ITEM_ACTIVITY } = await import('./itemTools.ts')
const guard = await import('./guard.ts')
const { GET } = await import('../app/api/items/route.ts')
const { PATCH } = await import('../app/api/items/[id]/route.ts')
process.chdir(originalCwd)
hooks.deregister()
after(() => {
  delete globalThis.__itemTest
  fs.rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  delivered.length = 0
  notices.length = 0
  runtime.rt.decisions.clear()
  runtime.rt.sessions.clear()
  store.saveItems([])
  store.saveRoutines([])
  store.updateBot('builder', { paused: false })
})
const call = (tools, name, args) => tools.find((tool) => tool[0] === name)[3](args)
const resultOf = (result) => JSON.parse(result.content[0].text)

test('tools restrict ownership, Chief lists all, and activity labels name the change', async () => {
  const builder = store.getBot('builder')
  const tools = itemTools(builder)
  const tracked = await call(tools, 'track_item', { title: 'Confirm status', status: 'needs_you' })
  const id = resultOf(tracked).id
  assert.equal(notices.length, 1)
  const chief = itemTools(store.getBot('chief'))
  assert.equal(resultOf(await call(chief, 'list_items', {})).length, 1)
  assert.equal((await call(chief, 'update_item', { id, status: 'done' })).isError, true)
  assert.equal((await call(itemTools(store.getBot('research')), 'list_items', { employee: 'builder' })).isError, true)
  assert.deepEqual(resultOf(await call(itemTools(store.getBot('research')), 'list_items', {})), [])
  assert.throws(() => store.updateItem(id, { status: 'done' }, 'chief'), /own items/)
  await call(tools, 'update_item', { id, title: 'New title' })
  assert.equal(notices.length, 1)
  await call(tools, 'update_item', { id, status: 'waiting' })
  await call(tools, 'update_item', { id, status: 'needs_you' })
  assert.equal(notices.length, 2)
  assert.equal(ITEM_ACTIVITY[guard.TRACK_ITEM]({ title: 'Confirm status', status: 'needs_you' }),
    "Tracked 'Confirm status' · needs you")
  assert.equal(ITEM_ACTIVITY[guard.UPDATE_ITEM]({ id, status: 'done' }), "Marked 'New title' done")
  for (const toolName of [guard.TRACK_ITEM, guard.UPDATE_ITEM, guard.LIST_ITEMS]) {
    assert.match(guard.guardToolCall({ ownerId: 'builder', team: new Set(), agentId: 'sub', toolName, input: {} },
      (id) => store.getBot(id)), /not a subagent/)
  }
})

test('user PATCH logs an activity, validates strictly, returns 404; GET keeps recent closed items', async () => {
  const item = store.createItem('builder', { title: 'Send resume', status: 'doing' })
  const patch = (id, body) => PATCH(new Request(`http://localhost/api/items/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id }) })
  assert.equal((await patch(item.id, { status: 'done' })).status, 200)
  assert.equal(store.readChat('builder').items.at(-1).label, "You marked 'Send resume' done")
  assert.equal((await patch('missing', { status: 'done' })).status, 404)
  assert.equal((await patch(item.id, { detail: 'invalid API field' })).status, 400)
  const old = make('dropped', { updatedAt: new Date(Date.now() - 2 * 86400000).toISOString() })
  store.saveItems([...store.readItems(), old])
  const response = await GET().json()
  assert.equal(response.items.length, 1)
  assert.equal(response.items[0].employee, 'Builder Bot')
  fs.writeFileSync(path.join(root, 'data/items.json'), '{broken')
  assert.throws(() => store.readItems())
  fs.writeFileSync(path.join(root, 'data/items.json'), '[]')
})

test('scheduler groups follow-ups, advances waiting and nudges once per due date', async () => {
  const waiting = make('waiting', { checkBackAt: now.toISOString() })
  const doing = make('doing', { due: '2026-12-14' })
  store.saveItems([waiting, doing, make('needs_you')])
  await scheduler.tick(now)
  assert.equal(delivered.length, 1)
  assert.match(delivered[0].text, /waiting since/)
  assert.match(delivered[0].text, /still in progress/)
  assert.equal(store.readItems().find((i) => i.id === waiting.id).checkBackAt, items.checkBackAfter(now))
  assert.equal(store.readItems().find((i) => i.id === doing.id).nudgedFor, doing.due)
  await scheduler.tick(now)
  assert.equal(delivered.length, 1)
  assert.deepEqual(store.readAllRunHistory(), {})
})

test('blocked follow-ups wait without changing bookkeeping', async () => {
  const waiting = make('waiting', { checkBackAt: now.toISOString() })
  store.saveItems([waiting])
  store.updateBot('builder', { paused: true })
  await scheduler.tick(now)
  assert.equal(delivered.length, 0)
  assert.equal(store.readItems()[0].checkBackAt, waiting.checkBackAt)
  store.updateBot('builder', { paused: false })
  const controller = new AbortController()
  const decision = runtime.awaitDecision({ kind: 'approval', botId: 'builder', ownerId: 'builder' }, controller.signal)
  await scheduler.tick(now)
  assert.equal(delivered.length, 0)
  controller.abort()
  await decision.outcome
  await scheduler.tick(now)
  assert.equal(delivered.length, 1)
})
