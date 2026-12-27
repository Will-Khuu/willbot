import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  addResult, finishRun, GRADE_SCHEMA, graderPrompt, isRouted, NO_PLAYBOOK_TEXT, openedPlaybooks, parseGrade,
  REPLY_MAX, startRun, testPrompt,
} from './evals'
import { ANSWER_TOOL, employeeOptions, runHeadless, type Outcome } from './headless'
import pkg from '../../package.json'
import { reviewerFor } from './engine'
import { entryOf } from './marketplace'
import { playbookReminder } from './pluginOptions'
import { getRun, stepsOf } from './runStore'
import { listPlaybooks, skillDir } from './skill'
import { ensureFolder, getBot, readEvals, readHandbook, updateEvals } from './store'
import { tryTask } from './trial'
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

// The employee's real system prompt and settings, with only read tools, so
// nothing is sent, written or contacted.
async function attempt(bot: Bot, test: EvalTest): Promise<Outcome> {
  const out = await runHeadless(testPrompt(test.input), {
    ...employeeOptions(bot, ensureFolder(bot)),
    maxTurns: 10,
    // tools takes every other built-in tool away, so an allow rule in the
    // user's settings cannot let Write or Bash through canUseTool.
    tools: READ_ONLY_TOOLS,
    allowedTools: READ_ONLY_TOOLS,
    hooks: playbookReminder(bot),
    canUseTool: async () => ({ behavior: 'deny', message: 'Training test: read-only' }),
  }, { timeoutMs: TEST_TIMEOUT_MS })
  return { ...out, reply: out.reply.slice(0, REPLY_MAX), error: out.error ?? (out.reply ? null : 'The employee gave no reply.') }
}

// One small Haiku call, like classify.ts, with turns to retry a bad answer.
async function grade(bot: Bot, test: EvalTest, reply: string): Promise<{ grade: Grade | null; costUsd: number }> {
  const out = await runHeadless(
    graderPrompt({ input: test.input, lookFor: test.lookFor, rules: standingRules(bot), playbookText: playbookText(bot, test.expectPlaybook), reply }),
    {
      model: 'haiku',
      maxTurns: 3,
      settingSources: [],
      tools: [],
      strictMcpConfig: true,
      persistSession: false,
      outputFormat: { type: 'json_schema', schema: GRADE_SCHEMA },
      canUseTool: async (toolName, input) =>
        toolName === ANSWER_TOOL ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'No tools.' },
    },
    { timeoutMs: TEST_TIMEOUT_MS },
  )
  return { grade: out.error ? null : parseGrade(out.answer), costUsd: out.costUsd }
}

// Does a past tracked task again and has the Reviewer judge the draft.
async function runTaskTest(bot: Bot, test: EvalTest, runId: string): Promise<EvalResult> {
  const result = (over: Partial<EvalResult>): EvalResult => ({
    testId: test.id, kind: 'task', input: test.input, expectPlaybook: test.expectPlaybook, opened: [], routed: true, grade: null, pass: false, reply: '', tokens: null, costUsd: 0, error: null, ...over,
  })
  const run = getRun(runId)
  const reviewer = reviewerFor(bot.id)
  if (!run) return result({ error: 'The task this test repeats was deleted.' })
  if (!reviewer) return result({ error: 'Task tests need the Reviewer. Hire it from the marketplace.' })
  const extra = test.lookFor ? [{ id: 'you-asked-for', title: 'What you asked for', text: test.lookFor }] : []
  const out = await tryTask(bot, reviewer, run, stepsOf(runId), { extra })
  const failed = out.evaluation?.verdicts.filter((v) => !v.pass) ?? []
  const pass = out.evaluation?.pass === true
  const reason = out.asked.length ? `Asked instead of writing: ${out.asked.join(' ')}` : pass ? 'The draft passed every check.' : failed.map((v) => `${v.title}: ${v.findings[0]?.problem ?? v.evidence}`).join(' ')
  return result({ pass, grade: out.error ? null : { pass, reason: reason.slice(0, 500) }, reply: out.draft.slice(0, REPLY_MAX), tokens: out.tokens, costUsd: out.costUsd, error: out.error })
}

async function runTest(bot: Bot, test: EvalTest): Promise<EvalResult> {
  if (test.runId) return runTaskTest(bot, test, test.runId)
  const a = await attempt(bot, test)
  const opened = openedPlaybooks(a.toolUses)
  const routed = isRouted(test.expectPlaybook, opened)
  const graded = a.error ? { grade: null, costUsd: 0 } : await grade(bot, test, a.reply)
  return {
    testId: test.id,
    kind: 'routing',
    input: test.input,
    expectPlaybook: test.expectPlaybook,
    opened,
    routed,
    grade: graded.grade,
    pass: routed && graded.grade?.pass === true,
    reply: a.reply,
    tokens: null,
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
