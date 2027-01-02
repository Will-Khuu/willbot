import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, mock, test } from 'node:test'
import { exportPair, REQUEST, STATUS, writePair } from './backlogFixture.mjs'

// What the user decides about a task: which question an answer is for, who keeps
// it, and what a crash or a failed save may do to it. The store, engine, database,
// files and API routes are real, as in dashboard.test.mjs. Only Claude is a stand-in.

const repo = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-decisions-'))
const lib = new URL('.', import.meta.url).href
const app = new URL('../app/', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__decisionsSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (...args) => args
  `,
  './env': 'export const billingOverride = async (folder) => (await globalThis.__billing?.(folder)) ?? null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
  // Routines would keep the computer awake for real.
  './keepAwake': 'export const syncKeepAwake = () => {}',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.json')) return { ...nextResolve(specifier, context), importAttributes: { type: 'json' } }
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    if (specifier.startsWith('@/lib/')) return nextResolve(`${lib}${specifier.slice('@/lib/'.length)}.ts`, context)
    const local = context.parentURL?.startsWith(lib) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
for (const dir of ['marketplace', 'employee-kit', 'report-pages']) fs.symlinkSync(path.join(repo, dir), path.join(tmp, dir))
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
const { ownItems, taskAsks } = await import('./asks.ts')
const { botViews } = await import('./views.ts')
const { itemTools } = await import('./itemTools.ts')
const { latestArtifact } = await import('./workflow.ts')
const { offersOf } = await import('./decide.ts')
const { reminderText } = await import('./dashboardWords.ts')
const runRoute = await import(`${app}api/runs/[id]/route.ts`)
const reportRoute = await import(`${app}api/runs/[id]/report/route.ts`)
const itemsRoute = await import(`${app}api/items/route.ts`)
const dashboardRoute = await import(`${app}api/dashboard/route.ts`)
process.chdir(repo)

let writer
let reviewer
// The options of every step Claude was started with, and every message an employee got in a chat.
let sessions
const chats = []
globalThis.__decisionsSdk = ({ prompt, options }) => {
  if (typeof prompt !== 'string') return chatSession(prompt)
  sessions.push(options)
  const events = new AsyncQueue()
  options.abortController?.signal.addEventListener('abort', () => events.close())
  events.push({ type: 'system', subtype: 'init' })
  const { criteria, unrelated } = options.outputFormat.schema.properties
  const folder = options.additionalDirectories?.[0]
  void (async () => {
    const answer = unrelated ? { unrelated: [] } : criteria ? await reviewer(criteria.items.properties.id.enum) : await writer({ prompt, folder })
    events.push({ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: '', total_cost_usd: 0.1, modelUsage: {}, structured_output: answer })
    events.close()
  })()
  return { close: () => events.close(), getContextUsage: async () => ({ memoryFiles: [], skills: null }), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
}
function chatSession(prompt) {
  const events = new AsyncQueue()
  void (async () => {
    for await (const { message } of prompt) {
      chats.push(message.content)
      events.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, session_id: 'chat', parent_tool_use_id: null })
      events.push({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 'chat' })
    }
  })()
  return {
    initializationResult: async () => ({}), mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
    setPermissionMode: async () => {}, setModel: async () => {}, applyFlagSettings: async () => {}, interrupt: async () => ({ still_queued: [] }),
    close: () => events.close(), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
  }
}

const delivered = { status: 'delivered', summary: 'Wrote it.', questions: [] }
// Each draft says something else, so each has its own hash.
let drafts = 0
const writes = ({ folder }) => {
  fs.writeFileSync(path.join(folder, 'post.md'), `Post number ${++drafts}.`)
  return delivered
}
const scoring = (score) => (ids) => ({ claims: [], criteria: ids.map((id, i) => ({ id, evidence: 'ok', findings: score || i ? [] : [{ quote: '', problem: 'Unclear.', fix: 'Clarify.' }], score: i ? 3 : score })) })
const [passes, fails] = [scoring(3), scoring(0)]
const never = () => new Promise(() => {})

async function until(what, ready) {
  for (let i = 0; i < 3000; i++) {
    const got = ready()
    if (got) return got
    await pause(1)
  }
  assert.fail(`Timed out waiting: ${what}`)
}
const ended = (id) => until('the task to stop', () => {
  const run = runStore.getRun(id)
  return !['queued', 'running', 'waiting_child'].includes(run.status) && run
})

let writerBot
let owner
const task = (over = {}) => ({ requesterId: owner.id, employeeId: writerBot.id, goal: 'Write a post', deliverable: 'post.md', playbook: null, maxAttempts: 1, ...over })
const run = async (over) => ended((await engine.startTask(task(over))).id)
// A task whose draft failed its review, so it asks what to do.
async function waitingDraft(over) {
  reviewer = fails
  const waiting = await run(over)
  assert.equal(waiting.status, 'waiting_human')
  return waiting
}
async function nextAsk(id, before) {
  return until('the next question', () => {
    const { ask } = runStore.getRun(id)
    return ask && ask.id !== before && ask.id
  })
}

let exports = 0
function backlog(pair = {}) {
  const analyst = store.listBots().find((b) => b.template === 'ams-reporting') ?? store.createBot('AMS Reporting', 'Builds reports.', { template: 'ams-reporting', router: false })
  const sources = writePair(path.join(tmp, `export-${++exports}`), exportPair(pair))
  return { employeeId: analyst.id, goal: 'Backlog report', deliverable: 'backlog.md', sources, report: REQUEST, playbook: undefined }
}

const params = (id) => ({ params: Promise.resolve({ id }) })
const post = (id, body) => runRoute.POST(new Request('http://localhost/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), params(id))
const get = async (id) => (await runRoute.GET(null, params(id))).json()
const dashboard = async () => (await dashboardRoute.GET()).json()
const listed = async () => (await itemsRoute.GET()).json()
const answer = (id, decision, note = '') => post(id, { ask: runStore.getRun(id).ask.id, decision, note })
const eventsOf = (id, type) => runStore.traceOf(id).events.filter((e) => e.type === type)
const decisionsOf = (id) => runStore.stepsOf(id).filter((s) => s.result?.kind === 'human')
const draftsFolder = (bot) => {
  const dir = path.join(store.getBot(bot.id).folder, 'drafts')
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}
const chatOf = (bot) => JSON.stringify(store.readChat(bot.id).items)
async function toolList(bot, input = {}) {
  const list = itemTools(store.getBot(bot.id)).find(([name]) => name === 'list_items')[3]
  return JSON.parse((await list(input)).content[0].text)
}

const lock = path.join(tmp, 'data', 'scheduler.lock')
// While another live process holds it, this one saves decisions and carries out nothing.
const hold = () => fs.writeFileSync(lock, `${process.ppid}\n`)
const release = () => fs.rmSync(lock, { force: true })
const reopen = () => {
  runStore.closeRunStore()
  return runStore.openRuns()
}
// Changes the saved records behind will-bot's back, as another version of it would have left them.
function edit(sql, ...values) {
  runStore.closeRunStore()
  const d = new DatabaseSync(path.join(tmp, 'data', 'runs.db'))
  d.prepare(sql).run(...values)
  d.close()
}
const saved = () => {
  const d = new DatabaseSync(path.join(tmp, 'data', 'runs.db'), { readOnly: true })
  const rows = ['runs', 'steps', 'events'].map((t) => d.prepare(`SELECT * FROM ${t}`).all())
  d.close()
  return JSON.stringify(rows)
}

async function reset() {
  globalThis.__billing = undefined
  release()
  for (const r of runStore.openRuns()) engine.cancelRun(r.id)
  for (const id of [...rt.sessions.keys()]) await agent.closeSession(id)
  runStore.closeRunStore()
  fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true })
}

beforeEach(async () => {
  await reset()
  store.listBots()
  store.createBot('Reviewer', 'Reviews drafts.', { template: 'reviewer', router: false })
  writerBot = store.createBot('Writer', 'Writes posts.', { router: false })
  owner = store.createBot('Owner', 'Asks for work.', { router: false })
  // Paused, so a task opens no chat with it unless a test is about that.
  store.updateBot(owner.id, { paused: true })
  rt.hops.clear()
  sessions = []
  chats.length = 0
  writer = writes
  reviewer = passes
})
after(async () => {
  await reset()
  hooks.deregister()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('an answer to an older question, or to none, changes nothing', async () => {
  const { id, ask: first } = await waitingDraft()
  // Two people look at the first draft. One of them asks for changes.
  assert.equal((await post(id, { ask: first.id, decision: 'revise', note: 'Shorter.' })).status, 200)
  const second = await nextAsk(id, first.id)
  const step = runStore.stepsOf(id).at(-1).id
  const before = runStore.traceOf(id)

  for (const decision of ['accept', 'revise', 'cancel']) {
    const stale = await post(id, { ask: first.id, decision, note: 'Go.' })
    assert.equal(stale.status, 409, decision)
    assert.match((await stale.json()).error, /changed after you opened it/)
    const incomplete = [
      { decision, note: 'Go.' }, { decision, note: 'Go.', step }, { ask: null, decision, note: 'Go.' }, { ask: '', decision, note: 'Go.' },
      { ask: second, decision, note: 'Go.', step }, { ask: second, decision, note: 'Go.', stop: true },
    ]
    for (const body of incomplete) assert.equal((await post(id, body)).status, 400, JSON.stringify(body))
    for (const wrong of [first.id, null, undefined, '', step]) assert.throws(() => engine.decideRun(id, wrong, decision, 'Go.', 'user'), engine.TaskError)
  }
  assert.deepEqual(runStore.traceOf(id), before)
  assert.deepEqual(draftsFolder(writerBot), [])

  assert.equal((await post(id, { ask: second, decision: 'accept', note: '' })).status, 200)
  assert.equal((await ended(id)).status, 'succeeded')
  assert.deepEqual(decisionsOf(id).map((s) => s.result.decision), ['revise', 'accept'])
})

test('a finished task can be taken off the dashboard, and only from there', async () => {
  const { id } = await waitingDraft()
  assert.equal((await post(id, { clear: true })).status, 409)
  await answer(id, 'accept')
  const { deliveredPath } = await ended(id)
  const listed = async () => (await (await dashboardRoute.GET()).json()).deliverables.some((d) => d.runId === id)
  assert.equal(await listed(), true)
  assert.equal((await post(id, { clear: true })).status, 200)
  assert.equal(await listed(), false)
  assert.equal(runStore.getRun(id).status, 'succeeded')
  assert.ok(fs.existsSync(deliveredPath))
  assert.equal((await post('gone', { clear: true })).status, 409)
})

test('sending a decision twice records it once', async () => {
  for (const decision of ['accept', 'revise', 'cancel']) {
    const { id, ask } = await waitingDraft()
    writer = never
    const body = { ask: ask.id, decision, note: 'Once.' }
    const answers = await Promise.all([post(id, body), post(id, body), post(id, body)])
    assert.deepEqual(answers.map((r) => r.status), [200, 409, 409], decision)
    assert.equal(eventsOf(id, 'decided').length, 1)
    assert.equal(decisionsOf(id).length, decision === 'cancel' ? 0 : 1)
    assert.equal(runStore.saveDecision(id, ask.id, { decision, note: '', by: 'user', nodeId: null, attempt: 1 }), null)
    writer = writes
  }
})

test('each question has its own id and names the draft it is about', async () => {
  const seen = new Set()
  const { id } = await waitingDraft()
  for (let round = 1; round <= 3; round++) {
    const { ask } = runStore.getRun(id)
    const draft = latestArtifact(runStore.stepsOf(id))
    assert.equal(ask.draft, createHash('sha256').update(fs.readFileSync(draft.path)).digest('hex'))
    assert.deepEqual([eventsOf(id, 'asked').at(-1).data.ask, eventsOf(id, 'asked').at(-1).data.draft], [ask.id, ask.draft])
    seen.add(ask.id).add(ask.draft)
    await answer(id, 'revise', 'Again.')
    assert.deepEqual([eventsOf(id, 'decided').at(-1).data.ask, eventsOf(id, 'decided').at(-1).data.draft], [ask.id, ask.draft])
    await nextAsk(id, ask.id)
  }
  assert.equal(seen.size, 6)

  writer = () => ({ status: 'missing_information', summary: '', questions: ['Who reads it?'] })
  assert.equal((await run()).ask.draft, null)
})

// Nothing wrong is handed over, but the approval is saved and then ends the task as failed.
test('a draft that changed on disk is refused, and the task can still be opened', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { id, ask } = await waitingDraft()
  fs.appendFileSync(latestArtifact(runStore.stepsOf(id)).path, ' Changed.')
  const said = await answer(id, 'accept')
  assert.deepEqual([said.status, runStore.getRun(id).ask], [409, ask])
  assert.equal((await get(id)).draft, null)
})

test('stopping work and answering a question are different requests', async () => {
  writer = never
  const { id: running } = await engine.startTask(task())
  await until('the draft to start', () => runStore.getRun(running).status === 'running')
  assert.equal((await post(running, { ask: 'x', decision: 'cancel', note: '' })).status, 409)
  assert.equal(runStore.getRun(running).status, 'running')
  assert.equal((await post(running, { stop: true })).status, 200)
  assert.deepEqual([runStore.getRun(running).status, runStore.stepsOf(running).at(-1).status], ['cancelled', 'cancelled'])

  hold()
  const { id: queued } = await engine.startTask(task())
  assert.equal(runStore.getRun(queued).status, 'queued')
  const { id: parent } = await engine.startTask(task({ goal: 'Whole' }))
  runStore.updateRun(parent, { status: 'waiting_child' })
  const { id: part } = await engine.startTask(task({ goal: 'Part', part: true, parentRunId: parent }))
  for (const id of [queued, parent]) assert.equal((await post(id, { stop: true })).status, 200)
  assert.deepEqual([queued, parent, part].map((id) => runStore.getRun(id).status), ['cancelled', 'cancelled', 'cancelled'])
  release()

  writer = writes
  const { id: waiting } = await waitingDraft()
  const before = runStore.traceOf(waiting)
  const refused = await post(waiting, { stop: true })
  assert.equal(refused.status, 409)
  assert.match((await refused.json()).error, /changed after you opened it/)
  assert.deepEqual(runStore.traceOf(waiting), before)

  await answer(waiting, 'accept')
  await ended(waiting)
  for (const id of [waiting, running]) {
    const over = runStore.traceOf(id)
    assert.equal((await post(id, { stop: true })).status, 409)
    assert.deepEqual(runStore.traceOf(id), over)
  }
  assert.equal((await post('nobody', { stop: true })).status, 409)
  for (const stop of [false, 'true', null]) assert.equal((await post(waiting, { stop })).status, 400)
})

test('a decision is saved whole or not at all', async () => {
  const { id, ask } = await waitingDraft()
  const before = saved()
  const parts = {
    accept: ['INSERT ON steps', 'INSERT ON events', 'UPDATE ON runs'],
    revise: ['INSERT ON steps', 'INSERT ON events', 'UPDATE ON runs'],
    cancel: ['UPDATE ON runs', 'INSERT ON events'],
  }
  for (const [decision, writesOf] of Object.entries(parts)) {
    for (const part of writesOf) {
      globalThis.__willbotRuns.exec(`CREATE TEMP TRIGGER broken BEFORE ${part.replace('ON ', 'ON main.')} BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
      await assert.rejects(post(id, { ask: ask.id, decision, note: 'Go.' }), /disk full/, `${decision}: ${part}`)
      globalThis.__willbotRuns.exec('DROP TRIGGER broken')
      assert.equal(saved(), before, `${decision}: ${part}`)
    }
  }
  assert.equal((await dashboard()).decisions.length, 1)

  hold()
  const from = new Date().toISOString()
  assert.equal((await post(id, { ask: ask.id, decision: 'revise', note: ' Shorter. ' })).status, 200)
  const now = runStore.traceOf(id)
  const step = now.steps.at(-1)
  assert.deepEqual([now.run.status, now.run.ask, step.result], ['queued', null, { kind: 'human', decision: 'revise', note: 'Shorter.', by: 'user' }])
  assert.ok(step.endedAt >= from)
  const decided = now.events.at(-1)
  assert.deepEqual([decided.type, decided.stepId, decided.data], ['decided', step.id, { ask: ask.id, draft: ask.draft, decision: 'revise', note: 'Shorter.', by: 'user' }])
})

