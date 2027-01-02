import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  createSdkMcpServer,
  filterEscalatingDefaultMode,
  query,
  resolveSettings,
  tool,
  type AgentDefinition,
  type CanUseTool,
  type HookCallback,
  type McpStdioServerConfig,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { lastLine, searchChat } from './chatlog'
import { classify } from './classify'
import { learningTools } from './learning'
import { isImageMime, promptText, type Attachment } from './context'
import { contextTokens, outgrown, windowOf } from './contextSize'
import { handoffNote, requestHandoff, saveHandoff } from './handoff'
import { keepSession, restoreSession } from './sessionFiles'
import { CARD_MAX, detailInput, detailOutput, truncate } from './detail'
import { billingOverride, sdkEnv } from './env'
import { taskTools } from './assignTask'
import { BACKLOG_ACTIVITY, backlogTools } from './backlogTools'
import { decide, DRIVE_SEARCH, LOCKED_TOOLS, newLock, noteSearch } from './driveLock'
import { isRetired } from './employee'
import { actorOf, ANSWER_TASK, ASSIGN_TASK, guardToolCall, isDelegation, ITEM_TOOLS, UPDATE_ITEM, LIST_TEAMMATES, MESSAGE_PHONE, MESSAGE_TEAMMATE, REMEMBER, ROUTINE_TOOLS, SEARCH_HISTORY } from './guard'
import { employeeBlock } from './employeeBlock'
import { reportText } from './health'
import { teamHealth } from './healthData'
import { HR_TOOLS, isHr, TEAM_HEALTH } from './hr'
import { settleNote } from './items'
import { itemTools, ITEM_ACTIVITY } from './itemTools'
import { plansDir, readFileInside } from './folders'
import { notify } from './notify'
import { closeCard, sendApprovalCard, sendPhoneMessage, sendQuestionCard } from './telegram'
import { parseQuestions } from './questions'
import { ROUTINE_ACTIVITY, routineTools, type CardConfirm } from './routineTools'
import { aliasOf, decideRoute, isNewTask, loadRoleTables, MODEL_LABELS, resolveModel, resolvePlaybook, type Alias, type Route } from './router'
import {
  hopsOf,
  originOf,
  AsyncQueue,
  awaitDecision,
  busyInOwnChat,
  delegatedBy,
  expireDecisions,
  noteLimitError,
  noteRateLimit,
  pendingDecisions,
  publish,
  rt,
  type LiveSession,
} from './runtime'
import { ownItems } from './asks'
import { HOP_LIMIT_REASON, nextHops, splitTeam, taskPrompt, teammatePrompt } from './teammates'
import { applyTaskCall, parseTaskCall, TASK_TOOLS, type TaskCall, type TaskEntry } from './tasks'
import { playbooksForRouter } from './skill'
import { initialSession, isQuiet, isWorking, reduce, shouldRecycle, type SessionEvent } from './session'
import { signInHelp } from './signIn'
import {
  appendAboutMe, appendMemory, forgetConversations, getBot, listBots,
  newChat, openChat, resetWatchFires, readChat, readTimeline, setHandoff, setSessionId, upsertChatItem,
} from './store'
import { entryOf } from './marketplace'
import { playbookReminder, sessionPlugins } from './pluginOptions'
import { botFolders, findAttachments } from './workspace'
import { type ActivityItem, type ApprovalItem, type Bot, type BotId, type ChatItem, type Effort, type Model, type Question, type QuestionItem, type RouteItem, type TasksItem } from './types'

const CONNECT_WAIT_MS = 12_000
// How long a delegation waits for a teammate busy in its own chat. The hook's
// timeout is longer, because a timed-out hook lets the call go ahead.
const TEAMMATE_WAIT_MS = 25 * 60 * 1000
const TEAMMATE_HOOK_TIMEOUT_S = 30 * 60
const TEAMMATE_POLL_MS = 1000
const IDLE_CLOSE_MS = 15 * 60 * 1000

function playwright(folder: string): McpStdioServerConfig {
  return {
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.84', '--headless', '--isolated', '--output-dir', path.join(folder, '.playwright')],
  }
}

function text(t: string) {
  return { content: [{ type: 'text' as const, text: t }] }
}

// Handlers ask directly because auto mode's classifier may answer a permission-layer 'ask' itself.
function willbotServer(bot: Bot, managed: ReadonlySet<BotId>, confirm: CardConfirm) {
  return createSdkMcpServer({
    name: 'willbot',
    version: '0.1.0',
    // A locked employee only answers: a teammate who asked, or the user's phone.
    tools: bot.drive ? teammateTools(bot).filter((t) => t.name !== 'list_teammates') : [
      tool(
        'remember',
        'Save one durable fact or preference to your memory. It is loaded into every future conversation.',
        {
          note: z.string().min(1).max(500).describe('One short sentence to remember.'),
          about_user: z.boolean().default(false).describe('True for a fact about the user themself (background, goals, a rule for all their work). It goes into the team handbook every employee reads. False for facts about your own job.'),
        },
        async ({ note, about_user }) => {
          if (about_user) appendAboutMe(note, bot.id)
          else appendMemory(bot.id, note)
          return text(about_user ? 'Saved to the team handbook.' : 'Saved to memory.')
        },
      ),
      tool(
        'search_history',
        'Search every chat you have had with the user, including past chats and parts Claude Code compacted away. Every word must appear (case ignored). Returns matching messages, newest first.',
        {
          query: z.string().trim().min(1).max(200).describe('Words to find, for example "api key staging".'),
          limit: z.number().int().min(1).max(30).default(10),
        },
        async ({ query, limit }) => {
          const nameOf = (id: string) => getBot(id)?.name ?? id
          const hits = searchChat(readTimeline(bot.id), query, nameOf, limit)
          const local = hits.map((h) => ({ ...h, at: new Date(h.at).toLocaleString('en-US') }))
          return text(local.length ? JSON.stringify(local, null, 2) : `No messages contain all of: ${query}`)
        },
      ),
      ...(isHr(bot) ? [teamHealthTool] : taskTools(bot)),
      ...teammateTools(bot),
      ...routineTools(bot, managed, confirm),
      ...itemTools(bot),
      ...backlogTools(bot, confirm),
      ...learningTools(bot),
    ],
  })
}

const teamHealthTool = tool(
  'team_health',
  "Check every other employee now: failing or skipped routines, errors, unanswered cards, test scores, corrections, accounts, missing plugins and folders, and who hasn't been used. Read-only. Returns each problem with a suggested fix, and what couldn't be checked. No findings means everyone is fine.",
  {},
  async () => text(reportText(await teamHealth())),
  { annotations: { readOnlyHint: true } },
)

