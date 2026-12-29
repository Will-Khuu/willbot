import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, mock, test } from 'node:test'
import { exportPair, ORDERS, REQUEST, STATUS, writePair } from './backlogFixture.mjs'

// The store, engine, database and files are real, as in engine.test.mjs. Only
// Claude is a stand-in.

const repo = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-dashboard-'))
const lib = new URL('.', import.meta.url).href
const app = new URL('../app/', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__dashboardSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (...args) => args
  `,
  './env': 'export const billingOverride = async () => null; export const sdkEnv = () => ({})',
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
const { AsyncQueue, awaitDecision, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
const { latestArtifact } = await import('./workflow.ts')
const { reportPreview } = await import('./reports.ts')
const { localToday } = await import('./items.ts')
const { readDashboard } = await import('./dashboardData.ts')
const route = await import(`${app}api/dashboard/route.ts`)
process.chdir(repo)

let writer
let reviewer
globalThis.__dashboardSdk = ({ prompt, options }) => {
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

const delivered = { status: 'delivered', summary: 'Wrote it.', questions: [] }
const writes = (text) => ({ folder }) => {
  fs.writeFileSync(path.join(folder, 'post.md'), text)
  return delivered
}
const scoring = (score) => (ids) => ({ claims: [], criteria: ids.map((id, i) => ({ id, evidence: 'ok', findings: score || i ? [] : [{ quote: '', problem: 'Unclear.', fix: 'Clarify.' }], score: i ? 3 : score })) })
const passes = scoring(3)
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

let exports = 0
function backlog(pair = {}) {
  const analyst = store.listBots().find((b) => b.template === 'ams-reporting') ?? store.createBot('AMS Reporting', 'Builds reports.', { template: 'ams-reporting', router: false })
  const sources = writePair(path.join(tmp, `export-${++exports}`), exportPair(pair))
  return { employeeId: analyst.id, goal: 'Backlog report', deliverable: 'backlog.md', sources, report: REQUEST, playbook: undefined }
}
async function finishedReport(pair) {
  writer = () => delivered
  reviewer = passes
  const done = await run(backlog(pair))
  assert.equal(done.status, 'succeeded')
  return done
}
const artifactOf = (r) => latestArtifact(runStore.stepsOf(r.id))

// A record like a real one, for states that would take a long time to reach.
let copies = 0
function copy(from, over = {}, event = { type: 'asked' }) {
  const id = `copy-${++copies}`
  runStore.insertRun({ ...from, id, taskId: id, itemId: null, reported: over.status ?? from.status, ...over })
  if (event) runStore.addEvent(id, event)
  return runStore.getRun(id)
}

function ask(kind, botId, ownerId, card) {
  const { id } = awaitDecision({ kind, botId, ownerId, ...(kind === 'question' ? { questions: card.questions } : {}) }, new AbortController().signal)
  if (card) store.upsertChatItem(ownerId, { kind, id, botId, state: 'pending', at: new Date().toISOString(), ...(kind === 'question' ? { answers: null } : { body: 'SECRET INPUT' }), ...card })
  return id
}
const question = (text) => ({ question: text, header: 'Pick', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false })

function reset() {
  for (const r of runStore.openRuns()) engine.cancelRun(r.id)
  for (const d of [...rt.decisions.values()]) d.resolve('expired')
  runStore.closeRunStore()
  fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true })
}

beforeEach(() => {
  reset()
  store.listBots()
  store.createBot('Reviewer', 'Reviews drafts.', { template: 'reviewer', router: false })
  writerBot = store.createBot('Writer', 'Writes posts.', { router: false })
  owner = store.createBot('Owner', 'Asks for work.', { router: false })
  // Paused, so a finished task doesn't open a chat with it.
  store.updateBot(owner.id, { paused: true })
  writer = writes('A post.')
  reviewer = passes
})
after(() => {
  reset()
  hooks.deregister()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const pendingDraft = async (over) => {
  reviewer = scoring(0)
  const waiting = await run(over)
  assert.equal(waiting.status, 'waiting_human')
  return waiting
}

test('a draft, a blocked report and a question are exactly three decisions', async () => {
  const draft = await pendingDraft()
  const report = await run(backlog({ status: STATUS.partial }))
  assert.ok(draft.itemId && report.itemId)
  const asked = ask('question', writerBot.id, 'chief', { questions: [question('Which site?')] })
  for (const title of ['Vendor date', 'Signed form']) store.createItem(owner.id, { title, status: 'waiting' })
  writer = never
  const { id } = await engine.startTask(task({ goal: 'Still going' }))
  await until('the draft to start', () => runStore.stepsOf(id).length)

  const data = readDashboard()
  assert.deepEqual(new Set(data.decisions.map((d) => d.key)), new Set([`run:${draft.id}`, `run:${report.id}`, `card:${asked}`]))
  assert.equal(data.decisions.length, 3)
  assert.equal(data.commitments.length, 2)
  const byId = Object.fromEntries(data.decisions.map((d) => [d.id, d]))
  assert.equal(byId[draft.id].kind, 'draft')
  assert.equal(byId[report.id].kind, 'blocked')
  assert.match(byId[report.id].detail, /not proven complete/)
  assert.deepEqual([byId[asked].title, byId[asked].kind, byId[asked].botId, byId[asked].chatId], ['Which site?', 'question', writerBot.id, 'chief'])
  const going = data.work.find((w) => w.runId === id)
  assert.deepEqual([going.status, going.line], ['running', 'Writing draft 1'])
  assert.equal(data.work.find((w) => w.runId === draft.id).line, 'Needs your input')
})

test('a waiting task is there without an item, at any age, and once for everyone in it', async () => {
  const first = await pendingDraft()
  store.saveItems([])
  runStore.updateRun(first.id, { itemId: null })
  for (let i = 0; i < 35; i++) copy(first, { status: 'cancelled', createdAt: new Date(Date.now() + 1000 + i).toISOString() }, null)
  assert.ok(!runStore.runsOf(writerBot.id).some((r) => r.id === first.id))
  const { decisions } = readDashboard()
  assert.deepEqual(decisions.map((d) => [d.id, d.botId, d.chatId]), [[first.id, writerBot.id, owner.id]])

  const twin = copy(first)
  assert.deepEqual(new Set(readDashboard().decisions.map((d) => d.id)), new Set([first.id, twin.id]))
  assert.equal(new Set(readDashboard().decisions.map((d) => d.title)).size, 1)
})

test('a waiting task keeps its asking time and goes to an employee who still exists', async () => {
  const waiting = await pendingDraft()
  const asked = runStore.traceOf(waiting.id).events.find((e) => e.type === 'asked').at
  await pause(5)
  runStore.updateRun(waiting.id, { reported: 'waiting_human' })
  assert.equal(readDashboard().decisions[0].since, asked)
  store.deleteBot(owner.id)
  const [row] = readDashboard().decisions
  assert.deepEqual([row.id, row.chatId], [waiting.id, writerBot.id])
})

test('questions from a writer can be answered, also about a usable report', async () => {
  writer = () => ({ status: 'missing_information', summary: '', questions: ['Who reads it?', 'How long?'] })
  await run()
  await run(backlog())
  const { decisions } = readDashboard()
  assert.deepEqual(decisions.map((d) => [d.kind, d.detail]), [['answers', 'Who reads it?'], ['answers', 'Who reads it?']])
  writer = never
  engine.decideRun(decisions[0].id, 'revise', 'Planners.', 'user')
  assert.deepEqual(readDashboard().recent.map((r) => r.decision), ['answer'])
})

test('overdue comes first, then the nearest date, then the oldest', async () => {
  const day = (n) => localToday(new Date(Date.now() + n * 86_400_000))
  const item = (title, due) => store.createItem(owner.id, { title, status: 'needs_you', due })
  for (const [title, due] of [['none 1', null], ['later', day(5)], ['late', day(-1)], ['soon', day(1)], ['later still', day(6)], ['none 2', null], ['very late', day(-9)]]) {
    item(title, due)
    await pause(2)
  }
  const waiting = await pendingDraft()
  store.saveItems(store.readItems().map((i) => (i.id === waiting.itemId ? { ...i, due: day(2) } : i)))
  assert.deepEqual(readDashboard().decisions.map((d) => d.title), ['very late', 'late', 'soon', 'Write a post', 'later', 'later still', 'none 1', 'none 2'])
})

test('commitments that are due come first, and only a set date counts as one', () => {
  const now = new Date()
  const day = (n) => localToday(new Date(+now + n * 86_400_000))
  for (const [title, due] of [['checked back', null], ['next week', day(7)], ['due today', day(0)], ['late', day(-2)]]) store.createItem(owner.id, { title, status: 'waiting', due })
  store.saveItems(store.readItems().map((i) => (i.title === 'next week' ? { ...i, link: 'javascript:alert(1)' } : i)))
  const { commitments, decisions } = readDashboard(now)
  assert.deepEqual(commitments.map((c) => [c.title, c.dated, c.isDue]), [['late', true, true], ['due today', true, true], ['checked back', false, false], ['next week', true, false]])
  assert.equal(commitments[3].link, null)
  assert.deepEqual(decisions, [])
})

test('marking an item done leaves the live question, and a broken chat does not hide it', () => {
  const item = store.createItem('chief', { title: 'Pick a site', status: 'needs_you' })
  const id = ask('question', 'chief', 'chief', { questions: [question('Which site?'), question('Which day?')] })
  const approval = ask('approval', writerBot.id, owner.id, { action: 'Send the invoice', detail: 'To the client' })
  const plan = ask('approval', writerBot.id, owner.id, { action: 'Follow this plan', plan: true })
  store.updateItem(item.id, { status: 'done' }, 'user')
  const rows = () => Object.fromEntries(readDashboard().decisions.map((d) => [d.id, d]))
  assert.deepEqual(new Set(Object.keys(rows())), new Set([id, approval, plan]))
  assert.equal(rows()[id].detail, 'And 1 more question')
  assert.deepEqual([rows()[approval].kind, rows()[approval].title, rows()[approval].detail, rows()[plan].kind], ['approval', 'Send the invoice', 'To the client', 'plan'])
  assert.ok(!JSON.stringify(readDashboard()).includes('SECRET INPUT'))
  fs.writeFileSync(path.join(tmp, 'data', 'chats', 'chief.json'), '{')
  const quiet = mock.method(console, 'error', () => {})
  assert.equal(rows()[id].title, 'Asks you a question')
  quiet.mock.restore()
})

test('a finished report shows the figures of its export and nothing private', async () => {
  const done = await finishedReport()
  const finishedAt = runStore.traceOf(done.id).events.find((e) => e.type === 'finished').at
  const data = readDashboard()
  assert.deepEqual(data.deliverables, [{
    runId: done.id, botId: done.employeeId, chatId: owner.id, title: 'Backlog report', file: path.basename(done.deliveredPath), finishedAt, exceptions: false,
    report: { ok: true, preview: { overdue: 5, ready: 2, blocked: 2, inProgress: 1, readyHours: 9, hoursUnknown: 0, pulled: '2026-12-28 06:00 (local time)', synthetic: true } },
  }])
  assert.ok(!JSON.stringify(data).includes(tmp))
  assert.deepEqual(data.decisions, [])
})

test('unknown hours stay unknown', async () => {
  const some = await finishedReport({ csv: ORDERS.replace('2026-12-24,3', '2026-12-24,') })
  const { preview } = reportPreview(some, artifactOf(some))
  assert.deepEqual([preview.readyHours, preview.hoursUnknown], [6, 1])
  const none = await finishedReport({ csv: ORDERS.replace('2026-12-24,3', '2026-12-24,').replace('2026-12-21,6', '2026-12-21,') })
  assert.deepEqual([reportPreview(none, artifactOf(none)).preview.readyHours, reportPreview(none, artifactOf(none)).preview.hoursUnknown], [null, 2])
})

test('an export or draft that does not hold up gives no figures', async () => {
  const good = await finishedReport()
  const draft = artifactOf(good)
  for (const label of ['partial', 'unchecked', 'wrong-count']) {
    const held = await run(backlog({ status: STATUS[label] }))
    const got = reportPreview(held, draft)
    assert.equal(got.ok, false, label)
    assert.match(got.problem, /not proven complete/)
  }
  const file = path.join(tmp, 'other.md')
  const text = fs.readFileSync(draft.path, 'utf8').replace('| Overdue | 5 |', '| Overdue | 6 |')
  fs.writeFileSync(file, text)
  const { createHash } = await import('node:crypto')
  const wrong = { name: 'other.md', path: file, sha256: createHash('sha256').update(text).digest('hex'), bytes: text.length }
  assert.equal(reportPreview(good, wrong).ok, false)
  assert.equal(reportPreview(good, null).ok, false)
  assert.equal(reportPreview({ ...good, brief: { ...good.brief, report: null } }, draft), null)
})

test('unchanged files are read once, and any change withdraws the figures', async () => {
  const done = await finishedReport()
  const csv = done.brief.sources[0].path
  const report = () => readDashboard().deliverables[0].report
  const original = fs.readFileSync(csv)
  const day = new Date('2026-01-01T00:00:00Z')
  fs.utimesSync(csv, day, day)
  assert.equal(report().ok, true)
  const reads = mock.method(fs, 'readFileSync')
  const readRuns = () => reads.mock.calls.filter((c) => String(c.arguments[0]).includes(path.join('data', 'runs'))).length
  report()
  report()
  assert.equal(readRuns(), 0)

  // The same size and modification time, so only the change time tells.
  await pause(5)
  fs.writeFileSync(csv, String(original).replace('2026-12-21,6', '2026-12-21,7'))
  fs.utimesSync(csv, day, day)
  assert.equal(fs.statSync(csv).size, original.length)
  assert.equal(report().ok, false)
  const after = readRuns()
  assert.ok(after > 0)
  report()
  assert.equal(readRuns(), after)
  reads.mock.restore()

  await pause(5)
  fs.writeFileSync(csv, original)
  assert.equal(report().ok, true)
  const draft = artifactOf(done).path
  fs.appendFileSync(draft, 'x')
  assert.equal(report().ok, false)
  fs.rmSync(csv)
  assert.deepEqual(report(), { ok: false, problem: 'A file this report needs is missing.' })
})

test('a report whose export changed while it waits is blocked, with the reason', async () => {
  writer = () => delivered
  const waiting = await pendingDraft(backlog())
  assert.equal(readDashboard().decisions[0].kind, 'draft')
  fs.appendFileSync(waiting.brief.sources[0].path, '\n')
  const [row] = readDashboard().decisions
  assert.equal(row.kind, 'blocked')
  assert.match(row.detail, /changed after it was saved/)
})

test('finished work is ordered by when it finished, and accepted exceptions are marked', async () => {
  const waiting = await pendingDraft({ goal: 'Accepted' })
  reviewer = passes
  const passed = await run({ goal: 'Passed' })
  await pause(5)
  engine.decideRun(waiting.id, 'accept', 'Fine.', 'user')
  await until('the end', () => runStore.getRun(waiting.id).status === 'succeeded')
  runStore.updateRun(passed.id, { reported: 'succeeded' })
  copy(passed, { parentRunId: passed.id, requesterId: writerBot.id }, { type: 'finished' })
  const data = readDashboard()
  const fileOf = (id) => path.basename(runStore.getRun(id).deliveredPath)
  assert.deepEqual(data.deliverables.map((d) => [d.title, d.exceptions, d.file, d.report]), [['Accepted', true, fileOf(waiting.id), null], ['Passed', false, fileOf(passed.id), null]])
  assert.deepEqual(data.recent.map((r) => [r.runId, r.decision, r.title]), [[waiting.id, 'accept', 'Accepted']])
  assert.deepEqual(readDashboard(new Date(Date.now() + 8 * 86_400_000)).recent, [])
  for (let i = 0; i < 25; i++) copy(passed, {}, { type: 'finished' })
  assert.equal(readDashboard().deliverables.length, 20)
})

test('parts are shown under their task, and only fresh failures stay', async () => {
  const base = await run()
  const parent = copy(base, { status: 'waiting_child', reason: null, goal: 'Whole' }, null)
  const part = (over, event) => copy(base, { parentRunId: parent.id, requesterId: writerBot.id, employeeId: 'chief', reason: null, ...over }, event)
  const asking = part({ status: 'waiting_human', reason: 'budget' })
  const broken = part({ status: 'failed', reason: 'part_failed' }, { type: 'finished' })
  const alone = copy(base, { status: 'failed', reason: 'fatal_error' }, { type: 'error' })
  const { work, decisions } = readDashboard()
  assert.deepEqual(work.map((w) => [w.runId, w.line]), [[parent.id, 'Waiting for Chief of Staff'], [alone.id, "Couldn't finish: it kept failing for a technical reason."]])
  assert.deepEqual(work[0].children.map((w) => [w.runId, w.line]), [[asking.id, 'Needs your input'], [broken.id, "Couldn't finish: a part of the work failed."]])
  // The child has no draft and asks nothing, so it can't go on as it is.
  assert.deepEqual(decisions.map((d) => [d.id, d.kind, d.detail, d.chatId]), [[asking.id, 'blocked', 'It reached its budget.', owner.id]])
  const later = readDashboard(new Date(Date.now() + 25 * 3_600_000))
  assert.deepEqual([later.work.map((w) => w.runId), later.work[0].children.map((w) => w.runId)], [[parent.id], [asking.id]])
})

test('the next routines of employees who are not paused, soonest first', () => {
  const add = (botId, name, hours, enabled) => store.createRoutine(botId, { name, prompt: 'x', schedule: { kind: 'every', hours }, precheck: null }, new Date(), enabled)
  add(writerBot.id, 'Second', 2)
  add(writerBot.id, 'First', 1)
  add(writerBot.id, 'Off', 1, false)
  add(owner.id, 'Paused', 1)
  for (const hours of [3, 4, 6, 8]) add(writerBot.id, `In ${hours}`, hours)
  assert.deepEqual(readDashboard().routines.map((r) => r.name), ['First', 'Second', 'In 3', 'In 4', 'In 6'])
})

test('an unreadable store is an error, never an empty dashboard', async () => {
  assert.equal(route.GET().status, 200)
  const quiet = mock.method(console, 'error', () => {})
  for (const file of ['items.json', 'routines.json', 'bots.json']) {
    const full = path.join(tmp, 'data', file)
    const before = fs.existsSync(full) ? fs.readFileSync(full) : null
    fs.writeFileSync(full, '[{')
    const response = route.GET()
    assert.equal(response.status, 500, file)
    assert.deepEqual(await response.json(), { error: "Couldn't read the dashboard." })
    if (before) fs.writeFileSync(full, before)
    else fs.rmSync(full)
  }
  runStore.closeRunStore()
  for (const side of ['', '-wal', '-shm']) fs.rmSync(path.join(tmp, 'data', `runs.db${side}`), { force: true })
  fs.writeFileSync(path.join(tmp, 'data', 'runs.db'), 'not a database, only text that is long enough to be read as one')
  assert.equal(route.GET().status, 500)
  quiet.mock.restore()
  runStore.closeRunStore()
  fs.rmSync(path.join(tmp, 'data', 'runs.db'))
})

test('a new installation has nothing to show', async () => {
  reset()
  assert.deepEqual(await route.GET().json(), { decisions: [], commitments: [], deliverables: [], work: [], routines: [], recent: [] })
})