test('cancelling a waiting task keeps who decided it and about what', async () => {
  const { id, ask } = await waitingDraft()
  assert.equal((await answer(id, 'cancel')).status, 200)
  const { run: now, events } = runStore.traceOf(id)
  assert.deepEqual([now.status, now.ask, now.reported], ['cancelled', null, 'cancelled'])
  assert.deepEqual(events.slice(-2).map((e) => [e.type, e.data]), [
    ['decided', { ask: ask.id, draft: ask.draft, decision: 'cancel', note: '', by: 'user' }], ['finished', { status: 'cancelled' }],
  ])
  assert.deepEqual([(await dashboard()).decisions, draftsFolder(writerBot)], [[], []])
})

test('a restart between a decision and its delivery delivers and reports it once', async () => {
  // Not told about the question yet, so an outdated message could still go out.
  const { id } = await waitingDraft()
  assert.equal(runStore.getRun(id).reported, null)
  hold()
  assert.equal((await answer(id, 'accept', 'Fine.')).status, 200)
  assert.deepEqual([runStore.getRun(id).status, draftsFolder(writerBot)], ['queued', []])
  store.updateBot(owner.id, { paused: false })
  reopen()
  assert.deepEqual([taskAsks(), (await dashboard()).decisions], [[], []])

  release()
  engine.pump()
  await until('the result to be told', () => runStore.getRun(id).reported === 'succeeded')
  await until('the chat to get it', () => chats.length)
  for (let i = 0; i < 3; i++) {
    reopen()
    engine.pump()
    await pause(5)
  }
  assert.deepEqual(draftsFolder(writerBot), ['post.md'])
  assert.deepEqual([decisionsOf(id).length, eventsOf(id, 'decided').length, eventsOf(id, 'finished').length, eventsOf(id, 'reported').length], [1, 1, 1, 1])
  assert.equal(chats.length, 1)
  assert.match(chats[0], /Done after 1 draft/)
  assert.doesNotMatch(chatOf(owner), /Needs you/)
})

