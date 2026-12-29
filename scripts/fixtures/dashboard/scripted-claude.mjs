// A stand-in for Claude for a whole will-bot server on made-up data:
//   WILLBOT_DATA=<scene folder> NODE_OPTIONS=--import=<url of this file> next start
// run.mjs does that. It never calls Claude, and it also shuts off the network and
// other programs. It starts only on a folder that seed.mjs made.
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { TASKS } from './tasks.mjs'

const SCENE_FILE = 'scene.json'

export function refuseRealData(data) {
  if (!data || !path.isAbsolute(data)) throw new Error('The stand-in for Claude needs WILLBOT_DATA, the full path of a test scene.')
  // userInfo, because HOME is the scene's own folder here.
  const { homedir } = os.userInfo()
  const real = [path.join(process.cwd(), 'data'), path.join(homedir, '.will-bot'), path.join(homedir, 'will-bot-data')]
  const folder = fs.existsSync(data) ? fs.realpathSync(data) : path.resolve(data)
  if (real.some((r) => folder === r || folder.startsWith(r + path.sep))) throw new Error(`${data} can hold real will-bot data. Use a test scene.`)
}

refuseRealData(process.env.WILLBOT_DATA)
if (!fs.existsSync(path.join(process.env.WILLBOT_DATA, SCENE_FILE))) throw new Error(`${process.env.WILLBOT_DATA} is not a test scene. Make one with seed.mjs.`)

// Next names the package with a hash at its end when it loads it at run time.
registerHooks({
  resolve: (specifier, context, next) =>
    (/^@anthropic-ai\/claude-agent-sdk(-[0-9a-f]+)?$/.test(specifier) ? { url: import.meta.url, shortCircuit: true } : next(specifier, context)),
})

// No notification banners, folder pickers or anything else on this computer.
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) {
  childProcess[name] = (command) => {
    // will-bot keeps the computer awake while routines are on. This one does nothing.
    if (command === '/usr/bin/caffeinate') return Object.assign(new EventEmitter(), { pid: process.pid, exitCode: null, signalCode: null, kill: () => true })
    throw new Error(`A test scene starts no other programs (${command}).`)
  }
}
syncBuiltinESMExports()

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1'])
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  // Node passes its own calls on as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  const host = typeof first === 'object' ? first.host : typeof second === 'string' ? second : undefined
  const isLocal = (typeof first === 'object' && first.path) || host === undefined || LOCAL.has(host)
  if (!isLocal) {
    process.nextTick(() => this.destroy(new Error(`A test scene has no network (${host}).`)))
    return this
  }
  return connect.apply(this, args)
}

function queue() {
  const items = []
  let wake = () => {}
  let isClosed = false
  return {
    push: (item) => {
      if (!isClosed) items.push(item)
      wake()
    },
    close: () => {
      isClosed = true
      wake()
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length) yield items.shift()
        else if (isClosed) return
        else await new Promise((resolve) => (wake = resolve))
      }
    },
  }
}

const usage = () => ({ scripted: { inputTokens: 1200, outputTokens: 300, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } })
const success = (more) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '', total_cost_usd: 0.01, modelUsage: usage(), ...more })
const inHours = (n) => Math.floor(Date.now() / 1000) + n * 3600
const planUse = () => ({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.22, resetsAt: inHours(3) }, seven_day: { utilization: 0.35, resetsAt: inHours(80) } } },
})

// ---- Calls with one prompt and one answer: tracked tasks, routing and sorting ----

const REVISED = /^_Revision \d+ of the test scene, made after your note\._$/gm

function nextDraft({ drafts = [] }, file) {
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  const next = drafts[drafts.indexOf(before) + 1]
  if (before === null || (next && drafts.includes(before))) return next ?? '# Test draft\n\nWritten by the stand-in for Claude.\n'
  const count = drafts.length + (before.match(REVISED)?.length ?? 0) + 1
  return `${before.trimEnd()}\n\n_Revision ${count} of the test scene, made after your note._\n`
}

