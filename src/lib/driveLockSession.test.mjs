import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, test } from 'node:test'

// A locked employee from hire to answer, through the real store, routes and
// session code. Only Claude is a stand-in, which shows the options it was given.

const repo = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-drive-lock-'))
const lib = new URL('.', import.meta.url).href
const app = new URL('../app/', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__driveLockSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (name) => ({ name })
  `,
  './env': 'export const billingOverride = async () => null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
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
const { hireFromCatalog } = await import('./hire.ts')
const { employeeOptions } = await import('./headless.ts')
const { takesTasks } = await import('./routing.ts')
const { PATCH } = await import(`${app}api/bots/[id]/route.ts`)
process.chdir(repo)
after(async () => {
  for (const id of [...rt.sessions.keys()]) await agent.closeSession(id)
  hooks.deregister()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const sessions = []
globalThis.__driveLockSdk = ({ prompt, options }) => {
  const events = new AsyncQueue()
  const session = { options, prompts: [], id: options.resume ?? `s${sessions.length + 1}` }
  sessions.push(session)
  void (async () => {
    for await (const { message } of prompt) {
      session.prompts.push(message.content)
      const base = { session_id: session.id, parent_tool_use_id: null }
      events.push({ ...base, type: 'assistant', message: { model: 'm', usage: {}, content: [{ type: 'text', text: 'Done.' }] } })
      events.push({ ...base, type: 'result', subtype: 'success', is_error: false, num_turns: 1, modelUsage: {} })
      events.push({ ...base, type: 'system', subtype: 'session_state_changed', state: 'idle' })
    }
  })()
  return {
    initializationResult: async () => ({}), mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
    setPermissionMode: async () => assert.fail('a locked employee keeps the strictest mode'), setModel: async () => {}, applyFlagSettings: async () => {},
    interrupt: async () => ({ still_queued: [] }), close: () => events.close(), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
  }
}

const A = '1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const B = '1BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
const link = (id) => `https://drive.google.com/drive/folders/${id}`
const patch = (id, body) => PATCH(new Request('http://localhost/', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })

store.listBots()
const { id } = hireFromCatalog('ask-ams').bot
store.updateBot(id, { router: false })
async function say(text, opts) {
  agent.sendMessage(store.getBot(id), text, [], null, opts)
  for (let i = 0; i < 400; i++) {
    await pause(5)
    if (!rt.sending.has(id) && rt.sessions.get(id)?.state.phase === 'idle') return sessions.at(-1)
  }
  assert.fail('no answer')
}
const pre = async (session, tool_name, tool_input = {}) => {
  const out = await session.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 't', session_id: 's', transcript_path: '/p/s.jsonl' })
  return out.hookSpecificOutput
}
const search = (s, query) => pre(s, 'mcp__claude_ai_Google_Drive__search_files', { query })

test('it is hired without a folder, and only a folder link sets one', async () => {
  assert.deepEqual(store.getBot(id).drive, { folder: null })
  assert.equal((await search(await say('hi'))).permissionDecision, 'deny')
  assert.equal((await patch(id, { driveLink: 'https://example.com' })).status, 400)
  assert.equal((await patch('research', { driveLink: link(A) })).status, 400)
  assert.equal((await patch(id, { browser: true })).status, 400)
  assert.equal((await patch(id, { extraFolders: [os.tmpdir()] })).status, 400)
  assert.equal((await patch(id, { driveLink: link(A) })).status, 200)
  assert.deepEqual(store.getBot(id).drive, { folder: A })
})