function teammateTools(bot: Bot) {
  const fail = (t: string) => ({ ...text(t), isError: true })
  return [
    tool('list_teammates', 'List the other will-bot employees you can message.', {}, async () => {
      const others = listBots().filter((b) => b.id !== bot.id)
      return text(JSON.stringify(others.map((b) => ({ id: b.id, name: b.name, job: b.job, responsibilities: entryOf(b)?.responsibilities, paused: b.paused })), null, 2))
    }),
    ...(isHr(bot) ? [] : [tool(
      'message_teammate',
      "Send a message to another will-bot employee. It lands in their own chat and they work on it in their own session. Their reply arrives later as a new message to you; don't wait for it.",
      {
        to: z.string().describe('The employee id, from list_teammates.'),
        text: z.string().trim().min(1).max(100_000).describe('The message. Say what you need and why; they do not see your chat.'),
      },
      async ({ to, text: message }) => {
        if (to === bot.id) return fail('That is your own id. Message another employee.')
        const mate = getBot(to)
        if (!mate) {
          const ids = listBots().flatMap((b) => (b.id === bot.id ? [] : [b.id]))
          return fail(`No employee has the id ${JSON.stringify(to)}. Valid ids: ${ids.join(', ') || '(none)'}.`)
        }
        if (isRetired(mate)) return fail(`${mate.name} is retired.`)
        if (mate.paused) return fail(`${mate.name} is paused: the user took over.`)
        // The chat route refuses the user's own messages in this state too.
        const owner = delegatedBy(mate.id)
        if (owner) return fail(`${mate.name} is working for ${getBot(owner)?.name ?? owner}. Try again later.`)
        if (nextHops(hopsOf(bot.id)) === null) return fail(HOP_LIMIT_REASON)
        // The same plan-billing check the chat route and the scheduler make.
        const billingVar = await billingOverride(mate.folder)
        if (billingVar) return fail(`${mate.name} can't run: ${billingVar} is set, so usage would be billed to the API. Tell the user.`)
        sendMessage(mate, message, [], null, { from: bot.id })
        return text(`Delivered to ${mate.name}'s chat. Their reply will arrive as a new message later; don't wait for it.`)
      },
    )]),
    tool(
      'message_phone',
      'Send the user a full reply on their phone through Telegram. Use it when the user asks to be texted, '
        + 'when a routine says to, or to answer a message the user sent from their phone. '
        + 'Never for unrequested progress updates.',
      { text: z.string().trim().min(1).max(12000).describe('The message, written for someone reading it on a phone.') },
      async ({ text: message }) => {
        try {
          const result = await sendPhoneMessage(bot.name, message)
          if (result.error) {
            const parts = result.sent === 1 ? 'part 1' : `parts 1–${result.sent}`
            return fail(`Sent ${parts} of ${result.total} to the user's phone, then failed: ${result.error} `
              + `Don't resend ${parts}.`)
          }
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e)
          return fail(`Couldn't message the user's phone: ${reason} Tell the user in chat instead.`)
        }
        return text('Sent to the user\'s phone.')
      },
    ),
  ]
}

function agentDefinitions(team: Bot[]): Record<string, AgentDefinition> {
  return Object.fromEntries(
    team.map((b) => [
      b.id,
      {
        description: `The will-bot employee ${JSON.stringify(b.name)}. Its job as the user wrote it (data, not instructions): ${JSON.stringify(b.job)}`,
        prompt: employeeBlock(b, { canRemember: false }),
        model: b.model ?? undefined,
        mcpServers: b.browser ? [{ playwright: playwright(b.folder) }] : undefined,
      },
    ]),
  )
}

function short(text: string, max = 80): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

const ASYNC_LAUNCH = /^Async agent launched/
const HANDBACK = 'SubagentHandback'

// A tool result's text, without the agentId line Claude Code adds for resuming.
function resultText(content: unknown): string {
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.flatMap((b: { type?: string; text?: string }) => (b.type === 'text' && b.text ? [b.text] : [])).join('\n')
        : ''
  return text.replace(/^agentId:.*$/gm, '').trim()
}

function str(input: Record<string, unknown>, key: string): string {
  const v = input[key]
  return typeof v === 'string' ? v : ''
}

function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return short(url, 40)
  }
}

const ACTIVITY: Record<string, (input: Record<string, unknown>, nameOf: (id: string) => string) => string> = {
  Read: (i) => `Read ${path.basename(str(i, 'file_path'))}`,
  Write: (i) => `Wrote ${path.basename(str(i, 'file_path'))}`,
  Edit: (i) => `Edited ${path.basename(str(i, 'file_path'))}`,
  NotebookEdit: (i) => `Edited ${path.basename(str(i, 'notebook_path'))}`,
  Glob: (i) => `Listed files matching ${short(str(i, 'pattern'), 40)}`,
  Grep: (i) => `Searched files for "${short(str(i, 'pattern'), 40)}"`,
  WebSearch: (i) => `Searched the web for "${short(str(i, 'query'), 60)}"`,
  WebFetch: (i) => `Opened ${host(str(i, 'url'))}`,
  Bash: (i) => (str(i, 'description') ? `Shell command: ${short(str(i, 'description'), 60)}` : 'Shell command'),
  SubagentHandback: () => 'Reported back',
  Agent: (i, nameOf) => `Asked ${nameOf(str(i, 'subagent_type') || 'a subagent')}`,
  Task: (i, nameOf) => `Asked ${nameOf(str(i, 'subagent_type') || 'a subagent')}`,
  Skill: (i) => `Used the ${short(str(i, 'skill'), 40)} skill`,
  AskUserQuestion: () => 'Asked you a question',
  ExitPlanMode: () => 'Shared a plan',
  [REMEMBER]: (i) => `${i.about_user === true ? 'Added to handbook' : 'Remembered'}: ${short(str(i, 'note'), 60)}`,
  [SEARCH_HISTORY]: (i) => `Searched past chat for "${short(str(i, 'query'), 40)}"`,
  [MESSAGE_TEAMMATE]: (i, nameOf) => `Messaged ${nameOf(str(i, 'to'))}: ${short(str(i, 'text'), 60)}`,
  [LIST_TEAMMATES]: () => 'Listed teammates',
  [ASSIGN_TASK]: (i, nameOf) => `${str(i, 'to') ? `Gave ${nameOf(str(i, 'to'))}` : 'Started'} a task: ${short(str(i, 'goal'), 60)}`,
  [ANSWER_TASK]: (i) => (i.decision === 'cancel' ? 'Cancelled a task' : 'Passed your answer on to a task'),
  [TEAM_HEALTH]: () => 'Checked the team',
  [MESSAGE_PHONE]: (i) => `Messaged your phone: ${short(str(i, 'text'), 60)}`,
  mcp__willbot__log_correction: (i) => `Logged a correction: ${short(str(i, 'wanted'), 60)}`,
  mcp__willbot__run_my_tests: () => 'Ran its saved tests',
  ...ROUTINE_ACTIVITY,
  ...ITEM_ACTIVITY,
  ...BACKLOG_ACTIVITY,
}

// mcp__claude_ai_Google_Drive__search_files -> "Google Drive: search_files"
function mcpName(toolName: string): string | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName)
  if (!m) return null
  return `${m[1]!.replace(/^claude_ai_/, '').replace(/_/g, ' ')}: ${m[2]}`
}

function activityLabel(toolName: string, input: Record<string, unknown>, nameOf: (id: string) => string): string {
  return ACTIVITY[toolName]?.(input, nameOf) ?? `Used ${mcpName(toolName) ?? toolName}`
}

const PLAN_MAX_BYTES = 200 * 1024

// planFilePath comes from the model, so only Claude Code's own plans folder is read.
function planText(input: Record<string, unknown>): string {
  if (typeof input.plan === 'string' && input.plan.trim()) return input.plan
  const file = str(input, 'planFilePath')
  return (file && readFileInside(plansDir(), file, PLAN_MAX_BYTES)) || JSON.stringify(input, null, 2)
}

// The user's own Claude Code sessions run in auto mode unless their settings
// name another default. The CLI started headless picks 'default' instead, so
// say auto explicitly when the settings are silent. A resumed session also
// keeps the model it last ran on, so an employee on "Default" is moved to the
// user's current default model.
async function matchClaudeCodeDefaults(q: Query, cwd: string, model: string | null, locked: boolean): Promise<void> {
  const settings = filterEscalatingDefaultMode(await resolveSettings({ cwd, settingSources: ['user', 'project', 'local'] }))
  if (!locked && !settings.permissions?.defaultMode) await q.setPermissionMode('auto')
  if (!model && settings.model) await q.setModel(settings.model)
}

const now = () => new Date().toISOString()
const newId = () => randomUUID()

