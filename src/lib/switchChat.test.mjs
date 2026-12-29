import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-switch-'))
const sourceDir = new URL('.', import.meta.url).href
const sdk = `
  export const query = (args) => globalThis.__switchSdk(args)
  export const resolveSettings = async () => ({ effective: {}, sources: [] })
  export const filterEscalatingDefaultMode = () => ({})
  export const createSdkMcpServer = (server) => server
  export const tool = (...args) => args
`
const stubs = {
  '@anthropic-ai/claude-agent-sdk': sdk,
  './env': 'export const billingOverride = async () => null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, decideApproval, pendingDecisions, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const { botViews } = await import('./views.ts')
const { closeRunStore } = await import('./runStore.ts')
process.chdir(originalCwd)
hooks.deregister()
// An idle session keeps a timer that would hold the process open.
after(async () => {
  await agent.closeSession(BOT)
  // Windows can't delete a database that is still open.
  closeRunStore()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const BOT = 'research'
const project = path.join(tmp, 'claude', 'projects', '-research')
let sessions = []
// Stands in for Claude Code: writes a conversation file, and answers each message.
globalThis.__switchSdk = ({ prompt, options }) => {
  const events = new AsyncQueue()
  const id = options.resume ?? `session-${sessions.length + 1}`
  const session = { options, id, prompts: [], hold: false }
  sessions.push(session)
  session.finish = () => {
    const base = { session_id: id, parent_tool_use_id: null }
    events.push({ ...base, type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
    events.push({ ...base, type: 'system', subtype: 'session_state_changed', state: 'idle' })
  }
  void (async () => {
    for await (const { message } of prompt) {
      session.prompts.push(message.content)
      fs.mkdirSync(project, { recursive: true })
      fs.appendFileSync(path.join(project, `${id}.jsonl`), `${message.content}\n`)
      events.push({ type: 'assistant', session_id: id, parent_tool_use_id: null, message: { content: [{ type: 'text', text: `Re: ${message.content}` }] } })
      if (!holdNext) session.finish()
    }
  })()
  return {
    initializationResult: async () => ({}),
    mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
    setPermissionMode: async () => {},
    setModel: async () => {},
    applyFlagSettings: async () => {},
    interrupt: async () => ({ still_queued: [] }),
    close: () => events.close(),
    [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
  }
}
let holdNext = false

async function until(what, ready) {
  for (let i = 0; i < 3000; i++) {
    if (ready()) return
    await pause(1)
  }
  assert.fail(`Timed out waiting: ${what}`)
}
const replied = (text) => store.readChat(BOT).items.some((i) => i.kind === 'assistant' && i.text.endsWith(text))
const idle = () => !rt.sending.has(BOT) && rt.sessions.get(BOT)?.state.phase !== 'running' && rt.sessions.get(BOT)?.state.phase !== 'starting'
async function say(text) {
  await agent.sendUserMessage(store.getBot(BOT), text, [], null)
  await until(`a reply to ${text}`, () => replied(text))
}

beforeEach(async () => {
  holdNext = false
  await agent.closeSession(BOT)
  await pause(5)
  closeRunStore()
  sessions = []
  fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true })
  fs.rmSync(path.join(tmp, 'claude'), { recursive: true, force: true })
  store.listBots()
  store.updateBot(BOT, { router: false })
})

test('a new chat gets its own conversation, and a reopened one resumes its old one after Claude Code deleted it', async () => {
  await say('about taxes')
  await until('idle', idle)
  assert.deepEqual(agent.switchChat(BOT, null), { ok: true })
  await say('about gardens')
  await until('idle', idle)
  assert.equal(sessions[1].options.resume, undefined)
  assert.equal(replied('about taxes'), false)

  fs.rmSync(project, { recursive: true })
  const [taxes] = store.pastChats(BOT)
  assert.deepEqual(agent.switchChat(BOT, taxes.id), { ok: true })
  await say('more on taxes')
  assert.equal(sessions[2].options.resume, sessions[0].id)
  assert.match(fs.readFileSync(path.join(project, `${sessions[0].id}.jsonl`), 'utf8'), /^about taxes\n/)
  assert.equal(replied('about taxes'), true)
})

test('an employee at work cannot change chats, and nothing moves', async () => {
  holdNext = true
  await say('long job')
  const before = store.readChat(BOT)
  const refused = agent.switchChat(BOT, null)
  assert.equal(refused.status, 409)
  assert.match(refused.error, /still working/)
  assert.deepEqual(store.readChat(BOT), before)
  sessions[0].finish()
  await until('idle', idle)
  assert.deepEqual(agent.switchChat(BOT, null), { ok: true })
})

test('search_history finds words from a past chat', async () => {
  await say('the gate code is 4417')
  await until('idle', idle)
  agent.switchChat(BOT, null)
  await say('hello')
  const search = sessions[1].options.mcpServers.willbot.tools.find(([name]) => name === 'search_history')
  const { content } = await search[3]({ query: 'gate code', limit: 10 })
  assert.match(content[0].text, /4417/)
})

test('a chat that is gone gives an error and leaves the current one', async () => {
  await say('hi')
  await until('idle', idle)
  const result = agent.switchChat(BOT, '00000000-0000-4000-8000-000000000001')
  assert.equal(result.status, 404)
  assert.equal(replied('hi'), true)
})

const needs = () => botViews().find((b) => b.id === BOT).needs
const signal = new AbortController().signal

test('the badge counts cards and tracked items, and goes when they are settled', async () => {
  await say('hi')
  const { canUseTool } = sessions[0].options
  const item = store.createItem(BOT, { title: 'Pick a date', status: 'needs_you' })
  store.createItem(BOT, { title: 'Reply from Sam', status: 'waiting' })
  assert.equal(needs(), 1)
  const call = canUseTool('Bash', { command: 'ls' }, { signal, toolUseID: 't1' })
  assert.equal(needs(), 2)
  decideApproval(pendingDecisions()[0].id, true)
  assert.equal((await call).behavior, 'allow')
  assert.equal(needs(), 1)
  store.updateItem(item.id, { status: 'done' }, 'user')
  assert.equal(needs(), 0)
})

test("the user's reply or approval reminds the employee to close what it settles", async () => {
  const item = store.createItem(BOT, { title: 'Pick a date', status: 'needs_you' })
  await agent.sendUserMessage(store.getBot(BOT), 'Friday', [], null)
  await until('the message', () => sessions[0]?.prompts.length === 1)
  assert.match(sessions[0].prompts[0], new RegExp(`^Friday\n\n.*Pick a date.*${item.id}`))
  assert.equal(store.readChat(BOT).items.find((i) => i.kind === 'user').text, 'Friday')

  const { canUseTool, hooks: sdkHooks } = sessions[0].options
  const after = (id) => sdkHooks.PostToolUse[0].hooks[0]({ hook_event_name: 'PostToolUse', tool_use_id: id }, id, { signal })
  const call = canUseTool('Bash', { command: 'ls' }, { signal, toolUseID: 't1' })
  decideApproval(pendingDecisions()[0].id, true)
  await call
  assert.match((await after('t1')).hookSpecificOutput.additionalContext, /Pick a date/)
  assert.deepEqual(await after('t2'), {})
  await until('idle', idle)

  store.updateItem(item.id, { status: 'done' }, BOT)
  await say('thanks')
  assert.equal(sessions[0].prompts[1], 'thanks')
})
