import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

// One will-bot in a process of its own, for clientWorkspace.test.mjs. Everything is
// real but Claude, which records all it is given.
//   node clientWorkspaceChild.mjs <mode> <JSON of its settings>
// Prints one line of JSON: what was seen, and what the mode found out.

const [mode, settings] = process.argv.slice(2)
const { root, marker, other, seeded } = JSON.parse(settings)
const lib = new URL('.', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__sdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (name, description, schema, run) => ({ name, run })
  `,
  './notify': 'export const notify = async () => {}',
  './keepAwake': 'export const syncKeepAwake = () => {}',
}
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.json')) return { ...next(specifier, context), importAttributes: { type: 'json' } }
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    if (specifier.startsWith('@/lib/')) return next(`${lib}${specifier.slice('@/lib/'.length)}.ts`, context)
    return next(context.parentURL?.startsWith(lib) && specifier.startsWith('./') && !path.extname(specifier) ? `${specifier}.ts` : specifier, context)
  },
})
// The sorter's own limit runs out, only sooner.
const { timeout } = AbortSignal
// Such a limit alone does not keep a process running.
setInterval(() => {}, 1000)
AbortSignal.timeout = (ms) => timeout.call(AbortSignal, ms === 20_000 ? 20 : ms)
// Both will-bots run from here, as two installs of one version would.
process.chdir(root)

const { AsyncQueue } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
const { readDashboard } = await import('./dashboardData.ts')
const { evalsState, runEvals } = await import('./evalRunner.ts')
const { taskTools } = await import('./assignTask.ts')
const { addTest } = await import('./evals.ts')
const { dataPath } = await import('./dataDir.ts')

const seen = []
const see = (what, value) => (seen.push([what, value]), value)
let willbot
let afterDraft = () => {}
// Options hold functions and the tools' own server, which are not text a model gets.
const plain = (options) => JSON.parse(JSON.stringify(options, (key, value) => (key === 'mcpServers' || key === 'abortController' ? undefined : value)))

globalThis.__sdk = ({ prompt, options }) => {
  const events = new AsyncQueue()
  const base = { close: () => events.close(), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
  if (typeof prompt !== 'string') {
    see('chat options', plain(options))
    willbot = options.mcpServers.willbot
    void (async () => {
      for await (const { message } of prompt) {
        see('chat', message.content)
        events.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, session_id: 'chat', parent_tool_use_id: null })
        events.push({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 'chat' })
      }
    })()
    return {
      ...base, initializationResult: async () => ({}), mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
      setPermissionMode: async () => {}, setModel: async () => {}, applyFlagSettings: async () => {}, interrupt: async () => ({ still_queued: [] }),
    }
  }
  const asked = options.outputFormat?.schema.properties ?? {}
  const role = asked.unrelated ? 'sort' : asked.criteria ? 'review' : asked.pass ? 'grade' : asked.status ? 'draft' : asked.kind ? 'classify' : asked.fits ? 'route' : 'plan'
  see(role, { prompt, options: plain(options) })
  options.abortController?.signal.addEventListener('abort', () => events.close())
  const answers = {
    // Never answers, so its time runs out.
    sort: null,
    review: () => ({ claims: [], criteria: asked.criteria.items.properties.id.enum.map((id) => ({ id, evidence: 'ok', findings: [], score: 3 })) }),
    grade: () => ({ pass: true, reason: 'ok' }),
    classify: () => ({ playbook: 'none', newTask: true, kind: 'everyday', reason: '' }),
    route: () => ({ reason: '', fits: [] }),
    plan: () => undefined,
    draft: () => {
      const name = /^Write the finished work to .*?([^/\\]+\.md)\. /m.exec(prompt)[1]
      fs.writeFileSync(path.join(options.additionalDirectories[0], name), `A post for ${marker}.`)
      afterDraft()
      return { status: 'delivered', summary: 'Wrote it.', questions: [] }
    },
  }
  if (answers[role]) {
    events.push({ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: 'I would answer directly.', total_cost_usd: 0.1, modelUsage: {}, structured_output: answers[role]() })
    events.close()
  }
  return { ...base, getContextUsage: async () => ({ memoryFiles: [], skills: null }) }
}

async function until(what, ready) {
  for (let i = 0; i < 5000; i++) {
    const got = ready()
    if (got) return got
    await pause(1)
  }
  throw new Error(`Timed out waiting: ${what}`)
}
const settled = (id) => until('the task to settle', () => {
  const run = runStore.getRun(id)
  return !['queued', 'running', 'waiting_child'].includes(run.status) && (run.requesterId === null || run.reported === run.status) && run
})
const call = async (name, input, tools = willbot.tools) => see(`tool ${name}`, await tools.find((t) => t.name === name).run(input))
const MODEL_ROLES = ['chat', 'sort', 'review', 'grade', 'draft', 'classify', 'route', 'plan']
const modelCalls = () => seen.filter(([what]) => MODEL_ROLES.includes(what)).length
const problem = async (go) => {
  const before = modelCalls()
  let error = null
  try {
    const out = await go()
    error = out?.isError ? out.content[0].text : null
  } catch (e) {
    error = e.message
  }
  return { error, calls: modelCalls() - before }
}

function team() {
  store.listBots()
  store.updateBot('chief', { router: false })
  const reviewer = store.createBot('Reviewer', 'Reviews drafts.', { template: 'reviewer', router: false })
  const writer = store.createBot('Writer', 'Writes posts.', { router: false })
  const source = path.join(store.ensureFolder(writer), 'facts.md')
  fs.writeFileSync(source, `The facts of ${marker}.`)
  return { writer, reviewer, source }
}
const task = ({ writer, source }, over = {}) => ({ requesterId: null, employeeId: writer.id, goal: `Write a post for ${marker}`, deliverable: 'post.md', sources: [source], playbook: null, ...over })

// A client's whole day: every kind of record is made, then used.
async function work() {
  const t = team()
  store.appendMemory(t.writer.id, `Writer memory ${marker}`)
  store.appendMemory(t.reviewer.id, `Reviewer memory ${marker}`)
  store.appendMemory('chief', `Chief memory ${marker}`)
  store.saveHandbook({ howWeWork: `How we work ${marker}`, aboutMe: [{ date: '2026-12-01', text: `About me ${marker}` }] }, 'user')
  store.upsertChatItem('chief', { kind: 'user', id: 'old', text: `Past chat ${marker} pump`, at: '2026-12-01T00:00:00.000Z' })
  store.newChat('chief')
  store.createItem('chief', { title: `Reminder ${marker}`, status: 'needs_you' })
  const { id } = await engine.startTask(task(t, { requesterId: 'chief' }))
  const run = await settled(id)
  await until('the Chief to hear it', () => seen.some(([what]) => what === 'chat'))
  await call('search_history', { query: 'pump', limit: 10 })
  await call('list_items', {})
  await call('list_teammates', {})
  store.updateEvals(t.writer.id, (file) => addTest(addTest(file, { input: `Test request ${marker}`, expectPlaybook: null, lookFor: `Look for ${marker}` }, 'plan', new Date()), { input: run.brief.goal, expectPlaybook: null, lookFor: '', runId: id }, 'again', new Date()))
  await runEvals(t.writer.id)
  see('evals', evalsState(t.writer))
  see('dashboard', readDashboard())
  see('history', runStore.traceOf(id))
  return { bots: { writer: t.writer.id, reviewer: t.reviewer.id }, run: id, status: run.status, delivered: run.deliveredPath, config: process.env.CLAUDE_CONFIG_DIR, results: evalsState(t.writer).runs[0].results.map((r) => [r.kind, r.pass]) }
}

// Someone puts the other client's records where this one's belong, one kind at a time.
async function mixed() {
  const t = team()
  await agent.closeSession('chief')
  const from = (...parts) => path.join(other, ...parts)
  const out = {}
  const swap = async (name, mine, theirs, go) => {
    const before = fs.existsSync(mine) ? fs.readFileSync(mine) : null
    fs.mkdirSync(path.dirname(mine), { recursive: true })
    fs.copyFileSync(theirs, mine)
    out[name] = await problem(go)
    if (before) fs.writeFileSync(mine, before)
    else fs.rmSync(mine)
  }
  const start = (over) => () => engine.startTask(task(t, over))
  await swap('memory', dataPath('memory', `${t.writer.id}.md`), from('memory', `${seeded.bots.writer}.md`), start())
  await swap('reviewer memory', dataPath('memory', `${t.reviewer.id}.md`), from('memory', `${seeded.bots.reviewer}.md`), start())
  await swap('handbook', dataPath('handbook.json'), from('handbook.json'), start())
  const past = fs.readdirSync(from('chats', 'chief'))[0]
  await swap('past chat', dataPath('chats', 'chief', past), from('chats', 'chief', past), () => store.openChat('chief', past.replace('.json', '')))
  await swap('evals', dataPath('evals', `${t.writer.id}.json`), from('evals', `${seeded.bots.writer}.json`), () => runEvals(t.writer.id))
  await swap('items', dataPath('items.json'), from('items.json'), () => readDashboard())

  const theirFile = from('workspaces', seeded.bots.writer, 'facts.md')
  const link = path.join(root, `link-${process.pid}.md`)
  fs.symlinkSync(theirFile, link)
  out.source = await problem(start({ sources: [theirFile] }))
  out['linked source'] = await problem(start({ sources: [link] }))
  out['assigned source'] = await problem(() => call('assign_task', { goal: 'Write it', details: '', deliverable: 'post.md', sources: [theirFile] }, taskTools(store.getBot('chief'))))
  fs.rmSync(link)
  for (const patch of [{ extraFolders: [from('workspaces')] }, { folder: from('workspaces', seeded.bots.writer) }]) {
    const kind = Object.keys(patch)[0]
    const { folder, extraFolders } = store.getBot(t.writer.id)
    store.updateBot(t.writer.id, patch)
    out[`${kind} task`] = await problem(start())
    out[`${kind} chat`] = await problem(() => store.ensureFolder(store.getBot(t.writer.id)))
    store.updateBot(t.writer.id, { folder, extraFolders })
  }
  const guide = path.join(store.ensureFolder(t.writer), 'ORDERS_guide.md')
  fs.writeFileSync(guide, '# ORDERS\n\n- Environment: somewhere-else\n')
  out.export = await problem(start({ sources: [guide] }))

  // A task record: this workspace's own finished one, with another stamp, or none.
  const own = await settled((await engine.startTask(task(t))).id)
  const steps = runStore.stepsOf(own.id)
  const put = (id, workspace, over = {}) => {
    runStore.insertRun({ ...own, id, taskId: id, status: 'queued', reason: null, reported: null, requesterId: 'chief', ...over, brief: { ...own.brief, goal: `Copied ${seeded.marker}`, workspace } })
    const made = runStore.startStep({ ...steps[0], runId: id })
    runStore.endStep(made.id, { status: 'done', result: { ...steps[0].result, summary: `Copied ${seeded.marker}` } })
    runStore.addEvent(id, { type: 'tool', data: { output: `Copied ${seeded.marker}` } })
  }
  const show = (id) => {
    see('dashboard', readDashboard())
    see('history', runStore.traceOf(id))
  }
  for (const [name, stamp] of [['other stamp', seeded.workspace], ['no stamp', null]]) {
    const id = `copied-${name}`
    out[name] = await problem(async () => {
      put(id, stamp)
      engine.pump()
      const run = await settled(id)
      out[`${name} status`] = [run.status, run.reason, runStore.stepsOf(id).length]
      show(id)
      await call('list_items', {}, (await import('./itemTools.ts')).itemTools(store.getBot('chief')))
      // Answering it does not get it going either.
      out[`${name} answered`] = ['revise', 'accept'].map((decision) => {
        try {
          return engine.decideRun(id, run.ask.id, decision, 'Go on', 'user').status
        } catch (e) {
          return e.message
        }
      })
      out[`${name} cancelled`] = engine.decideRun(id, run.ask.id, 'cancel', '', 'user').status
      show(id)
    })
  }
  // A folder goes wrong between the draft and its review, and is put right again.
  afterDraft = () => store.updateBot(t.writer.id, { extraFolders: [from('workspaces')] })
  const stopped = await settled((await engine.startTask(task(t))).id)
  store.updateBot(t.writer.id, { extraFolders: [] })
  afterDraft = () => {}
  engine.decideRun(stopped.id, stopped.ask.id, 'revise', '', 'user')
  out.resumed = [stopped.status, (await settled(stopped.id)).status, runStore.stepsOf(stopped.id).map((s) => s.node)]

  // A helper's finished task with another stamp hands nothing to the task that asked.
  out['copied child'] = await problem(async () => {
    put('child', seeded.workspace, { status: 'succeeded', reported: 'succeeded', parentRunId: 'parent', parentStepId: 'none' })
    runStore.insertRun({ ...own, id: 'parent', taskId: 'parent', status: 'queued', reason: null, reported: null })
    engine.pump()
    out['copied child status'] = (await settled('parent')).status
  })
  // A playbook suggestion drawn from another client's task, still to be worked on.
  runStore.insertSuggestion({
    id: 'copied', employeeId: t.writer.id, playbook: 'post.md', version: 'v', status: 'writing', reasons: [], corrections: [{ request: seeded.marker, did: '', wanted: '' }], correctionsSeen: 1,
    evidence: ['copied-other stamp'], heldOut: [], original: null, proposal: null, trials: [], verdict: null, file: null, error: null, costUsd: 0, createdAt: new Date().toISOString(), itemId: null,
  })
  out.suggestions = [runStore.suggestionsOf(t.writer.id).length, runStore.openSuggestions().length]
  // A saved test that does another client's task again.
  store.updateEvals(t.writer.id, (file) => addTest(file, { input: 'Again', expectPlaybook: null, lookFor: '', runId: 'copied-other stamp' }, 'copied', new Date()))
  out['saved test'] = await problem(() => runEvals(t.writer.id))
  out['saved test result'] = store.readEvals(t.writer.id).runs[0].results.map((r) => [r.pass, r.error])
  out.said = see('chat file', store.readChat(t.writer.id)).items.map((i) => i.label).filter(Boolean)
  return out
}

// An ordinary will-bot: one failed sort still keeps every note, and no file changes shape.
async function ordinary() {
  const t = team()
  store.appendMemory(t.writer.id, `Writer memory ${marker}`)
  const run = await settled((await engine.startTask(task(t))).id)
  const files = { memory: fs.readFileSync(dataPath('memory', `${t.writer.id}.md`), 'utf8'), bots: fs.readFileSync(dataPath('bots.json'), 'utf8') }
  const theirs = path.join(other, 'workspaces', seeded.bots.writer, 'facts.md')
  const outside = await problem(() => engine.startTask(task(t, { sources: [theirs] })))
  return { status: run.status, workspace: run.brief.workspace, notes: run.brief.notes, files, config: process.env.CLAUDE_CONFIG_DIR ?? null, outside }
}

const found = await { work, mixed, ordinary }[mode]()
await agent.closeSession('chief')
runStore.closeRunStore()
process.stdout.write(`${JSON.stringify({ seen, found })}\n`, () => process.exit(0))