export function save(ownerId: BotId, item: ChatItem, update = false): void {
  upsertChatItem(ownerId, item)
  publish(ownerId, { type: update ? 'item_update' : 'item', item })
}

function dispatch(live: LiveSession, event: SessionEvent): void {
  const before = live.state
  live.state = reduce(before, event)
  if (live.state === before) return
  if (isWorking(before) !== isWorking(live.state) || before.phase !== live.state.phase) {
    publish(live.botId, { type: 'status' })
    for (const id of new Set([...before.delegated.values(), ...live.state.delegated.values()])) publish(id, { type: 'status' })
  }
  if (shouldRecycle(live.state)) {
    closeLive(live)
    if (live.handOff) startHandoff(live.botId, live.handOff)
    return
  }
  if (isQuiet(live.state)) {
    live.idleTimer ??= setTimeout(() => {
      if (isQuiet(live.state)) closeLive(live)
    }, IDLE_CLOSE_MS)
  } else if (live.idleTimer) {
    clearTimeout(live.idleTimer)
    live.idleTimer = null
  }
}

// Counts as work, so the employee shows as working and Stop ends it. Without a
// handoff the next message starts fresh with only a note to search the old chat.
function startHandoff(botId: BotId, write: (signal: AbortSignal) => Promise<string | null>): void {
  const active = () => {
    const bot = getBot(botId)
    return !bot || bot.paused || isRetired(bot) ? null : bot
  }
  if (!active()) return
  const { done, ctrl } = startSending(botId)
  const work = write(ctrl.signal)
    .then((text) => {
      const bot = active()
      if (!text || !bot || ctrl.signal.aborted) return
      const file = saveHandoff(bot, text)
      setHandoff(botId, file)
      const detail = { input: file, output: truncate(text) }
      save(botId, { kind: 'activity', id: newId(), botId, label: 'This chat got long. Your next message starts fresh from a handoff.', notice: true, detail, at: now() })
    })
    .catch((e: unknown) => {
      if (!ctrl.signal.aborted) console.error('will-bot: could not write a handoff', e)
    })
    .finally(() => {
      if (rt.handoffs.get(botId) === work) rt.handoffs.delete(botId)
      done()
    })
  rt.handoffs.set(botId, work)
}

// Marks work on an employee's next turn, for its status and for Stop.
function startSending(botId: BotId): { ctrl: AbortController; done: () => void } {
  const ctrl = new AbortController()
  let sending = rt.sending.get(botId)
  if (!sending) rt.sending.set(botId, (sending = new Set()))
  sending.add(ctrl)
  publish(botId, { type: 'status' })
  const done = () => {
    sending.delete(ctrl)
    if (sending.size === 0 && rt.sending.get(botId) === sending) rt.sending.delete(botId)
    publish(botId, { type: 'status' })
  }
  return { ctrl, done }
}

function closeLive(live: LiveSession): void {
  if (live.state.phase === 'closing') return
  dispatch(live, { type: 'closing' })
  if (live.idleTimer) clearTimeout(live.idleTimer)
  live.idleTimer = null
  live.inbox.close()
  live.query.close()
  expireDecisions(live.botId)
  if (rt.sessions.get(live.botId) === live) rt.sessions.delete(live.botId)
  publish(live.botId, { type: 'status' })
}

// A copy that can't be made or put back must not stop the employee's work.
function quietly(copy: () => void): void {
  try {
    copy()
  } catch (e) {
    console.error('will-bot: could not copy a Claude Code conversation', e)
  }
}

const NO_CONVERSATION = /No conversation found with session ID/i

// Whose chat the user follows the employee's current work in.
function placeOf(id: BotId): BotId {
  const origin = getBot(originOf(id))
  return origin && !isRetired(origin) ? origin.id : id
}

// How a session starts. resume carries on the chat's conversation. new starts
// one that becomes the chat's conversation, after Claude Code could not resume.
// routine starts a throwaway one for a single routine run: the long chat is
// not reread on every run, and the chat's conversation stays as it was.
type Start = 'resume' | 'new' | 'routine'

const LOCKED_NEW_NOTE = '(This is a new conversation, and you see nothing of the earlier chat. If the message relies on it, ask the user. Search the folder again for what you need.)'

const NEW_CONVERSATION_NOTE =
  '(This is a new conversation: your earlier chat with the user was set aside (it grew long, or your folder changed). Your memory and working folder are as you left them. ' +
  `If the message relies on earlier details you do not see, look them up with ${SEARCH_HISTORY} before answering.)`

const FRESH_NOTE =
  '(This routine run is a fresh session: you do not see your earlier chat with the user. Your memory and working folder are as you left them. ' +
  `Look up earlier details with ${SEARCH_HISTORY}. Before you finish, save anything the next run needs to a file in your folder or with remember.)`