function draft(prompt, schema, use) {
  const file = /^Write the finished work to (.+)\. That file is the deliverable/m.exec(prompt)[1]
  const task = TASKS[path.basename(file)] ?? {}
  if (task.hold) return null
  const wasAnswered = prompt.includes('# Revise your last draft')
  if (task.questions && !wasAnswered) return { status: 'missing_information', summary: 'Something is missing.', questions: task.questions }
  if (task.help && !prompt.includes('# Help you asked for')) {
    const { to, ...request } = task.help
    const id = schema.properties.help?.properties.to.enum.find((e) => e.startsWith(to))
    if (id) return { status: 'needs_help', summary: 'Another employee should write a part first.', questions: [], help: { to: id, ...request } }
  }
  // will-bot wrote a calculated report already, and it is right as it is.
  if (!prompt.includes('The file is already there, finished by will-bot')) {
    const text = nextDraft(task, file)
    fs.writeFileSync(file, text)
    use('Write', { file_path: file, content: text }, 'File written.')
  }
  return { status: 'delivered', summary: task.summary ?? 'The file is ready.', questions: [] }
}

function review(prompt, schema) {
  const [, name, text] = /<draft-\w+ name="([^"]+)">\n([\s\S]*?)\n<\/draft-/.exec(prompt)
  const claims = (TASKS[name]?.claims ?? []).filter(([quote]) => text.includes(quote))
  return {
    claims: claims.map(([quote, source, source_quote]) => ({ quote, source, source_quote, supported: true })),
    criteria: schema.properties.criteria.items.properties.id.enum.map((id) => ({ id, evidence: 'Nothing in the draft breaks this.', findings: [], score: 3 })),
  }
}

// Null keeps the call running until it is stopped.
function answer(prompt, schema, use) {
  const props = schema?.properties ?? {}
  if (props.kind) return { ...(props.playbook ? { playbook: 'none' } : {}), newTask: false, kind: 'everyday', reason: 'test scene' }
  if (props.fits) return { reason: 'The test scene leaves this to you.', fits: [] }
  if (props.unrelated) return { unrelated: [] }
  if (props.criteria) return review(prompt, schema)
  if (props.status) return draft(prompt, schema, use)
  throw new Error('The stand-in for Claude does not know this call.')
}

function once(prompt, options) {
  const out = queue()
  options.abortController?.signal.addEventListener('abort', out.close, { once: true })
  const session_id = randomUUID()
  const use = (name, input, output) => {
    const id = randomUUID()
    out.push({ type: 'assistant', parent_tool_use_id: null, message: { model: 'scripted', content: [{ type: 'tool_use', id, name, input }] } })
    out.push({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: output }] } })
  }
  out.push({ type: 'system', subtype: 'init' })
  out.push(planUse())
  try {
    const structured_output = answer(prompt, options.outputFormat?.schema, use)
    if (structured_output) {
      out.push(success({ session_id, structured_output }))
      out.close()
    }
  } catch (e) {
    out.push(success({ session_id, subtype: 'error_during_execution', is_error: true, errors: [e.message] }))
    out.close()
  }
  return { close: out.close, getContextUsage: async () => ({ memoryFiles: [] }), [Symbol.asyncIterator]: () => out[Symbol.asyncIterator]() }
}

// ---- Chats ----