test('a crash after the file was put in place does not deliver a second one', async () => {
  const { id } = await waitingDraft()
  hold()
  await answer(id, 'accept')
  const { name, path: draft } = latestArtifact(runStore.stepsOf(id))
  const folder = path.join(store.getBot(writerBot.id).folder, 'drafts')
  fs.mkdirSync(folder, { recursive: true })
  fs.copyFileSync(draft, path.join(folder, name))
  reopen()
  release()
  engine.pump()
  assert.equal((await ended(id)).status, 'succeeded')
  assert.deepEqual(draftsFolder(writerBot), ['post.md'])
})

test('an answer during the check before a message stops that message, not the next one', async () => {
  let let_go
  const asked = []
  globalThis.__billing = (folder) => {
    if (folder !== store.getBot(owner.id).folder) return null
    asked.push(folder)
    return new Promise((resolve) => { let_go = () => resolve(null) })
  }
  store.updateBot(owner.id, { paused: false })
  const { id, ask } = await waitingDraft()
  await until('the check to start', () => asked.length)
  await answer(id, 'revise', 'Shorter.')
  const second = await nextAsk(id, ask.id)
  await pause(5)
  globalThis.__billing = undefined
  let_go()
  await pause(5)
  assert.doesNotMatch(chatOf(owner), new RegExp(ask.id))
  assert.ok(!chats.some((c) => c.includes(ask.id)))
  // The scheduler does this every half minute.
  engine.pump()
  await until('the next question to be told', () => chats.length)
  assert.equal(chats.length, 1)
  assert.match(chats[0], new RegExp(second))
  assert.equal(runStore.getRun(id).reported, 'waiting_human')
})