test('its session has none of the usual reach', async () => {
  store.appendMemory(id, 'MEMORY-NOTE')
  const { options, prompts } = await say('@/etc/hosts what is this?')
  assert.deepEqual(options.settingSources, [])
  assert.deepEqual(options.additionalDirectories, [])
  assert.deepEqual(Object.keys(options.mcpServers), ['willbot'])
  assert.deepEqual(options.mcpServers.willbot.tools.map((t) => t.name), ['message_teammate', 'message_phone'])
  assert.equal(options.agents, undefined)
  assert.ok(!options.tools.includes('Bash'))
  assert.equal(options.plugins.length, 1)
  assert.doesNotMatch(options.systemPrompt.append, /MEMORY-NOTE|handbook/i)
  // Claude Code reads an @path only in the last block.
  assert.doesNotMatch(prompts.at(-1).at(-1).text, /@/)
  assert.equal((await options.canUseTool('Bash', {}, { toolUseID: 'x' })).behavior, 'deny')
})

test('the running session limits searches and remembers what they found', async () => {
  const s = await say('find it')
  const read = () => pre(s, 'mcp__claude_ai_Google_Drive__read_file_content', { fileId: 'f1' })
  assert.equal((await read()).permissionDecision, 'deny')
  assert.equal((await search(s, "title contains 'x'")).updatedInput.query, `'${A}' in ancestors and (title contains 'x')`)
  const tool_response = JSON.stringify({ files: [{ id: 'f1', mimeType: 'text/plain' }] })
  await s.options.hooks.PostToolUse[0].hooks[0]({ hook_event_name: 'PostToolUse', tool_name: 'mcp__claude_ai_Google_Drive__search_files', tool_response, tool_use_id: 't' })
  assert.equal((await read()).permissionDecision, 'allow')
  assert.equal((await pre(s, 'Bash', { command: 'ls' })).permissionDecision, 'deny')
})

test('it can answer the teammate who asked, and nobody else', async () => {
  const s = await say('what is x?', { from: 'chief' })
  const to = async (who) => (await pre(s, 'mcp__willbot__message_teammate', { to: who, text: 'x' })).permissionDecision
  assert.deepEqual([await to('chief'), await to('research')], ['allow', 'deny'])
})

test('another folder forgets every conversation, past chats too', async () => {
  await say('remember this')
  assert.ok(agent.switchChat(id, null).ok)
  const [past] = store.pastChats(id)
  await say('and this')
  assert.equal((await patch(id, { driveLink: link(B) })).status, 200)
  assert.equal(store.readChat(id).sessionId, null)
  assert.ok(agent.switchChat(id, past.id).ok)
  assert.equal(store.readChat(id).sessionId, null)
  const s = await say('again')
  assert.equal(s.options.resume, undefined)
  assert.match((await search(s)).updatedInput.query, new RegExp(B))
})

test('saving the same folder again keeps the conversation', async () => {
  const before = store.readChat(id).sessionId
  await patch(id, { driveLink: link(B) })
  assert.ok(before)
  assert.equal(store.readChat(id).sessionId, before)
})

test('files, tracked tasks and test runs are refused', async () => {
  const bot = store.getBot(id)
  assert.equal((await agent.sendUserMessage(bot, 'read', ['20260101-000000-a.txt'], null, null)).ok, false)
  assert.equal(takesTasks(bot), false)
  assert.throws(() => employeeOptions(bot, tmp), /only in its own chat/)
})

test('the lock holds when its marketplace entry is gone, and the Chief cannot run it', async () => {
  const gone = store.createBot('Old Ask', 'Answers.', { template: 'gone', drive: { folder: A }, router: false })
  agent.sendMessage(store.getBot('chief'), 'hello', [], 'haiku')
  for (let i = 0; i < 400 && !sessions.at(-1).options.agents; i++) await pause(5)
  const ids = Object.keys(sessions.at(-1).options.agents)
  assert.ok(ids.includes('research'))
  assert.ok(!ids.includes(gone.id) && !ids.includes(id))
  agent.sendMessage(gone, 'hi', [], null)
  for (let i = 0; i < 400 && rt.sessions.get(gone.id)?.state.phase !== 'idle'; i++) await pause(5)
  const s = sessions.at(-1)
  assert.equal((await pre(s, 'Bash')).permissionDecision, 'deny')
  assert.equal((await pre(s, 'Read', { file_path: '/etc/hosts' })).permissionDecision, 'deny')
})