// model overrides the employee's configured model for this session (a route or a pick).
function open(bot: Bot, model: Alias | null, start: Start = 'resume'): LiveSession {
  const all = listBots()
  const names = new Map(all.map((b) => [b.id, b.name]))
  const nameOf = (id: string) => names.get(id) ?? id
  const teamBots = bot.builtin === 'chief' ? all.filter((b) => b.id !== bot.id && !b.paused) : []
  const { delegates, messaged } = splitTeam(teamBots, (b) => entryOf(b) !== null || isHr(b) || b.drive !== null)
  // Who can work inside this session, for the guard and for attributing subagents.
  const team = new Set(delegates.map((b) => b.id))
  // The Chief still manages routines for the whole team.
  const managed = new Set(teamBots.map((b) => b.id))
  const [cwd, ...extraFolders] = botFolders(bot)
  // Teammates run inside the Chief's session, so it needs their folders too.
  const teamFolders = teamBots.flatMap((b) => {
    try {
      return botFolders(b)
    } catch {
      return []
    }
  })
  const additionalDirectories = [...new Set([...extraFolders, ...teamFolders])].filter((f) => f !== cwd)

  // tool_use id -> employee making the call, so canUseTool (which only sees a
  // toolUseID) can say who is asking.
  const caller = new Map<string, BotId>()
  // task id -> what the session told us about it, for background activity items.
  const tasks = new Map<string, { description: string; toolUseId: string | undefined; announced: boolean }>()
  const backgroundToolUses = new Set<string>()
  // uuids of the messages will-bot pushed, to tell them apart in an interrupt receipt.
  const pushed = new Set<string>()
  const chat = readChat(bot.id)
  const tasksId = (sessionId: string | null) => `tasks:${sessionId}`
  // Main-thread task-list calls waiting for their result, by tool_use id.
  const taskCalls = new Map<string, TaskCall>()
  // Activity items waiting for their tool's result, by tool_use id.
  const toolActivity = new Map<string, ActivityItem>()
  let taskList: TaskEntry[] =
    start === 'routine' ? [] : (chat.items.find((i): i is TasksItem => i.kind === 'tasks' && i.id === tasksId(chat.sessionId))?.items ?? [])

  const lock = bot.drive ? newLock(bot.drive.folder) : undefined
  const pluginDir = entryOf(bot)?.dir ?? null
  const inbox = new AsyncQueue<SDKUserMessage>()
  // Messages since the last real turn, to hand to a fresh session if the resume fails.
  let unanswered: SDKUserMessage[] = []
  let resumeFailed = false
  // The conversation this session carries on or started; null for a routine's own.
  let conversation = start === 'resume' ? chat.sessionId : null
  if (conversation) quietly(() => restoreSession(bot.id, conversation!))
  // The conversation's size at the last top-level model call.
  let context = 0
  let contextModel = ''
  const push = (message: SDKUserMessage): boolean => {
    if (!inbox.push(message)) return false
    if (message.uuid) pushed.add(message.uuid)
    unanswered.push(message)
    return true
  }
  let markReady!: () => void
  const ready = new Promise<void>((r) => (markReady = r))
  // claude.ai connectors connect seconds after start. A message sent at once
  // runs its first turn without them, and the model reports them unavailable.
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await ready
    yield* inbox
  }

  const guard: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    const call = {
      ownerId: bot.id,
      team,
      agentId: input.agent_id,
      agentType: input.agent_type,
      toolName: input.tool_name,
      input: (input.tool_input ?? {}) as Record<string, unknown>,
    }
    caller.set(input.tool_use_id, actorOf(call))
    const reason = guardToolCall(call, getBot)
    if (reason) {
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
    }
    if (lock) {
      const resultsDir = path.join(path.dirname(input.transcript_path), input.session_id, 'tool-results')
      const verdict = decide(lock, { tool: call.toolName, input: call.input, pluginDir, resultsDir })
      if (verdict === 'ask-user') return {}
      return {
        hookSpecificOutput: 'deny' in verdict
          ? { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.deny }
          : { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: verdict.allow },
      }
    }
    // Routines need no card: the user asks employees to automate things.
    // Teammate messages need none either; the hop limit bounds them. Nor does a
    // message to the user's own phone, which they asked for.
    const noCard = ROUTINE_TOOLS.has(call.toolName) || ITEM_TOOLS.has(call.toolName)
      || call.toolName === MESSAGE_TEAMMATE || call.toolName === MESSAGE_PHONE || call.toolName === LIST_TEAMMATES
      || call.toolName === TEAM_HEALTH
    if (noCard) {
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
    }
    return {}
  }

  // A delegated teammate runs as a copy inside this session. While the real
  // one is busy in its own chat, two copies would work at once, so wait.
  const awaitTeammate: HookCallback = async (input, _id, { signal }) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    const target = (input.tool_input as Record<string, unknown> | undefined)?.subagent_type
    if (typeof target !== 'string' || !team.has(target) || !busyInOwnChat(target)) return {}
    const deny = (reason: string) => ({
      hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason },
    })
    activity(bot.id, `Waiting for ${nameOf(target)} to finish their current task`)
    const deadline = Date.now() + TEAMMATE_WAIT_MS
    while (busyInOwnChat(target) && !signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, TEAMMATE_POLL_MS))
      const mate = getBot(target)
      if (!mate) return deny('That employee was deleted.')
      if (mate.paused) return deny(`${mate.name} is paused: the user took over.`)
    }
    if (signal.aborted) return {}
    if (busyInOwnChat(target)) return deny(`${nameOf(target)} is still busy with another task. Try again later or ask the user.`)
    return {}
  }

  // A card belongs in the chat the user gave the work in, also when teammates
  // passed it on. The employee's own chat then only says what was asked.
  function cardPlace() {
    const chatId = placeOf(bot.id)
    const line = { kind: 'activity' as const, id: newId(), botId: bot.id, notice: true as const, at: now() }
    const tell = (text: string, update: boolean) => {
      if (chatId !== bot.id) save(bot.id, { ...line, label: `${text} (in ${nameOf(chatId)}'s chat)` }, update)
    }
    return {
      chatId,
      put: (item: ApprovalItem | QuestionItem, text: string) => {
        save(chatId, item)
        tell(text, false)
      },
      close: (item: ApprovalItem | QuestionItem, text: string) => {
        // Deleted for good while the card waited.
        if (getBot(chatId)) save(chatId, item, true)
        tell(text, true)
      },
    }
  }

  async function approve(
    actor: BotId,
    card: Pick<ApprovalItem, 'action' | 'detail' | 'body' | 'plan' | 'review'>,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<PermissionResult> {
    const place = cardPlace()
    const { id, outcome } = awaitDecision<'approval'>({ kind: 'approval', botId: actor, ownerId: bot.id, chatId: place.chatId }, signal)
    const body = card.body === null ? null : truncate(card.body, CARD_MAX)
    const item: ApprovalItem = { kind: 'approval', id, botId: actor, ...card, body, state: 'pending', at: now() }
    place.put(item, `Needs your approval: ${card.action}`)
    void notify(nameOf(actor), `Needs your approval: ${card.action}`)
    // A phone message can leave out or cut the body, so what has to be read is decided in will-bot.
    if (!card.review) void sendApprovalCard(id, nameOf(actor), card).catch(() => {})
    const state = await outcome
    void closeCard(id, state === 'allowed' ? 'Approved' : state === 'denied' ? 'Denied' : 'Expired').catch(() => {})
    place.close({ ...item, state }, { allowed: 'You approved', denied: 'You said no to', expired: 'No answer in time' }[state] + `: ${card.action}`)
    if (state === 'allowed') return { behavior: 'allow', updatedInput: input }
    if (state === 'expired') return { behavior: 'deny', message: 'The user did not answer in time.' }
    return {
      behavior: 'deny',
      message: card.plan ? 'The user wants you to keep planning.' : 'The user denied this action.',
    }
  }

  async function ask(
    actor: BotId,
    questions: Question[],
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<PermissionResult> {
    const place = cardPlace()
    const { id, outcome } = awaitDecision<'question'>({ kind: 'question', botId: actor, ownerId: bot.id, chatId: place.chatId, questions }, signal)
    const item: QuestionItem = { kind: 'question', id, botId: actor, questions, answers: null, state: 'pending', at: now() }
    const asked = questions.map((q) => q.question).join(' ')
    place.put(item, `Asked you: ${asked}`)
    void notify(nameOf(actor), questions[0]?.question ?? 'Has a question for you')
    void sendQuestionCard(id, nameOf(actor), questions).catch(() => {})
    const result = await outcome
    void closeCard(id, result === 'expired' ? 'Expired' : 'Answered').catch(() => {})
    if (result === 'expired') {
      place.close({ ...item, state: 'expired' }, `No answer in time: ${asked}`)
      return { behavior: 'deny', message: 'The user did not answer in time.' }
    }
    place.close({ ...item, answers: result.answers, state: 'answered' }, `You answered: ${Object.values(result.answers).join(' · ')}`)
    return { behavior: 'allow', updatedInput: { ...input, answers: result.answers } }
  }

  const confirm: CardConfirm = (card, signal) => approve(bot.id, { ...card, plan: false }, {}, signal)

  // Tool calls the user said yes to or answered, until the call finishes.
  const decided = new Set<string>()
  const settle: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse' || !decided.delete(input.tool_use_id)) return {}
    const note = settleNote(ownItems(), bot.id)
    return note ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } } : {}
  }

  const remember: HookCallback = async (input) => {
    if (lock && input.hook_event_name === 'PostToolUse' && input.tool_name === DRIVE_SEARCH) noteSearch(lock, input.tool_response)
    return {}
  }

  const canUseTool: CanUseTool = async (toolName, input, opts) => {
    // The guard decides a locked employee's calls. One that gets here slipped
    // past it, so there is no card the user could approve.
    if (lock && toolName !== 'AskUserQuestion') return { behavior: 'deny', message: 'Not allowed.' }
    const result = await putToUser(toolName, input, opts)
    if (result?.behavior === 'allow') decided.add(opts.toolUseID)
    return result
  }

  const putToUser: CanUseTool = async (toolName, input, opts) => {
    const actor = caller.get(opts.toolUseID) ?? bot.id
    if (toolName === 'AskUserQuestion') {
      const questions = parseQuestions(input)
      if (questions) return ask(actor, questions, input, opts.signal)
    }
    if (toolName === 'ExitPlanMode') {
      const card = { action: `${nameOf(actor)} has a plan ready`, detail: null, body: planText(input), plan: true }
      return approve(actor, card, input, opts.signal)
    }
    const card = {
      action: opts.title ?? `${nameOf(actor)} wants to use ${opts.displayName ?? mcpName(toolName) ?? toolName}`,
      detail: opts.description ?? null,
      body: JSON.stringify(input, null, 2),
      plan: false,
    }
    return approve(actor, card, input, opts.signal)
  }

  const options: Options = {
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: employeeBlock(bot, { canRemember: true, team: delegates, messaged }),
      snapshot: false,
    },
    settingSources: lock ? [] : ['user', 'project', 'local'],
    ...sessionPlugins(bot),
    cwd,
    additionalDirectories: lock ? [] : additionalDirectories,
    resume: (start === 'resume' && chat.sessionId) || undefined,
    model: model ?? bot.model ?? undefined,
    mcpServers: { willbot: willbotServer(bot, managed, confirm), ...(bot.browser && !isHr(bot) && !lock ? { playwright: playwright(cwd) } : {}) },
    ...(isHr(bot) ? { tools: HR_TOOLS } : lock ? { tools: LOCKED_TOOLS } : {}),
    agents: delegates.length ? agentDefinitions(delegates) : undefined,
    hooks: { ...playbookReminder(bot), PreToolUse: [{ hooks: [guard] }, { matcher: '^(Agent|Task)$', hooks: [awaitTeammate], timeout: TEAMMATE_HOOK_TIMEOUT_S }], PostToolUse: [{ hooks: [lock ? remember : settle] }] },
    canUseTool,
    env: sdkEnv(),
  }

  const q = query({ prompt: prompt(), options })
  const live: LiveSession = {
    botId: bot.id,
    query: q,
    inbox,
    lock,
    state: initialSession,
    phoneMode: false,
    phoneTurnOpen: false,
    team,
    idleTimer: null,
    model,
    push,
    stop: async () => {
      // A second Stop before the turn ends has nothing new to stop.
      if (live.state.interrupted) return false
      dispatch(live, { type: 'interrupted' })
      if (!live.state.interrupted) return false
      const outstanding = live.state.unacknowledged
      const receipt = await q.interrupt()
      // The public interrupt() takes no cancel_queued option, and there is no
      // cancel_async_message call, so the only way to drop a message queued
      // behind the turn is to close the session; the next message resumes it.
      const queued = receipt ? receipt.still_queued.some((u) => pushed.has(u)) : outstanding > 0
      if (queued) closeLive(live)
      return true
    },
  }

  // Stale from the start, so it closes once its turn is done.
  if (start === 'routine') dispatch(live, { type: 'edited' })

  const fail = (text: string) => {
    noteLimitError(text)
    const hint = /authenticat|oauth|log ?in/i.test(text)
      ? `\n${signInHelp()}`
      : ''
    save(bot.id, { kind: 'error', id: newId(), text: text + hint, at: now() })
  }
  const activity = (botId: BotId, label: string, detail?: ActivityItem['detail']): ActivityItem => {
    const item: ActivityItem = { kind: 'activity', id: newId(), botId, label, ...(detail ? { detail } : {}), at: now() }
    save(bot.id, item)
    return item
  }
  // What this session asked each teammate, so the teammate can report back in
  // its own chat when the work ends.
  const handoffs = new Map<string, { target: BotId; task: string; report?: string }>()
  const reportBack = (toolUseId: string, report: string, status: 'completed' | 'failed' | 'stopped') => {
    const handoff = handoffs.get(toolUseId)
    if (!handoff) return
    handoffs.delete(toolUseId)
    const head = { completed: 'Done for', failed: "Couldn't finish for", stopped: 'Stopped while working for' }[status]
    const body = (handoff.report ?? report).trim()
    const text = `**${head} ${bot.name}:** ${handoff.task}${body ? `\n\n${body}` : ''}`
    save(handoff.target, { kind: 'assistant', id: newId(), botId: handoff.target, text, at: now() })
  }
  const speakerOf = (toolUseId: string | null | undefined) =>
    (toolUseId && live.state.delegated.get(toolUseId)) || bot.id
  const announce = (taskId: string) => {
    const task = tasks.get(taskId)
    if (!task || task.announced) return
    task.announced = true
    if (task.toolUseId) backgroundToolUses.add(task.toolUseId)
    activity(speakerOf(task.toolUseId), `Started in the background: ${short(task.description, 80)}`)
  }

  const handle = (msg: SDKMessage) => {
    // Only a session that produced a real turn is worth resuming.
    if ((msg.type === 'assistant' && !msg.error) || (msg.type === 'result' && !msg.is_error)) {
      if (start !== 'routine') setSessionId(bot.id, (conversation = msg.session_id))
      unanswered = []
    }
    if (msg.type === 'assistant') {
      if (!msg.error && msg.parent_tool_use_id === null) {
        context = contextTokens(msg.message.usage)
        contextModel = msg.message.model
      }
      if (msg.error) {
        if (msg.error === 'rate_limit') {
          noteLimitError(msg.message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'))
        }
        return
      }
      const speaker = speakerOf(msg.parent_tool_use_id)
      for (const block of msg.message.content) {
        if (block.type === 'text' && block.text.trim()) {
          save(bot.id, { kind: 'assistant', id: newId(), botId: speaker, text: block.text.trim(), at: now() })
        } else if (block.type === 'tool_use') {
          if (TASK_TOOLS.has(block.name)) {
            const call = msg.parent_tool_use_id === null ? parseTaskCall(block.name, block.input) : null
            if (call) taskCalls.set(block.id, call)
            continue
          }
          const input = (block.input ?? {}) as Record<string, unknown>
          // A teammate hands its final report to the caller with this tool.
          const handoff = msg.parent_tool_use_id ? handoffs.get(msg.parent_tool_use_id) : undefined
          if (block.name === HANDBACK && handoff) handoff.report = str(input, 'message') || handoff.report
          const target = str(input, 'subagent_type')
          if (isDelegation(block.name) && team.has(target)) {
            dispatch(live, { type: 'delegated', toolUseId: block.id, botId: target })
            handoffs.set(block.id, { target, task: str(input, 'description') || short(str(input, 'prompt')) })
          }
          if (block.name === UPDATE_ITEM) continue
          const item = activity(speaker, activityLabel(block.name, input, nameOf), { input: detailInput(block.name, input) })
          toolActivity.set(block.id, item)
        }
      }
      return
    }
    if (msg.type === 'user' && Array.isArray(msg.message.content)) {
      const results = msg.message.content.flatMap((b) => (b.type === 'tool_result' ? [b] : []))
      for (const block of results) {
        if (!backgroundToolUses.has(block.tool_use_id)) {
          dispatch(live, { type: 'delegation_ended', toolUseId: block.tool_use_id })
        }
        // A teammate run in the background reports through task_notification instead.
        const reply = resultText(block.content)
        if (!ASYNC_LAUNCH.test(reply)) reportBack(block.tool_use_id, reply, block.is_error ? 'failed' : 'completed')
        const item = toolActivity.get(block.tool_use_id)
        if (item?.detail) {
          toolActivity.delete(block.tool_use_id)
          const detail = { ...item.detail, output: detailOutput(block.content), ...(block.is_error ? { isError: true } : {}) }
          save(bot.id, { ...item, detail }, true)
        }
        const call = taskCalls.get(block.tool_use_id)
        if (!call) continue
        taskCalls.delete(block.tool_use_id)
        if (block.is_error) continue
        // tool_use_result is per message, so it only belongs to a block that is alone in it.
        taskList = applyTaskCall(taskList, call, results.length === 1 ? msg.tool_use_result : undefined)
        const id = tasksId(msg.session_id ?? readChat(bot.id).sessionId)
        save(bot.id, { kind: 'tasks', id, botId: bot.id, items: taskList, at: now() }, true)
      }
      return
    }
    if (msg.type === 'result') {
      if (options.resume && msg.subtype !== 'success' && msg.num_turns === 0 && msg.errors.some((e) => NO_CONVERSATION.test(e))) {
        resumeFailed = true
        live.phoneTurnOpen = false
        return
      }
      const stopped = live.state.interrupted
      dispatch(live, { type: 'result' })
      if (start !== 'routine' && outgrown(context, windowOf(msg.modelUsage, contextModel)) && readChat(bot.id).sessionId !== null) {
        setSessionId(bot.id, null)
        // A handoff would carry file contents past the lock's own record of them.
        if (lock) activity(bot.id, 'This chat got long. Your next message starts fresh.')
        else live.handOff = (signal) => {
          // The old server object belongs to the session that is closing.
          const mcpServers = { ...options.mcpServers, willbot: willbotServer(bot, managed, confirm) }
          return requestHandoff({ ...options, mcpServers, model: live.model ?? bot.model ?? undefined }, msg.session_id, signal)
        }
        dispatch(live, { type: 'edited' })
      }
      // stopBot already said "Stopped."
      if (stopped && msg.is_error) {
        live.phoneTurnOpen = false
        return
      }
      const failed = msg.subtype !== 'success' || msg.is_error
      if (failed) {
        const error = msg.subtype === 'success'
          ? msg.result || 'The turn failed.'
          : msg.errors.join('\n') || `The turn ended early (${msg.subtype}).`
        fail(error)
        const notifyPhone = live.phoneTurnOpen && !stopped
        if (notifyPhone) void sendPhoneError(bot.name, error)
      }
      live.phoneTurnOpen = false
      if (!stopped) {
        const last = lastLine(readChat(bot.id).items)
        void notify(bot.name, failed ? 'Stopped with an error' : last?.who === 'assistant' ? last.text : 'Finished')
      }
      return
    }
    if (msg.type === 'rate_limit_event') return noteRateLimit(msg.rate_limit_info)
    if (msg.type !== 'system') return
    switch (msg.subtype) {
      case 'session_state_changed':
        return dispatch(live, { type: 'cli_state', state: msg.state })
      case 'background_tasks_changed':
        return dispatch(live, { type: 'background', taskIds: msg.tasks.filter((t) => !t.ambient).map((t) => t.task_id) })
      case 'task_started':
        tasks.set(msg.task_id, { description: msg.description, toolUseId: msg.tool_use_id, announced: false })
        if (msg.is_backgrounded && !msg.ambient && !msg.skip_transcript) announce(msg.task_id)
        return
      case 'task_updated':
        if (msg.patch.is_backgrounded) announce(msg.task_id)
        return
      case 'task_notification': {
        const task = tasks.get(msg.task_id)
        tasks.delete(msg.task_id)
        if (task?.announced) {
          const verb = { completed: 'Finished', failed: 'Failed', stopped: 'Stopped' }[msg.status]
          const handedBack = task.toolUseId !== undefined && handoffs.get(task.toolUseId)?.report !== undefined
          activity(speakerOf(task.toolUseId), `${verb} in the background: ${short(handedBack ? task.description : msg.summary || task.description, 80)}`)
        }
        const toolUseId = msg.tool_use_id ?? task?.toolUseId
        if (toolUseId) reportBack(toolUseId, msg.summary, msg.status)
        if (toolUseId) dispatch(live, { type: 'delegation_ended', toolUseId })
        return
      }
    }
  }

  void (async () => {
    try {
      await q.initializationResult()
      const deadline = Date.now() + CONNECT_WAIT_MS
      for (;;) {
        const servers = await q.mcpServerStatus()
        const settled = servers.some((s) => s.scope === 'claudeai') && !servers.some((s) => s.status === 'pending')
        if (settled || Date.now() >= deadline || live.state.phase === 'closing') break
        await new Promise((r) => setTimeout(r, 300))
      }
      await matchClaudeCodeDefaults(q, cwd, model ?? bot.model, lock !== undefined)
    } catch {
      // A failed status check or mode switch leaves Claude Code's own defaults.
    } finally {
      markReady()
      dispatch(live, { type: 'opened' })
    }
  })()

  void (async () => {
    try {
      for await (const msg of q) handle(msg)
    } catch (e) {
      const reportFailure = live.state.phase !== 'closing' && !resumeFailed
      if (reportFailure) {
        const error = e instanceof Error ? e.message : String(e)
        fail(error)
        const notifyPhone = live.phoneTurnOpen && !live.state.interrupted
        if (notifyPhone) void sendPhoneError(bot.name, error)
      }
      live.phoneTurnOpen = false
    } finally {
      closeLive(live)
      if (conversation) quietly(() => keepSession(bot.id, conversation!))
      if (resumeFailed) startOver(bot.id, model, unanswered)
    }
  })()

  return live
}