// A waiting task as an older will-bot left it: no ask, and a tracked item with
// the same words. The user has a reminder of their own with that very title.
async function oldTask({ told = true } = {}) {
  const { id } = await waitingDraft()
  const title = 'Decide on: Write a post'
  const linked = store.createItem(owner.id, { title, status: 'needs_you' })
  if (told) store.saveItems(store.readItems().map((i) => ({ ...i, phoneNotice: 'sent' })))
  const reminder = store.createItem(owner.id, { title, status: 'needs_you' })
  hold()
  edit("UPDATE runs SET data = json_set(json_remove(data, '$.ask'), '$.itemId', ?) WHERE id = ?", linked.id, id)
  return { id, linked, reminder }
}
const itemOf = ({ id }) => store.readItems().find((i) => i.id === id)

test('a waiting task from an older version gets a question once, and its old item is hidden', async () => {
  const { id, linked, reminder } = await oldTask()
  const { ask, itemId } = runStore.getRun(id)
  assert.equal(itemId, linked.id)
  assert.deepEqual([ask.draft, ask.at, ask.notice], [latestArtifact(runStore.stepsOf(id)).sha256, eventsOf(id, 'asked').at(-1).at, null])
  const after = saved()
  const items = fs.readFileSync(path.join(tmp, 'data', 'items.json'), 'utf8')
  for (let i = 0; i < 2; i++) reopen()
  assert.equal(saved(), after)

  assert.deepEqual(ownItems().map((i) => i.id), [reminder.id])
  assert.deepEqual(new Set((await dashboard()).decisions.map((d) => d.key)), new Set([`run:${id}`, `item:${reminder.id}`]))
  assert.equal((await dashboard()).decisions.length, 2)
  assert.equal(fs.readFileSync(path.join(tmp, 'data', 'items.json'), 'utf8'), items)

  release()
  for (let i = 0; i < 2; i++) engine.pump()
  assert.deepEqual([itemOf(linked).status, itemOf(reminder), runStore.getRun(id).itemId, runStore.getRun(id).ask], ['done', reminder, null, ask])
  assert.equal((await dashboard()).decisions.length, 2)
  assert.equal((await answer(id, 'accept')).status, 200)
  await ended(id)
  assert.deepEqual((await dashboard()).decisions.map((d) => d.key), [`item:${reminder.id}`])
})

