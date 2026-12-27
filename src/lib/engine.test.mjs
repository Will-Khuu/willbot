import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'

// The engine, database, files, checks and chat are real. Only Claude is a
// stand-in: each test says what the writer and the reviewer do.

const repo = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-engine-'))
const sourceDir = new URL('.', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__engineSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (...args) => args
  `,
  './env': 'export const billingOverride = async () => globalThis.__billing ?? null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.json')) return { ...nextResolve(specifier, context), importAttributes: { type: 'json' } }
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
fs.symlinkSync(path.join(repo, 'marketplace'), path.join(tmp, 'marketplace'))
fs.symlinkSync(path.join(repo, 'employee-kit'), path.join(tmp, 'employee-kit'))
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
const improver = await import('./improver.ts')
const { learningTools } = await import('./learning.ts')
const { runEvals } = await import('./evalRunner.ts')
process.chdir(repo)

const SOURCE = path.join(tmp, 'facts.md')
fs.writeFileSync(SOURCE, 'PartFinder searches the parts list by photo. It works with JDE release 9.2.')
const GOOD = 'PartFinder searches the parts list by photo.'
const BAD = 'PartFinder cuts downtime by 40%.'

let calls
let writer
let reviewer
let suggester
let sorter
let writerBot
// Stands in for Claude Code. A chat session keeps its prompt open; a task step has an answer format.
globalThis.__engineSdk = ({ prompt, options }) => {
  if (typeof prompt !== 'string') return chatSession(prompt)
  const events = new AsyncQueue()
  const { criteria, edits, unrelated } = options.outputFormat.schema.properties
  const role = unrelated ? 'sort' : edits ? 'suggest' : criteria ? 'review' : 'draft'
  const call = { role, prompt, options }
  calls.push(call)
  const count = calls.filter((c) => c.role === role).length
  const end = (result) => {
    events.push({ type: 'result', subtype: 'success', is_error: false, session_id: `s${calls.length}`, result: '', total_cost_usd: 0.1,
      modelUsage: { sonnet: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } }, ...result })
    // A one-prompt session is over once it has answered.
    events.close()
  }
  const file = path.join(options.additionalDirectories?.[0] ?? tmp, 'post.md')
  const write = (text) => {
    events.push({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-test', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: file, content: text } }] } })
    fs.writeFileSync(file, text)
    events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
  }
  options.abortController.signal.addEventListener('abort', () => events.close())
  events.push({ type: 'system', subtype: 'hook_response', hook_event: 'SessionStart', output: 'You have testkit. Use it.' })
  events.push({ type: 'system', subtype: 'init' })
  void (async () => {
    const answer = await (role === 'draft' ? writer : role === 'review' ? reviewer : role === 'sort' ? sorter : suggester)({ call, count, write, end })
    if (answer) end({ structured_output: answer })
  })()
  const getContextUsage = async () => ({
    memoryFiles: [{ path: SOURCE, type: 'User', tokens: 1 }],
    skills: { totalSkills: 40, includedSkills: 1, tokens: 1, skillFrontmatter: [{ name: 'playbooks', path: SOURCE, tokens: 1 }] },
  })
  return { close: () => events.close(), getContextUsage, [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
}
const chats = []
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
const drafts = (...texts) => ({ count, write }) => {
  write(texts[Math.min(count, texts.length) - 1])
  return delivered
}
// Reads the draft in the prompt and catches the made-up number, as the real reviewer should.
const honest = ({ call }) => {
  const bad = /<draft-[^>]*>[^<]*40%/.test(call.prompt)
  const ids = call.options.outputFormat.schema.properties.criteria.items.properties.id.enum
  return {
    claims: [bad
      ? { quote: BAD, source: 'none', source_quote: '', supported: false }
      : { quote: GOOD, source: 'facts.md', source_quote: 'searches the parts list by photo', supported: true }],
    criteria: ids.map((id) => ({ id, evidence: 'ok', findings: [], score: 3 })),
  }
}

async function until(what, ready) {
  for (let i = 0; i < 3000; i++) {
    const got = ready()
    if (got) return got
    await pause(1)
  }
  assert.fail(`Timed out waiting: ${what}`)
}
const settled = (id) => until('the task to settle', () => {
  const run = runStore.getRun(id)
  return !['queued', 'running'].includes(run.status) && (run.requesterId === null || run.reported === run.status) && run
})
const steps = (id) => runStore.stepsOf(id).map((s) => `${s.node}${s.attempt}:${s.status}`)
const task = (over = {}) => ({ requesterId: null, employeeId: writerBot.id, goal: 'Write a post about PartFinder', deliverable: 'post.md', sources: [SOURCE], playbook: null, ...over })

beforeEach(async () => {
  for (const run of writerBot ? runStore.runsOf(writerBot.id) : []) engine.cancelRun(run.id)
  await agent.closeSession('chief')
  runStore.closeRunStore()
  fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true })
  store.listBots()
  store.updateBot('chief', { router: false })
  store.createBot('Reviewer', 'Reviews drafts.', { template: 'reviewer', router: false })
  writerBot = store.createBot('Writer', 'Writes posts.', { router: false })
  rt.hops.clear()
  calls = []
  chats.length = 0
  writer = drafts(GOOD)
  reviewer = honest
  sorter = () => ({ unrelated: [] })
  globalThis.__billing = null
})
after(async () => {
  hooks.deregister()
  await agent.closeSession('chief')
  runStore.closeRunStore()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('one employee finishes a task alone: the file is kept, delivered and recorded', async () => {
  const { id } = await engine.startTask(task({ review: false }))
  const run = await settled(id)
  assert.equal(run.status, 'succeeded')
  assert.equal(run.reason, 'passed')
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), GOOD)
  assert.equal(path.dirname(run.deliveredPath), path.join(writerBot.folder, 'drafts'))
  const trace = runStore.traceOf(id)
  assert.deepEqual(trace.steps.map((s) => s.node), ['draft', 'check'])
  const [draft] = trace.steps
  assert.equal(draft.costUsd, 0.1)
  assert.deepEqual(draft.tokens, { input: 1, cacheWrite: 4, cacheRead: 3, output: 2 })
  assert.ok(draft.context.some((c) => c.what === 'Source' && c.source === 'facts.md'))
  assert.ok(trace.events.some((e) => e.type === 'tool' && e.data.name === 'Write' && e.data.isError === false))
})

test('saying it is done without a file never counts as success', async () => {
  writer = () => delivered
  const { id } = await engine.startTask(task({ review: false }))
  const run = await settled(id)
  assert.equal(run.status, 'waiting_human')
  assert.equal(run.deliveredPath, null)
  const [, check] = runStore.stepsOf(id)
  assert.equal(check.result.evaluation.pass, false)
  assert.equal(check.result.evaluation.verdicts[0].id, 'file-exists')
})

test('a poor draft is caught, revised from the feedback, and passes', async () => {
  writer = drafts(BAD, GOOD)
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.status, 'succeeded')
  assert.deepEqual(steps(run.id), ['draft1:done', 'check1:done', 'review1:done', 'draft2:done', 'check2:done', 'review2:done'])
  const second = calls.filter((c) => c.role === 'draft')[1].prompt
  assert.match(second, /cuts downtime by 40%.*No source supports this/)
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), GOOD)
  // The writer's own account never reaches the reviewer.
  assert.ok(calls.filter((c) => c.role === 'review').every((c) => !c.prompt.includes('Wrote it.')))
})

test('the loop stops after three drafts and asks the user once', async () => {
  const ids = { n: 0 }
  writer = ({ write }) => (write(`Version ${++ids.n}`), delivered)
  // A different problem each time, so it is never simply stuck.
  reviewer = ({ call, count }) => {
    const all = call.options.outputFormat.schema.properties.criteria.items.properties.id.enum
    return { claims: [], criteria: all.map((id, i) => i === count % all.length
      ? { id, evidence: 'no', findings: [{ quote: '', problem: `Problem ${count}`, fix: 'Fix it.' }], score: 1 }
      : { id, evidence: 'ok', findings: [], score: 3 }) }
  }
  const run = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  assert.equal(run.reason, 'max_attempts')
  assert.equal(calls.filter((c) => c.role === 'draft').length, 3)
  const items = store.listItems().filter((i) => i.status === 'needs_you')
  assert.deepEqual(items.map((i) => i.botId), ['chief'])
  assert.equal(run.deliveredPath, null)
})

test('a revision that fixes nothing stops early', async () => {
  writer = drafts(BAD, `${BAD} Try it.`)
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.reason, 'no_improvement')
  assert.equal(calls.filter((c) => c.role === 'draft').length, 2)
})

test('an unchanged draft is not reviewed again', async () => {
  writer = drafts(BAD, BAD)
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.reason, 'no_improvement')
  assert.equal(calls.filter((c) => c.role === 'review').length, 1)
})

test('missing information stops with questions, and the answer finishes the task', async () => {
  writer = ({ count, write }) => (count === 1 ? { status: 'missing_information', summary: '', questions: ['Which release?'] } : (write(GOOD), delivered))
  const { id } = await engine.startTask(task({ requesterId: 'chief' }))
  const waiting = await settled(id)
  assert.equal(waiting.reason, 'missing_information')
  await until('the Chief to hear it', () => chats.some((c) => c.includes('Which release?')))
  assert.throws(() => engine.decideRun(id, 'revise', ' ', 'user'), /Answer the questions/)
  engine.decideRun(id, 'revise', 'Release 9.2', 'user')
  const run = await until('success', () => runStore.getRun(id).status === 'succeeded' && runStore.getRun(id))
  assert.match(calls.filter((c) => c.role === 'draft')[1].prompt, /Release 9\.2/)
  assert.match(calls.find((c) => c.role === 'review').prompt, /notes-from-the-user\.md/)
  assert.equal(store.listItems().find((i) => i.id === waiting.itemId).status, 'done')
  assert.equal(run.reason, 'passed')
})

test('the result reaches the one who assigned it, even if the employee says nothing', async () => {
  const run = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  await until('the Chief to hear it', () => chats.length === 1)
  assert.match(chats[0], /tracked task you assigned/)
  assert.ok(chats[0].includes(run.deliveredPath))
  engine.pump()
  await pause(20)
  assert.equal(chats.length, 1)
})

test('a technical failure is retried without using up a draft, then ends the run', async () => {
  writer = ({ count, write, end }) => (count === 1 ? end({ subtype: 'error_during_execution', errors: ['socket closed'] }) : (write(GOOD), delivered))
  const ok = await settled((await engine.startTask(task())).id)
  assert.equal(ok.status, 'succeeded')
  assert.deepEqual(steps(ok.id).slice(0, 2), ['draft1:error', 'draft1:done'])

  writer = ({ end }) => end({ subtype: 'error_during_execution', errors: ['socket closed'] })
  calls = []
  const bad = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  assert.equal(bad.status, 'failed')
  assert.equal(calls.length, 3)
  await until('the Chief to hear the failure', () => chats.some((c) => /Failed before a first draft[\s\S]*socket closed/.test(c)))
})

test('a restart in the middle of a step finishes the task with no step done twice', async () => {
  let release
  writer = () => new Promise((r) => (release = r))
  const { id } = await engine.startTask(task())
  await until('the draft to start', () => calls.length === 1)
  // What a killed server leaves: a step marked running that nobody is working on.
  globalThis.__willbotEngine.working.delete(id)
  writer = drafts(GOOD)
  engine.pump()
  const run = await settled(id)
  assert.equal(run.status, 'succeeded')
  assert.deepEqual(steps(id), ['draft1:interrupted', 'draft1:done', 'check1:done', 'review1:done'])
  // The lost process answers late. Nothing changes.
  release(delivered)
  await pause(20)
  assert.deepEqual(steps(id), ['draft1:interrupted', 'draft1:done', 'check1:done', 'review1:done'])
})

test('a process without the scheduler lock leaves tasks alone', async () => {
  fs.writeFileSync(path.join(tmp, 'data', 'scheduler.lock'), `${process.ppid}\n`)
  const { id } = await engine.startTask(task())
  await pause(20)
  assert.equal(runStore.getRun(id).status, 'queued')
  assert.equal(calls.length, 0)
})

test('a review that quotes text that is not there is sent back once, then a person decides', async () => {
  reviewer = (step) => {
    const review = honest(step)
    review.claims[0].source_quote = 'cuts costs in half'
    return review
  }
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.reason, 'invalid_review')
  const reviews = calls.filter((c) => c.role === 'review')
  assert.equal(reviews.length, 2)
  assert.match(reviews[1].prompt, /cuts costs in half.* is not in facts\.md/)
})

test('it asks before spending more than the budget', async () => {
  writer = drafts(BAD, GOOD)
  const run = await settled((await engine.startTask(task({ budgetUsd: 0.2 }))).id)
  assert.equal(run.reason, 'budget')
  assert.equal(calls.length, 2)
  engine.decideRun(run.id, 'revise', '', 'user')
  const more = await until('success', () => runStore.getRun(run.id).status === 'succeeded')
  assert.ok(more)
})

test('only the user may accept a draft that did not pass', async () => {
  writer = drafts(BAD, BAD)
  const { id } = await settled((await engine.startTask(task())).id)
  assert.throws(() => engine.decideRun(id, 'accept', '', 'employee'), /Only the user/)
  engine.decideRun(id, 'accept', '', 'user')
  const run = await until('success', () => runStore.getRun(id).status === 'succeeded' && runStore.getRun(id))
  assert.equal(run.reason, 'accepted')
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), BAD)
})

test('cancelling stops the step under way and delivers nothing', async () => {
  writer = () => new Promise(() => {})
  const { id } = await engine.startTask(task())
  await until('the draft to start', () => calls.length === 1)
  engine.cancelRun(id)
  assert.equal(calls[0].options.abortController.signal.aborted, true)
  await pause(20)
  assert.equal(runStore.getRun(id).status, 'cancelled')
  assert.deepEqual(steps(id), ['draft1:cancelled'])
})

test('a paused employee or API billing holds a task instead of failing it', async () => {
  globalThis.__billing = 'ANTHROPIC_API_KEY'
  const { id } = await engine.startTask(task())
  await pause(20)
  assert.equal(calls.length, 0)
  assert.equal(runStore.getRun(id).status, 'queued')
  globalThis.__billing = null
  store.updateBot(writerBot.id, { paused: true })
  engine.pump()
  await pause(20)
  assert.equal(calls.length, 0)
  store.updateBot(writerBot.id, { paused: false })
  engine.pump()
  assert.equal((await settled(id)).status, 'succeeded')
})

test('a task that cannot be done is refused before anything starts', async () => {
  const refused = (over, why) => assert.rejects(engine.startTask(task(over)), why)
  await refused({ employeeId: 'nobody' }, /no employee/)
  await refused({ employeeId: 'chief' }, /doesn't take tasks/)
  await refused({ requesterId: writerBot.id }, /itself/)
  await refused({ deliverable: '../post.md' }, /plain file name/)
  await refused({ sources: [path.join(tmp, 'gone.md')] }, /doesn't exist/)
  store.deleteBot(engine.reviewerFor(writerBot.id).id)
  await refused({}, /need the Reviewer/)
  assert.deepEqual(runStore.runsOf(writerBot.id), [])
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'runs')) && fs.readdirSync(path.join(tmp, 'data', 'runs')).length > 0, false)
})

test('a circle of assignments is refused', async () => {
  const other = store.createBot('Other', 'Helps.', { router: false })
  writer = () => new Promise(() => {})
  const first = await engine.startTask(task({ requesterId: other.id }))
  await assert.rejects(engine.startTask(task({ requesterId: writerBot.id, employeeId: other.id, parentRunId: first.id })), /circle/)
})

test("deleting an employee removes its tasks and their files, and keeps what it delivered", async () => {
  const run = await settled((await engine.startTask(task())).id)
  engine.forgetRuns(writerBot.id)
  assert.equal(runStore.getRun(run.id), null)
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'runs', run.id)), false)
  assert.equal(fs.existsSync(run.deliveredPath), true)
})

test('a second delivery never replaces a different file', async () => {
  const one = await settled((await engine.startTask(task({ review: false }))).id)
  writer = drafts('Another text.')
  const two = await settled((await engine.startTask(task({ review: false }))).id)
  assert.notEqual(one.deliveredPath, two.deliveredPath)
  assert.equal(fs.readFileSync(one.deliveredPath, 'utf8'), GOOD)
})

// The improvement loop: an employee whose playbook never says to open with the
// problem, and a checklist that asks for it.
const PLAYBOOK = '# Post\n\n1. Write the post.\n2. Save it.\n'
const FIX = 'Open with the problem.'
function gapInPlaybook() {
  const skill = path.join(writerBot.folder, '.claude/skills/playbooks')
  fs.mkdirSync(path.join(skill, 'playbooks'), { recursive: true })
  fs.writeFileSync(path.join(skill, 'playbooks/post.md'), PLAYBOOK)
  fs.writeFileSync(path.join(skill, 'verify.md'), '# Verify\n\n1. **Opening.** The first line names the problem.\n2. **Clear.** It reads well.\n')
  // Does what its playbook says, or what the feedback on its last draft says.
  writer = ({ call, write }) => (write(call.prompt.includes(FIX) ? `A worn part has no number. ${GOOD}` : GOOD), delivered)
  reviewer = ({ call }) => {
    const opens = /<draft-[^>]*>\s*A worn part/.test(call.prompt)
    return {
      claims: [],
      criteria: call.options.outputFormat.schema.properties.criteria.items.properties.id.enum.map((id) => (id === 'opening' && !opens
        ? { id, evidence: 'no problem named', findings: [{ quote: GOOD, problem: 'It opens with the product.', fix: FIX }], score: 0 }
        : { id, evidence: 'ok', findings: [], score: 3 })),
    }
  }
  suggester = () => ({ why: 'It never says how to open.', edits: [{ before: '1. Write the post.', after: `1. Write the post. ${FIX}` }] })
  return path.join(skill, 'playbooks/post.md')
}
let taskNumber = 0
const doTasks = async (n) => {
  const ids = []
  for (let i = 0; i < n; i++) ids.push((await settled((await engine.startTask(task({ playbook: 'post.md', goal: `Subject no. ${++taskNumber};` }))).id)).id)
  return ids
}
const suggestions = () => runStore.suggestionsOf(writerBot.id)
const finished = () => until('the suggestion', () => ['ready', 'failed'].includes(suggestions()[0].status) && suggestions()[0])

test('a gap in a playbook is found, a fix is written, and the test shows it helps', async () => {
  const file = gapInPlaybook()
  await doTasks(2)
  assert.deepEqual(suggestions(), [])
  const ids = await doTasks(2)
  const [found] = suggestions()
  assert.equal(found.status, 'found')
  assert.deepEqual(found.reasons.map((r) => [r.id, r.count]), [['opening', 4]])
  assert.equal(store.listItems().filter((i) => i.botId === writerBot.id && i.status === 'needs_you').length, 1)
  // Counting is free: nothing was written or tested yet.
  assert.equal(calls.filter((c) => c.role === 'suggest').length, 0)

  const runsBefore = runStore.runsOf(writerBot.id).length
  calls = []
  improver.startSuggestion(found.id)
  const done = await finished()
  assert.equal(done.verdict, 'better')
  assert.equal(done.trials.length, 12)
  assert.ok(done.heldOut.every((h) => !done.evidence.includes(h.runId)) && done.heldOut.some((h) => h.runId === ids[1]))
  const prompt = calls.find((c) => c.role === 'suggest').prompt
  assert.ok(done.heldOut.every((h) => !prompt.includes(runStore.getRun(h.runId).brief.goal)))
  // Both versions are held to the playbook in use.
  assert.ok(calls.filter((c) => c.role === 'review').every((c) => !c.prompt.includes(`1. Write the post. ${FIX}`)))
  assert.equal(fs.readFileSync(file, 'utf8'), PLAYBOOK)
  assert.match(fs.readFileSync(done.file, 'utf8'), /Clearly better[\s\S]*Open with the problem/)
  assert.equal(runStore.runsOf(writerBot.id).length, runsBefore)
  assert.equal(fs.readdirSync(path.join(tmp, 'data/runs')).length, runsBefore)

  // Once the user edits the playbook, counting starts over for the new version.
  fs.writeFileSync(file, PLAYBOOK.replace('Write the post.', `Write the post. ${FIX}`))
  await doTasks(1)
  const { scores } = improver.improvementsState(writerBot)
  assert.deepEqual(scores.map((s) => [s.passedFirst, s.tasks]), [[1, 1], [0, 4]])
  assert.equal(suggestions().length, 1)
})

test('an edit that does not help is reported as no clear improvement', async () => {
  gapInPlaybook()
  await doTasks(3)
  suggester = () => ({ why: 'Be nicer.', edits: [{ before: '2. Save it.', after: '2. Save it carefully.' }] })
  improver.startSuggestion(suggestions()[0].id)
  assert.equal((await finished()).verdict, 'no_clear_improvement')
})

test('a fix that does not fit the playbook is sent back once, then given up', async () => {
  gapInPlaybook()
  await doTasks(3)
  suggester = () => ({ why: 'x', edits: [{ before: 'not in there', after: 'y' }] })
  improver.startSuggestion(suggestions()[0].id)
  const done = await finished()
  assert.equal(done.status, 'failed')
  assert.match(done.error, /exactly once/)
  assert.match(calls.filter((c) => c.role === 'suggest')[1].prompt, /could not be used/)
})

test('a test cut off by a restart goes on without repeating finished tries', async () => {
  gapInPlaybook()
  await doTasks(3)
  const normal = writer
  let started = 0
  writer = (step) => (++started > 4 ? new Promise(() => {}) : normal(step))
  improver.startSuggestion(suggestions()[0].id)
  await until('four tries', () => suggestions()[0].trials.length === 4)
  globalThis.__willbotImproving.clear()
  writer = normal
  engine.pump()
  const done = await finished()
  assert.equal(done.verdict, 'better')
  assert.equal(done.trials.length, 6)
})

test('stopping a test ends it and leaves no file', async () => {
  gapInPlaybook()
  await doTasks(3)
  writer = () => new Promise(() => {})
  const [{ id }] = suggestions()
  improver.startSuggestion(id)
  await until('a try to start', () => calls.at(-1).role === 'draft')
  improver.dismissSuggestion(id)
  await pause(20)
  assert.equal(runStore.getSuggestion(id).status, 'dismissed')
  assert.equal(fs.existsSync(path.join(writerBot.folder, 'suggestions')), false)
  improver.noticeRepeats(writerBot.id)
  assert.equal(suggestions().length, 1)
})

test("the user's corrections of a tracked task count for the employee who did it", async () => {
  gapInPlaybook()
  reviewer = honest
  const [first, second] = await Promise.all([1, 2].map(async () => settled((await engine.startTask(task({ playbook: 'post.md', requesterId: 'chief' }))).id)))
  const correct = (bot, taskId) => learningTools(bot).find((t) => t[0] === 'log_correction')[3]({ request: 'Post', did: 'No price', wanted: 'Says the price', playbook: null, task: taskId, suggested_fix: null })
  assert.equal((await correct(store.createBot('Other', 'x'), first.id)).isError, true)
  await correct(store.getBot('chief'), first.id)
  assert.deepEqual(suggestions(), [])
  await correct(store.getBot('chief'), second.id)
  const [found] = suggestions()
  assert.deepEqual(found.corrections.map((c) => c.wanted), ['Says the price', 'Says the price'])
  assert.match(fs.readFileSync(path.join(writerBot.folder, 'corrections.md'), 'utf8'), /post\.md/)
  assert.deepEqual(store.readEvals(writerBot.id).tests.map((t) => t.runId), [first.id, second.id])
})

test('a task test does the real work again and grades the draft', async () => {
  gapInPlaybook()
  const [id] = await doTasks(1)
  store.updateEvals(writerBot.id, (f) => ({ ...f, tests: [{ id: 't', input: 'Task 1', expectPlaybook: 'post.md', lookFor: '', createdAt: '', runId: id }] }))
  await runEvals(writerBot.id)
  const normal = writer
  writer = ({ write }) => (write(`A worn part has no number. ${GOOD}`), delivered)
  await runEvals(writerBot.id)
  writer = normal
  const [after, before] = store.readEvals(writerBot.id).runs.map((r) => r.results[0])
  assert.deepEqual([before.kind, before.pass, after.pass], ['task', false, true])
  assert.match(before.grade.reason, /opens with the product/)
  assert.equal(before.reply, GOOD)
})

test('editing the playbook yourself closes the notice about the old version', async () => {
  const file = gapInPlaybook()
  await doTasks(3)
  const [{ id, itemId }] = suggestions()
  fs.writeFileSync(file, `${PLAYBOOK}3. ${FIX}\n`)
  improver.noticeRepeats(writerBot.id)
  assert.equal(runStore.getSuggestion(id).status, 'dismissed')
  assert.equal(store.listItems().find((i) => i.id === itemId).status, 'done')
  assert.equal(suggestions().length, 1)
})

const given = (step, what) => step.context.filter((c) => c.what === what)

test('a step is told only what its task needs, and records the rest as left out', async () => {
  gapInPlaybook()
  fs.writeFileSync(path.join(writerBot.folder, '.claude/skills/playbooks/playbooks/other.md'), '# Tax return\n\nFile the tax return.\n')
  store.writeMemory(writerBot.id, [{ date: '2026-12-01', text: 'Never use emojis.' }, { date: '2026-12-02', text: 'The dentist moved to Friday.' }])
  store.writeMemory(store.listBots().find((b) => b.template === 'reviewer').id, [{ date: '2026-12-03', text: 'Quote exactly.' }])
  store.saveHandbook({ howWeWork: 'Be brief. Use the tone:plain skill.', aboutMe: [{ date: '2026-12-01', text: 'Lives in Oslo.' }] }, 'user')
  sorter = ({ call }) => {
    const lines = call.prompt.split('\n')
    return { unrelated: lines.flatMap((l) => (/dentist|Oslo/.test(l) ? [Number(l.split('.')[0])] : [])) }
  }
  const run = await settled((await engine.startTask(task({ playbook: 'post.md' }))).id)
  assert.equal(calls.filter((c) => c.role === 'sort').length, 1)
  const drafts = calls.filter((c) => c.role === 'draft')
  assert.equal(drafts.length, 2)
  for (const { prompt, options } of drafts) {
    const told = `${options.systemPrompt.append}\n${prompt}`
    assert.match(told, /Never use emojis/)
    assert.doesNotMatch(told, /dentist|Oslo|tax return|Quote exactly|claude plugin install/)
    assert.deepEqual([...options.skills].sort(), ['playbooks', 'pstack:deslop', 'pstack:unslop', 'tone:plain'])
  }
  const review = calls.find((c) => c.role === 'review').options.systemPrompt.append
  assert.match(review, /Quote exactly/)
  assert.doesNotMatch(review, /emojis|dentist/)

  const [first, , , second] = runStore.stepsOf(run.id)
  assert.deepEqual(given(first, 'Memory').map((c) => [c.source, c.leftOut]), [['2026-12-01: Never use emojis.', false], ['2026-12-02: The dentist moved to Friday.', true]])
  assert.deepEqual(given(first, 'About the user').map((c) => c.leftOut), [true])
  assert.deepEqual(given(first, 'Team handbook').map((c) => c.source), ['version 1'])
  assert.deepEqual(given(first, 'Playbook').map((c) => c.source), ['post.md'])
  assert.deepEqual(given(first, 'Instructions file').length, 1)
  assert.deepEqual(given(first, 'Start-up text from a plugin').map((c) => c.source), ['testkit'])
  assert.deepEqual(given(first, 'Skill it could open').map((c) => c.source), ['playbooks'])
  assert.match(given(first, 'Skills')[0].source, /^39 others/)
  assert.ok(first.context.every((c) => c.sha256.length === 64))
  assert.equal(second.node, 'draft')
  assert.equal(given(second, 'Feedback on the last draft').length, 1)
})

test('when sorting the notes fails, every note goes in', async () => {
  store.writeMemory(writerBot.id, [{ date: '2026-12-02', text: 'The dentist moved to Friday.' }])
  sorter = ({ end }) => end({ subtype: 'error_during_execution', is_error: true })
  await settled((await engine.startTask(task())).id)
  const draft = calls.find((c) => c.role === 'draft')
  assert.match(draft.options.systemPrompt.append, /dentist/)
  // Without a playbook nothing says which skills it needs, so none are hidden.
  assert.equal(draft.options.skills, undefined)
})

test('a memory saved half way does not change a task under way', async () => {
  gapInPlaybook()
  const normal = writer
  writer = (step) => {
    store.writeMemory(writerBot.id, [{ date: '2026-12-02', text: 'New rule.' }])
    return normal(step)
  }
  await doTasks(1)
  assert.ok(calls.filter((c) => c.role === 'draft').every((c) => !c.options.systemPrompt.append.includes('New rule')))
})