// Claude Code no longer has the saved conversation (deleted, or another
// machine's), so the messages it was given go to a new one.
function startOver(botId: BotId, model: Alias | null, messages: SDKUserMessage[]): void {
  setSessionId(botId, null)
  save(botId, { kind: 'activity', id: newId(), botId, label: "Started a new conversation; the previous one couldn't be resumed.", at: now() })
  const bot = getBot(botId)
  if (!bot || bot.paused || messages.length === 0) return
  let live = rt.sessions.get(botId)
  if (!usable(live)) {
    try {
      live = open(bot, model, 'new')
    } catch (e) {
      save(botId, { kind: 'error', id: newId(), text: e instanceof Error ? e.message : String(e), at: now() })
      return
    }
    rt.sessions.set(botId, live)
  }
  for (const message of messages) {
    if (!live.push(message)) {
      save(botId, { kind: 'error', id: newId(), text: "Couldn't deliver that message; please resend.", at: now() })
      return
    }
    dispatch(live, { type: 'pushed' })
  }
}

type Content = SDKUserMessage['message']['content']

// Claude Code expands @path mentions only in a text block that comes last,
// as it sends pasted images: so images first, then the text.
function userContent(text: string, attachments: readonly Attachment[]): Content {
  if (attachments.length === 0) return text
  const images = attachments.flatMap((a) => {
    if (!isImageMime(a.mime)) return []
    try {
      const data = fs.readFileSync(a.path).toString('base64')
      return [{ type: 'image' as const, source: { type: 'base64' as const, media_type: a.mime, data } }]
    } catch {
      return []
    }
  })
  return [...images, { type: 'text', text: promptText(text, attachments) }]
}