test('a phone notice the old item still owed is owed by the task', async () => {
  const { id, linked } = await oldTask({ told: false })
  assert.equal(runStore.getRun(id).ask.notice, null)
  release()
  engine.pump()
  assert.deepEqual([runStore.getRun(id).ask.notice, itemOf(linked).phoneNotice], ['pending', null])
})

// While its old item is still open, list_items and the note about open items name it as well as the task.
test('nothing an employee reads names the old item of a waiting task', async () => {
  const { id, linked, reminder } = await oldTask()
  await agent.sendUserMessage(store.updateBot(owner.id, { paused: false }), 'Hello', [], null)
  await until('the message', () => chats.length)
  assert.deepEqual(
    { list: (await toolList(owner)).map((row) => row.task ?? row.id), note: [reminder, linked].map((i) => chats[0].includes(i.id)) },
    { list: [reminder.id, id], note: [true, false] },
  )
})

test('an old item that cannot be closed never brings an answered task back', async () => {
  const { id, linked, reminder } = await oldTask()
  assert.equal(runStore.getRun(id).itemId, linked.id)
  release()
  const { renameSync } = fs
  let failed = 0
  const broken = mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('items.json')) {
      failed++
      throw new Error('disk full')
    }
    return renameSync(from, to)
  })
  const quiet = mock.method(console, 'error', () => {})
  assert.equal((await answer(id, 'accept', 'Fine.')).status, 200)
  await ended(id)
  assert.ok(failed > 0)
  assert.equal(itemOf(linked).status, 'needs_you')

  const only = async () => {
    assert.deepEqual((await dashboard()).decisions.map((d) => d.key), [`item:${reminder.id}`])
    assert.deepEqual(await listed().then((l) => [l.tasks, l.items.filter((i) => i.status === 'needs_you').map((i) => i.id)]), [[], [reminder.id]])
    assert.equal(botViews().find((b) => b.id === owner.id).needs, 1)
    assert.deepEqual([decisionsOf(id).length, eventsOf(id, 'decided').length], [1, 1])
  }
  await only()
  reopen()
  await only()
  broken.mock.restore()
  quiet.mock.restore()
  engine.pump()
  assert.deepEqual([itemOf(linked).status, runStore.getRun(id).itemId], ['done', null])
  assert.deepEqual(itemOf(reminder), reminder)
  await only()
})

