import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { query, type Options, type Query } from '@anthropic-ai/claude-agent-sdk'
import { employeeBlock } from './agent'
import { sdkEnv } from './env'
import {
  addResult, finishRun, GRADE_SCHEMA, graderPrompt, isRouted, NO_PLAYBOOK_TEXT, openedPlaybooks, parseGrade,
  REPLY_MAX, startRun, testPrompt, type ToolUse,
} from './evals'
import pkg from '../../package.json'
import { entryOf } from './marketplace'
import { playbookReminder, sessionPlugins } from './pluginOptions'
import { noteRateLimit } from './runtime'
import { listPlaybooks, skillDir } from './skill'
import { ensureFolder, getBot, readEvals, readHandbook, updateEvals } from './store'
import type { Bot, BotId, EvalResult, EvalTest, Grade } from './types'

const TEST_TIMEOUT_MS = 3 * 60 * 1000
const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep', 'Skill']

const g = globalThis as typeof globalThis & { __willbotEvalRuns?: Set<BotId> }
const running: Set<BotId> = (g.__willbotEvalRuns ??= new Set())

export function isRunning(botId: BotId): boolean {
  return running.has(botId)
}

function playbooksVersion(bot: Bot): string | null {
  // Plugin playbooks change with will-bot, and a release folder has no git history.
  if (entryOf(bot)) return `will-bot ${pkg.version}`
  try {
    return execFileSync('git', ['-C', skillDir(bot), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim() || null
  } catch {
    return null
  }
}

function playbookText(bot: Bot, name: string | null): string {
  if (name === null) return NO_PLAYBOOK_TEXT
  try {
    return fs.readFileSync(`${skillDir(bot)}/playbooks/${name}`, 'utf8')
  } catch {
    return `(${name} could not be read)`
  }
}

// What the employee follows besides the playbook: the handbook's method and the skill's own rules.
function standingRules(bot: Bot): string {
  let skill = '(no SKILL.md)'
  try {
    skill = fs.readFileSync(`${skillDir(bot)}/SKILL.md`, 'utf8')
  } catch {}
  return `${readHandbook().howWeWork}\n\n${skill}`
}

type Attempt = { toolUses: ToolUse[]; reply: string; costUsd: number; error: string | null }

// The employee's real system prompt and settings, with only read tools, so
// nothing is sent, written or contacted.
async function attempt(bot: Bot, test: EvalTest): Promise<Attempt> {
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), TEST_TIMEOUT_MS)
  const out: Attempt = { toolUses: [], reply: '', costUsd: 0, error: null }
  let q: Query | null = null
  try {
    const options: Options = {
      systemPrompt: { type: 'preset', preset: 'claude_code', append: employeeBlock(bot, { canRemember: false }), snapshot: false },
      settingSources: ['user', 'project', 'local'],
      cwd: ensureFolder(bot),
      model: bot.model ?? undefined,
      persistSession: false,
      maxTurns: 10,
      // tools takes every other built-in tool away, so an allow rule in the
      // user's settings cannot let Write or Bash through canUseTool.
      tools: READ_ONLY_TOOLS,
      allowedTools: READ_ONLY_TOOLS,
      mcpServers: {},
      hooks: playbookReminder(bot),
      plugins: sessionPlugins(bot).plugins.map((p) => ({ ...p, skipMcpDiscovery: true })),
      strictMcpConfig: true,
      canUseTool: async () => ({ behavior: 'deny', message: 'Training test: read-only' }),
      abortController,
      env: sdkEnv(),
    }
    q = query({ prompt: testPrompt(test.input), options })
    for await (const msg of q) {
      if (msg.type === 'rate_limit_event') noteRateLimit(msg.rate_limit_info)
      if (msg.type === 'assistant') {
        for (const block of msg.message.content) {
          if (block.type === 'tool_use') out.toolUses.push({ name: block.name, input: block.input })
        }
      }
      if (msg.type === 'result') {
        out.costUsd = msg.total_cost_usd
        if (msg.subtype === 'success') out.reply = msg.result.slice(0, REPLY_MAX)
        else out.error = `The employee stopped early (${msg.subtype}).`
      }
    }
    if (!out.reply && !out.error) out.error = 'The employee gave no reply.'
  } catch (e) {
    out.error = abortController.signal.aborted ? 'Timed out after 3 minutes.' : `The test failed: ${(e as Error).message}`
  } finally {
    clearTimeout(timer)
    q?.close()
  }
  return out
}

// One small Haiku call, like classify.ts, with turns to retry a bad answer.
async function grade(bot: Bot, test: EvalTest, reply: string): Promise<{ grade: Grade | null; costUsd: number }> {
  const q = query({
    prompt: graderPrompt({ input: test.input, lookFor: test.lookFor, rules: standingRules(bot), playbookText: playbookText(bot, test.expectPlaybook), reply }),
    options: {
      model: 'haiku',
      maxTurns: 3,
      settingSources: [],
      tools: [],
      strictMcpConfig: true,
      persistSession: false,
      outputFormat: { type: 'json_schema', schema: GRADE_SCHEMA },
      canUseTool: async (toolName, input) =>
        toolName === 'StructuredOutput' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'No tools.' },
      env: sdkEnv(),
    },
  })
  try {
    for await (const msg of q) {
      if (msg.type === 'result') {
        return { grade: msg.subtype === 'success' ? parseGrade(msg.structured_output) : null, costUsd: msg.total_cost_usd }
      }
    }
    return { grade: null, costUsd: 0 }
  } catch {
    return { grade: null, costUsd: 0 }
  } finally {
    q.close()
  }
}

async function runTest(bot: Bot, test: EvalTest): Promise<EvalResult> {
  const a = await attempt(bot, test)
  const opened = openedPlaybooks(a.toolUses)
  const routed = isRouted(test.expectPlaybook, opened)
  const graded = a.error ? { grade: null, costUsd: 0 } : await grade(bot, test, a.reply)
  return {
    testId: test.id,
    input: test.input,
    expectPlaybook: test.expectPlaybook,
    opened,
    routed,
    grade: graded.grade,
    pass: routed && graded.grade?.pass === true,
    reply: a.reply,
    costUsd: a.costUsd + graded.costUsd,
    error: a.error,
  }
}

// Runs every saved test one at a time, saving after each so the panel can poll.
// Resolves when the run is done; refuses a second run for the same employee.
export async function runEvals(botId: BotId): Promise<void> {
  const bot = getBot(botId)
  if (!bot) throw new Error('No such bot.')
  if (running.has(botId)) throw new Error('Tests are already running.')
  running.add(botId)
  const runId = randomUUID()
  try {
    const { tests } = updateEvals(botId, (file) =>
      startRun(file, { id: runId, startedAt: new Date().toISOString(), model: bot.model, playbooksVersion: playbooksVersion(bot) }),
    )
    for (const test of tests) {
      const result = await runTest(bot, test)
      // Deleting the employee mid-run removed its tests; don't write them back.
      if (!getBot(botId)) return
      updateEvals(botId, (file) => addResult(file, runId, result))
    }
  } finally {
    try {
      if (getBot(botId)) updateEvals(botId, (file) => finishRun(file, runId, new Date()))
    } catch (e) {
      console.error(`will-bot: failed to finish the test run for ${botId}`, e)
    }
    running.delete(botId)
  }
}

export function evalsState(bot: Bot) {
  return { ...readEvals(bot.id), running: isRunning(bot.id), playbooks: listPlaybooks(bot) }
}