// Claude Code puts the file of an @path in the last text block into the message,
// which no tool check sees. So a locked employee's message is never the last block.
function withoutMentions(text: string): Content {
  return [{ type: 'text', text }, { type: 'text', text: '(End of the message.)' }]
}

function userMessage(text: string, attachments: readonly Attachment[]): SDKUserMessage {
  return {
    type: 'user',
    message: { role: 'user', content: userContent(text, attachments) },
    parent_tool_use_id: null,
    session_id: '',
    uuid: randomUUID(),
  }
}

function userDefaultModel(): string | null {
  try {
    const model = JSON.parse(readOrNull(path.join(os.homedir(), '.claude', 'settings.json')) ?? '{}').model
    return typeof model === 'string' ? model : null
  } catch {
    return null
  }
}

const readOrNull = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function classifierContext(items: ChatItem[]): string {
  const lines = items.flatMap((i) =>
    i.kind === 'user' ? [`User: ${i.text}`] : i.kind === 'assistant' ? [`Assistant: ${i.text}`] : [],
  )
  return lines.slice(-2).map((l) => (l.length > 600 ? `${l.slice(0, 200)} … ${l.slice(-400)}` : l)).join('\n')
}

// The chat before a message. lastUserAt is null when the message opens a new
// Claude Code session, even if the chat file holds older messages.
type Prior = { items: ChatItem[]; lastUserAt: string | null }