const EMAIL = {
  to: 'dana.whitfield@larkspur-paper.example',
  subject: 'Your place at the customer day',
  body: 'Hello Dana,\n\nYour six places at the customer day are held. Please send me the names by Friday.\n\nThank you',
}
const PLAN = [
  '# Get the customer day ready', '',
  '1. Confirm the training room and the start time with North Mill.',
  '2. Draft one invitation for each customer, for you to approve.',
  '3. Collect the names, and list who has not answered.', '',
  'Nothing is sent without asking you first.',
].join('\n')
const QUESTIONS = [
  {
    question: 'Which session should open the customer day?', header: 'First session', multiSelect: false,
    options: [
      { label: 'Planning weekly work', description: 'The topic most customers asked for.' },
      { label: 'Clearing parts holds', description: 'Shorter, and leaves more time for questions.' },
    ],
  },
  {
    question: 'Who should get the invitation first?', header: 'Invite first', multiSelect: true,
    options: [
      { label: 'Larkspur Paper', description: 'Already asked for six places.' },
      { label: 'Bramble Hill Foods', description: 'Has not visited before.' },
      { label: 'Tidewater Cement', description: 'Came last year.' },
    ],
  },
]
const STREAM_MS = 60_000
const STREAM_STEP_MS = 2_000