test('every list and badge agrees about a waiting task, before and after the answer', async () => {
  const views = async (bot = owner) => ({
    badge: botViews().filter((b) => b.needs).map((b) => [b.id, b.needs]),
    items: (await listed()).tasks.map((t) => [t.runId, t.botId]),
    chief: (await toolList({ id: 'chief' })).map((t) => [t.task, t.botId]),
    own: (await toolList(bot, { status: 'needs_you' })).map((t) => [t.task, t.botId]),
    dashboard: (await dashboard()).decisions.map((d) => [d.id, d.chatId]),
  })
  for (const decision of ['accept', 'revise', 'cancel']) {
    const { id } = await waitingDraft()
    const row = [[id, owner.id]]
    assert.deepEqual(await views(), { badge: [[owner.id, 1]], items: row, chief: row, own: row, dashboard: row })
    assert.deepEqual([await toolList(writerBot), await toolList(owner, { status: 'waiting' })], [[], []])
    writer = never
    await answer(id, decision, 'Go.')
    assert.deepEqual(await views(), { badge: [], items: [], chief: [], own: [], dashboard: [] }, decision)
    if (decision === 'revise') await post(id, { stop: true })
    writer = writes
  }
  const { id } = await waitingDraft()
  store.deleteBot(owner.id)
  const row = [[id, writerBot.id]]
  assert.deepEqual(await views(writerBot), { badge: [[writerBot.id, 1]], items: row, chief: row, own: row, dashboard: row })
})