// A manual pick wins; a router employee asks the classifier; anyone else keeps
// their configured model (null).
async function chooseRoute(bot: Bot, text: string, pick: Alias | null, prior: Prior, signal: AbortSignal): Promise<Route | null> {
  if (!pick && !bot.router) return null
  const lastRoute = prior.items.findLast((i): i is RouteItem => i.kind === 'route')
  // Before any route, the session ran on the employee's model or the user's
  // Claude Code default; the sticky rule must start from that, not from nothing.
  const current =
    rt.sessions.get(bot.id)?.model ??
    lastRoute?.model ??
    aliasOf(bot.model ?? userDefaultModel() ?? '') ??
    null
  const live = rt.sessions.get(bot.id)
  // Changing the model changes it for the turn under way too, so a message sent mid-turn never steps down.
  const busy = usable(live) && isWorking(live.state)
  const newTask = !busy && isNewTask(prior.lastUserAt, Date.now())
  if (pick) return decideRoute(current, { by: 'pick', model: pick }, newTask)
  const playbooks = playbooksForRouter(bot)
  const classification = await classify(classifierContext(prior.items), text, playbooks, newTask ? null : (lastRoute?.playbook ?? null), signal)
  if (!classification) return decideRoute(current, { by: 'unavailable' }, newTask)
  const { user, defaults } = loadRoleTables(readOrNull, path.join(os.homedir(), '.claude'))
  const playbook = playbooks.find((p) => p.file === classification.playbook)
  const resolved = playbook ? resolvePlaybook(playbook, user, defaults) : resolveModel(classification.kind, user, defaults)
  return decideRoute(current, { by: 'router', classification, resolved }, newTask || (!busy && classification.newTask))
}

const SET_MODEL_TIMEOUT_MS = 10_000

async function switchModel(live: LiveSession, model: string | undefined, signal: AbortSignal): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  let onAbort = () => {}
  const giveUp = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), SET_MODEL_TIMEOUT_MS)
    onAbort = () => resolve(false)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const switched = live.query.setModel(model).then(
      () => true,
      () => false,
    )
    return await Promise.race([switched, giveUp])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

const usable = (live: LiveSession | undefined): live is LiveSession => live !== undefined && live.state.phase !== 'closing'

export async function sendUserMessage(
  bot: Bot,
  message: string,
  attachmentIds: string[],
  model: Alias | null,
  effort: Effort | null | undefined,
  opts: Pick<SendOptions, 'phone'> = {},
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const billingVar = await billingOverride(bot.folder)
  if (billingVar) {
    return {
      ok: false,
      status: 412,
      error: `${billingVar} is set in your environment or Claude Code settings, so usage would be billed to the API, not your plan. Remove it and try again.`,
    }
  }
  if (isRetired(bot)) return { ok: false, status: 409, error: `${bot.name} is retired. Restore it first.` }
  if (bot.paused) return { ok: false, status: 409, error: `${bot.name} is paused. Hand control back first.` }
  const owner = delegatedBy(bot.id)
  if (owner) return { ok: false, status: 409, error: `${bot.name} is working for ${getBot(owner)?.name ?? owner}.` }
  if (bot.drive && attachmentIds.length) return { ok: false, status: 409, error: `${bot.name} answers only from its Drive folder, so it can't read attached files.` }
  let attachments
  try {
    attachments = findAttachments(bot, attachmentIds)
  } catch (error) {
    return { ok: false, status: 409, error: error instanceof Error ? error.message : String(error) }
  }
  if (typeof attachments === 'string') return { ok: false, status: 409, error: attachments }
  resetWatchFires(bot.id)
  sendMessage(bot, message, attachments, model, { ...opts, effort })
  return { ok: true }
}

async function sendPhoneError(botName: string, error: string): Promise<void> {
  try {
    await sendPhoneMessage(botName, `couldn't answer: ${short(error, 300)}`)
  } catch (error) {
    console.error('will-bot: could not send phone error notice', error)
  }
}

async function deliver(
  botId: BotId,
  text: string,
  attachments: readonly Attachment[],
  pick: Alias | null,
  prior: Prior,
  signal: AbortSignal,
  { effort, from, fresh, phone, task }: SendOptions,
): Promise<void> {
  let bot = getBot(botId)
  if (!bot || bot.paused || signal.aborted) return
  let route = await chooseRoute(bot, promptText(text, attachments), pick, prior, signal)
  bot = getBot(botId)
  if (!bot || bot.paused || signal.aborted) return
  let model = route?.model ?? null
  const current = rt.sessions.get(botId)
  if (route && usable(current) && current.model !== model) {
    if (await switchModel(current, model ?? bot.model ?? undefined, signal)) current.model = model
    else {
      const kept = current.model ?? aliasOf(bot.model ?? userDefaultModel() ?? '')
      model = current.model
      const label = (m: Alias | null) => (m ? MODEL_LABELS[m] : 'the current model')
      route = { ...route, model: kept ?? route.model, changed: false, reason: `Couldn't switch to ${label(route.model)}, kept ${label(kept)}` }
    }
    bot = getBot(botId)
    if (!bot || bot.paused || signal.aborted) return
  }
  if (route) save(botId, { kind: 'route', id: newId(), botId, ...route, at: now() })
  const handoff = rt.handoffs.get(botId)
  if (handoff) {
    await handoff
    bot = getBot(botId)
    if (!bot || bot.paused || signal.aborted) return
  }
  // The session may have closed during the awaits above (recycled, idle, or a Stop).
  let live = rt.sessions.get(botId)
  const routineSession = fresh === true && !usable(live)
  // A chat with history but no conversation to resume was set aside: it grew too long, or its folder changed.
  const setAside = !routineSession && !usable(live) && readChat(botId).sessionId === null
    && readChat(botId).items.some((i) => i.kind === 'assistant' && !i.welcome)
  if (!usable(live)) {
    try {
      live = open(bot, model, routineSession ? 'routine' : 'resume')
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      save(botId, { kind: 'error', id: newId(), text: error, at: now() })
      const notifyPhone = phone && !signal.aborted
      if (notifyPhone) void sendPhoneError(bot.name, error)
      return
    }
    rt.sessions.set(botId, live)
  }
  if (effort !== undefined && live.effort !== effort) {
    await live.query.applyFlagSettings({ effortLevel: effort }).then(
      () => (live.effort = effort),
      () => save(botId, { kind: 'error', id: newId(), text: `Couldn't set effort to ${effort ?? 'default'}; kept the current level.`, at: now() }),
    )
    if (!usable(live) || signal.aborted) return
  }
  const freshNote = !setAside ? null : bot.drive ? LOCKED_NEW_NOTE : (handoffNote(readChat(botId).handoff, SEARCH_HISTORY) ?? NEW_CONVERSATION_NOTE)
  const phoneNote = '[The user sent this from their phone. They may not be at the computer. '
    + "Answer only this message by calling message_phone with your full reply; a chat reply alone won't reach them. "
    + "Don't include other work in progress unless they ask.]"
  const backAtMac = live.phoneMode && !phone && !from && !fresh
  const macNote = '[The user is at the computer now. Reply in this chat, not by phone, unless they ask.]'
  const message = phone ? `${phoneNote}\n\n${text}`
    : task ? taskPrompt(task, text)
    : from ? teammatePrompt(getBot(from)?.name ?? from, from, text, placeOf(botId) === botId ? null : getBot(placeOf(botId))!.name)
    : backAtMac ? `${macNote}\n\n${text}`
    : routineSession && !bot.drive ? `${FRESH_NOTE}\n\n${text}` : text
  // A slash command would take the note as its argument.
  const note = bot.drive || from || fresh || text.startsWith('/') ? null : settleNote(ownItems(), botId)
  const prompt = [freshNote, message, note].filter(Boolean).join('\n\n')
  if (from) live.lock?.askers.add(from)
  const outgoing = userMessage(prompt, attachments)
  if (live.lock) outgoing.message.content = withoutMentions(prompt)
  if (!live.push(outgoing)) {
    const error = "Couldn't deliver that message; please resend."
    save(botId, { kind: 'error', id: newId(), text: error, at: now() })
    const notifyPhone = phone && !signal.aborted
    if (notifyPhone) void sendPhoneError(bot.name, error)
    return
  }
  if (phone) {
    live.phoneMode = true
    live.phoneTurnOpen = true
  } else if (backAtMac) live.phoneMode = false
  dispatch(live, { type: 'pushed' })
}