const textOf = (content) => (typeof content === 'string' ? content : content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'))

function chat(prompt, options) {
  const out = queue()
  const session_id = options.resume ?? randomUUID()
  let turn = new AbortController()
  const emit = (message) => out.push({ parent_tool_use_id: null, session_id, ...message })
  const say = (text) => emit({ type: 'assistant', message: { model: 'scripted', content: [{ type: 'text', text }] } })
  const close = () => {
    turn.abort()
    out.close()
  }
  options.abortController?.signal.addEventListener('abort', close, { once: true })

  // One tool call as Claude Code makes it: will-bot's hooks, then its permission card, then the result.
  // agent: the subagent that makes it. work: what it does meanwhile.
  async function use(name, input, { ask, agent, work, output = 'Done.' } = {}) {
    const id = randomUUID()
    const parent_tool_use_id = agent?.toolUseId ?? null
    const hook = async (hook_event_name, more = {}) => {
      const event = { hook_event_name, tool_name: name, tool_input: input, tool_use_id: id, ...(agent && { agent_id: agent.id, agent_type: agent.type }), ...more }
      const groups = (options.hooks?.[hook_event_name] ?? []).filter((g) => !g.matcher || new RegExp(g.matcher).test(name))
      return Promise.all(groups.flatMap((g) => g.hooks).map((h) => h(event, id, { signal: turn.signal })))
    }
    emit({ type: 'assistant', parent_tool_use_id, message: { model: 'scripted', content: [{ type: 'tool_use', id, name, input }] } })
    // Lets will-bot save what was said so far, so the card comes after it.
    await pause(100)
    const refused = (await hook('PreToolUse')).find((r) => r?.hookSpecificOutput?.permissionDecision === 'deny')
    const permission = refused ? { behavior: 'deny', message: refused.hookSpecificOutput.permissionDecisionReason }
      : ask ? await options.canUseTool(name, input, { signal: turn.signal, toolUseID: id, ...ask })
      : { behavior: 'allow' }
    const isAllowed = permission.behavior === 'allow'
    if (isAllowed) await work?.(id)
    emit({ type: 'user', parent_tool_use_id, message: { content: [{ type: 'tool_result', tool_use_id: id, content: isAllowed ? output : permission.message, is_error: !isAllowed }] } })
    if (isAllowed) await hook('PostToolUse')
    return permission
  }

  const askQuestions = (agent) => use('AskUserQuestion', { questions: QUESTIONS }, { ask: {}, agent })
  const answered = ({ behavior, message, updatedInput }) => (behavior === 'allow'
    ? `Thank you. You chose:\n\n${Object.entries(updatedInput.answers).map(([q, a]) => `- ${q} **${a}**`).join('\n')}`
    : `I have no answer: ${message}`)

  const SCENES = {
    async approval() {
      say('The names are still missing, so I would like to email Dana at Larkspur Paper.')
      const { behavior, message } = await use('mcp__claude_ai_Gmail__send_message', EMAIL, {
        ask: { title: 'Claude wants to send an email with Gmail', displayName: 'Gmail: send_message', description: `Sends an email to ${EMAIL.to} from your account.` },
        output: 'Test scene: nothing was sent.',
      })
      say(behavior === 'allow' ? 'You approved the email, so I went on. This is a test scene, so no email was sent.' : `I did not send the email. ${message}`)
    },
    async plan() {
      say('Here is how I would do it.')
      const { behavior, message } = await use('ExitPlanMode', { plan: PLAN }, { ask: {} })
      say(behavior === 'allow' ? 'You approved the plan, so I am starting with step 1.' : `I have not started. ${message}`)
    },
    async question() {
      say('Two things only you can decide.')
      say(answered(await askQuestions()))
    },
    // A teammate that works inside this chat asks, so the card is here and the asker is someone else.
    async teammate() {
      const [type] = Object.keys(options.agents ?? {})
      if (!type) return say('Nobody on the team works inside this chat. Try it with the Chief of Staff in the busy scene with --extra.')
      let result
      await use('Agent', { subagent_type: type, description: 'Prepare the sign-up page', prompt: 'Prepare the sign-up page for the customer day.' }, {
        work: async (toolUseId) => (result = await askQuestions({ id: 'scene-agent', type, toolUseId })),
        output: 'The sign-up page is prepared.',
      })
      say(answered(result))
    },
    async stream() {
      const until = Date.now() + STREAM_MS
      for (let n = 1; Date.now() < until && !turn.signal.aborted; n++) {
        if (n % 3 === 0) await use('Read', { file_path: path.join(options.cwd, `customer-notes-${n / 3}.md`) }, { output: 'Test scene: made-up notes.' })
        else say(`Part ${n}: still going through the customer notes.`)
        await pause(STREAM_STEP_MS, null, { signal: turn.signal }).catch(() => {})
      }
      if (!turn.signal.aborted) say('That was the last of the customer notes.')
    },
  }

  async function reply(text) {
    const scene = /\bscene (approval|plan|question|teammate|stream)\b/i.exec(text)?.[1]?.toLowerCase()
    if (scene) return SCENES[scene]()
    const news = /^\[will-bot: a tracked task [\s\S]*?\]\n\n.*?'s task: (.+)\n\n(Done|Failed|Needs you)/.exec(text)
    if (!news) return say('Understood. This is a test scene, so I only give short replies.')
    say({ Done: `Finished: ${news[1]}`, Failed: `This did not work out: ${news[1]}`, 'Needs you': `This needs you before it can go on: ${news[1]}` }[news[2]])
  }

  void (async () => {
    for await (const { message } of prompt) {
      turn = new AbortController()
      emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
      emit(planUse())
      try {
        await reply(textOf(message.content))
        emit(success())
      } catch (e) {
        emit(success({ subtype: 'error_during_execution', is_error: true, errors: [e.message] }))
      }
      emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    }
  })()

  const model = (value, displayName) => ({ value, displayName, resolvedModel: value, supportedEffortLevels: ['low', 'medium', 'high'] })
  return {
    close,
    initializationResult: async () => ({
      account: { email: 'planner@example.invalid', organization: 'Test scene', subscriptionType: 'max' }, commands: [],
      models: [{ ...model('default', 'Default'), resolvedModel: 'sonnet' }, model('opus', 'Opus (test)'), model('sonnet', 'Sonnet (test)'), model('haiku', 'Haiku (test)')],
    }),
    mcpServerStatus: async () => [{ name: 'claude.ai Gmail', scope: 'claudeai', status: 'connected', tools: [{ name: 'send_message' }] }],
    reloadPlugins: async () => ({ plugins: [] }),
    setPermissionMode: async () => {},
    setModel: async () => {},
    applyFlagSettings: async () => {},
    interrupt: async () => {
      turn.abort()
      return { still_queued: [] }
    },
    [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
  }
}

export const query = ({ prompt, options = {} }) => (typeof prompt === 'string' ? once(prompt, options) : chat(prompt, options))
export const resolveSettings = async () => ({ effective: {}, sources: [] })
export const filterEscalatingDefaultMode = () => ({})
export const createSdkMcpServer = (server) => server
export const tool = (...args) => args