const page = (id) => reportRoute.GET(null, params(id))
async function refused(id) {
  const before = runStore.traceOf(id)
  const said = await answer(id, 'accept', 'Use it anyway.')
  assert.equal(said.status, 409)
  assert.deepEqual(runStore.traceOf(id), before)
  const view = await get(id)
  assert.equal(view.draft, null)
  assert.equal(offersOf(view).approve, null)
  assert.equal((await page(id)).status, 404)
  const { decisions, deliverables } = await dashboard()
  assert.deepEqual([decisions.map((d) => [d.id, d.kind]), deliverables], [[[id, 'blocked']], []])
}

test('a report from an incomplete export can be approved by nobody', async () => {
  for (const label of ['partial', 'wrong-count']) {
    const { id } = await run(backlog({ status: STATUS[label] }))
    await refused(id)
    await answer(id, 'cancel')
  }
})

test('a report whose export changed is held back at every moment', async () => {
  writer = () => delivered
  const analyst = () => store.listBots().find((b) => b.template === 'ams-reporting')
  const waiting = await waitingDraft(backlog())
  const [csv] = waiting.brief.sources
  const original = fs.readFileSync(csv.path)
  assert.ok((await get(waiting.id)).draft)
  fs.appendFileSync(csv.path, '\n')
  await refused(waiting.id)

  // Changed after the approval was saved and before the file was handed over.
  fs.writeFileSync(csv.path, original)
  hold()
  assert.equal((await answer(waiting.id, 'accept')).status, 200)
  fs.appendFileSync(csv.path, '\n')
  release()
  engine.pump()
  assert.deepEqual([(await ended(waiting.id)).status, runStore.getRun(waiting.id).deliveredPath, draftsFolder(analyst())], ['failed', null, []])
  assert.equal((await get(waiting.id)).draft, null)

  reviewer = passes
  const done = await run(backlog())
  assert.equal(done.status, 'succeeded')
  assert.equal((await page(done.id)).status, 200)
  assert.equal((await dashboard()).deliverables[0].report.ok, true)
  fs.appendFileSync(done.brief.sources[0].path, '\n')
  assert.deepEqual([(await page(done.id)).status, (await get(done.id)).draft], [404, null])
  const [shown] = (await dashboard()).deliverables
  assert.deepEqual([shown.report.ok, shown.report.preview], [false, undefined])
})

test('accepting a reminder draft sends nothing, also after a restart', async () => {
  const outside = mock.method(globalThis, 'fetch', async () => assert.fail('something was sent'))
  const item = store.createItem(owner.id, { title: 'Vendor date', detail: 'The vendor owes us a delivery date.', status: 'waiting' })
  const [commitment] = (await dashboard()).commitments
  const text = reminderText(commitment, new Date())
  assert.match(text, /Do not send it or contact anyone/)
  assert.match(text, /Waiting for: Vendor date/)

  const { id } = await waitingDraft({ requesterId: null, goal: 'Draft a reminder', details: text })
  hold()
  assert.equal((await answer(id, 'accept')).status, 200)
  reopen()
  release()
  engine.pump()
  assert.equal((await ended(id)).status, 'succeeded')
  const started = sessions.length
  for (let i = 0; i < 3; i++) {
    reopen()
    engine.pump()
    await pause(5)
  }
  assert.deepEqual([sessions.length, chats, outside.mock.callCount(), draftsFolder(writerBot)], [started, [], 0, ['post.md']])
  // Nothing that worked on it had a tool that could send.
  const files = new Set(['Read', 'Glob', 'Grep', 'Skill', 'Write', 'Edit'])
  assert.ok(sessions.some((s) => s.tools.includes('Write')))
  for (const s of sessions) assert.deepEqual([s.tools.filter((t) => !files.has(t)), s.mcpServers ?? {}], [[], {}])
  // The reminder itself is still open: a draft is not an answer from the vendor.
  assert.deepEqual(itemOf(item), item)
  outside.mock.restore()
})