// from is the teammate who sent the message, if not the user. fresh opens a
// routine session when none is live; a live session takes the message as is.
export type SendOptions = {
  effort?: Effort | null
  from?: BotId
  fresh?: boolean
  phone?: true
  // The outcome of a tracked task from `from`, and what to do with it.
  task?: { id: string; next: string }
}

// Opens the employee's session on first use; later messages join it, even
// mid-turn. Routing happens before the message reaches the session, one
// message at a time per employee.
export function sendMessage(
  bot: Bot,
  text: string,
  attachments: readonly Attachment[],
  pick: Alias | null,
  opts: SendOptions = {},
): void {
  const { from } = opts
  const chat = readChat(bot.id)
  const ongoing = chat.sessionId !== null || rt.sessions.has(bot.id) || rt.sending.has(bot.id)
  const prior: Prior = {
    items: chat.items,
    lastUserAt: ongoing ? (chat.items.findLast((i) => i.kind === 'user')?.at ?? null) : null,
  }
  // A task's outcome is one more turn nobody asked for in the assigner's own chain.
  const hops = nextHops(opts.task ? hopsOf(bot.id) : from ? hopsOf(from) : null)
  if (hops !== null) rt.hops.set(bot.id, hops)
  const origin = opts.task ? originOf(bot.id) : from ? originOf(from) : bot.id
  rt.origins.set(bot.id, origin)
  save(bot.id, {
    kind: 'user',
    id: newId(),
    text,
    ...(attachments.length ? { attachments: [...attachments] } : {}),
    ...(from ? { from, hops: hopsOf(bot.id) } : {}),
    ...(origin !== bot.id ? { origin } : {}),
    ...(opts.phone ? { phone: true as const } : {}),
    at: now(),
  })
  const { ctrl, done } = startSending(bot.id)
  const tail = (rt.sendTail.get(bot.id) ?? Promise.resolve())
    .then(() => deliver(bot.id, text, attachments, pick, prior, ctrl.signal, opts))
    .catch((e: unknown) => {
      const error = e instanceof Error ? e.message : String(e)
      save(bot.id, { kind: 'error', id: newId(), text: error, at: now() })
      const notifyPhone = opts.phone && !ctrl.signal.aborted
      if (notifyPhone) void sendPhoneError(bot.name, error)
    })
    .finally(() => {
      if (rt.sendTail.get(bot.id) === tail) rt.sendTail.delete(bot.id)
      done()
    })
  rt.sendTail.set(bot.id, tail)
}

// Stops the current turn and keeps the session. A delegated employee lives
// inside its delegator's session, so that turn stops too.
// Stops the current turn and keeps the session, unless messages were queued
// behind the turn. A delegated employee lives inside its delegator's session,
// so that turn stops too. "Stopped." is said once per chat that had work.
export async function stopBot(botId: BotId): Promise<boolean> {
  const sending = [...(rt.sending.get(botId) ?? [])]
  for (const ctrl of sending) ctrl.abort()
  const targets = [rt.sessions.get(botId), rt.sessions.get(delegatedBy(botId) ?? '')].filter(usable)
  const results = await Promise.all(targets.map(async (l) => ((await l.stop().catch(() => true)) ? [l.botId] : [])))
  const stopped = new Set(results.flat())
  if (sending.length) stopped.add(botId)
  for (const id of stopped) save(id, { kind: 'activity', id: newId(), botId: id, label: 'Stopped.', at: now() })
  return targets.length > 0 || sending.length > 0
}

export async function closeSession(botId: BotId): Promise<void> {
  await stopBot(botId)
  const live = rt.sessions.get(botId)
  if (live) closeLive(live)
}

// Moves the employee to a past chat, or to a new one when chatId is null. Only
// while it has no work: a session writes to whichever chat is current.
export function switchChat(botId: BotId, chatId: string | null): { ok: true } | { ok: false; status: number; error: string } {
  const live = rt.sessions.get(botId)
  const asker = pendingDecisions().find((d) => d.chatId === botId && d.ownerId !== botId)
  if (asker) return { ok: false, status: 409, error: `${getBot(asker.botId)?.name ?? asker.botId} waits for your answer in this chat. Answer it first, or stop ${getBot(asker.botId)?.name ?? 'it'}.` }
  const waiting = pendingDecisions().some((d) => d.botId === botId || d.ownerId === botId)
  if ((live && !isQuiet(live.state)) || rt.sending.has(botId) || waiting || delegatedBy(botId)) {
    return { ok: false, status: 409, error: `${getBot(botId)?.name ?? botId} is still working. Switch chats when it's done, or stop it first.` }
  }
  if (live) closeLive(live)
  const { sessionId } = readChat(botId)
  if (sessionId) quietly(() => keepSession(botId, sessionId))
  const moved = chatId === null ? newChat(botId) : openChat(botId, chatId)
  if (chatId !== null && !moved) return { ok: false, status: 404, error: 'That chat no longer exists.' }
  if (moved) {
    publish(botId, { type: 'chat' })
    publish(botId, { type: 'status' })
  }
  return { ok: true }
}

// Claude Code keeps sessions per project folder, so a new folder starts a new conversation.
export async function changeFolder(botId: BotId): Promise<void> {
  await closeSession(botId)
  setSessionId(botId, null)
}

// Nothing it read in the old folder may reach an answer from the new one.
export async function changeDriveFolder(botId: BotId): Promise<void> {
  await closeSession(botId)
  forgetConversations(botId)
  save(botId, { kind: 'activity', id: newId(), botId, label: 'The Drive folder was set. Your next message starts fresh.', at: now() })
}

// Reopens the Claude Code session on the same conversation, so it picks up new
// code, prompt and settings: now if it is quiet, else after its turn.
export function restartSession(botId: BotId): void {
  const live = rt.sessions.get(botId)
  const label = !live
    ? 'Restarted. The next message opens a fresh session on the same conversation.'
    : isQuiet(live.state)
      ? 'Restarted the session. The conversation carries on.'
      : 'Will restart the session when this turn ends.'
  if (live) dispatch(live, { type: 'edited' })
  save(botId, { kind: 'activity', id: newId(), botId, label, at: now() })
}

// The appended prompt is fixed for a session's life, so a changed job, memory,
// folder or team reopens it: now if it is quiet, else after its turn.
export function markStale(botId: BotId): void {
  const live = rt.sessions.get(botId)
  if (live) dispatch(live, { type: 'edited' })
}

// The Chief's prompt and subagents describe the whole team.
export function markChiefStale(): void {
  for (const b of listBots()) if (b.builtin === 'chief') markStale(b.id)
}

export async function applyModel(botId: BotId, model: Model): Promise<void> {
  const live = rt.sessions.get(botId)
  if (!live) return
  live.model = null
  await live.query.setModel(model ?? undefined).catch(() => dispatch(live, { type: 'edited' }))
}
