import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { playbookFile, standardsFor, versionOf } from './brief'
import { holdFor, reviewerFor, TaskError } from './engine'
import { isRetired } from './employee'
import { billingOverride } from './env'
import { ANSWER_TOOL, runHeadless } from './headless'
import { parseCorrections } from './health'
import {
  applyEdits, compare, CORRECTION_ID, findRepeat, ProposalAnswer, PROPOSAL_SCHEMA, reasonWords, suggestionMarkdown, suggestPrompt, trialsLeft,
  versionScores, VERDICT_WORDS, type Suggestion, type Trial,
} from './improve'
import type { Criterion } from './runs'
import { hasDraft } from './graph'
import { getRun, getSuggestion, insertSuggestion, openSuggestions, runsOf, stepsOf, suggestionsOf, updateSuggestion } from './runStore'
import { entryOf } from './marketplace'
import { listPlaybooks, readOrEmpty } from './skill'
import { createItem, ensureFolder, getBot, holdSchedulerLock, listItems, updateItem } from './store'
import { tryTask } from './trial'
import type { Bot, BotId } from './types'
import { firstDraft } from './workflow'

// The slow loop: notices that a playbook keeps causing the same failure, and,
// when the user asks, writes an edit and tests it on past tasks. Every try is
// saved as it ends, so a restart goes on from there.

const PAST_TASKS = 60
const AT_ONCE = 2
const MAX_USD = 20
const WRITE_TIMEOUT_MS = 5 * 60 * 1000

const g = globalThis as typeof globalThis & { __willbotImproving?: Map<string, AbortController> }
const working: Map<string, AbortController> = (g.__willbotImproving ??= new Map())

const isDone = (s: Suggestion) => s.status !== 'writing' && s.status !== 'testing'

function pastTasks(botId: BotId) {
  return runsOf(botId, PAST_TASKS).filter((run) => run.employeeId === botId && run.brief.playbook && hasDraft(run.workflow))
    .map((run) => ({ run, steps: stepsOf(run.id), version: versionOf(run.brief) }))
}

function ask(botId: BotId, title: string, detail: string): string | null {
  try {
    return createItem(botId, { title: title.slice(0, 120), detail: detail.slice(0, 1000), status: 'needs_you' }).id
  } catch (e) {
    // The list can be full. The panel still shows it.
    console.error('will-bot: could not track a playbook suggestion', e)
    return null
  }
}

function closeItem(id: string | null): void {
  const item = id ? listItems().find((i) => i.id === id) : undefined
  if (item && item.status !== 'done' && item.status !== 'dropped') updateItem(item.id, { status: 'done' }, item.botId)
}

// Looks for repeats after a task or a correction. Free: it only counts.
export function noticeRepeats(botId: BotId): void {
  const bot = getBot(botId)
  if (!bot) return
  const tasks = pastTasks(botId)
  const corrections = parseCorrections(readOrEmpty(`${bot.folder}/corrections.md`))
  const earlier = suggestionsOf(botId)
  for (const playbook of listPlaybooks(bot)) {
    const version = versionOf(standardsFor(bot, playbook))
    const mine = earlier.filter((s) => s.playbook === playbook)
    // The user changed the playbook since, so this has to repeat again to count.
    for (const s of mine) if (s.status === 'found' && s.version !== version) dismissSuggestion(s.id)
    const open = mine.find((s) => s.status === 'found' && s.version === version)
    const seen = Math.max(0, ...mine.filter((s) => s !== open).map((s) => s.correctionsSeen))
    const repeat = findRepeat(tasks.filter((t) => t.run.brief.playbook?.file === playbook && t.version === version),
      corrections.filter((c) => c.playbook === playbook), seen, new Date())
    if (!repeat) continue
    if (open) {
      updateSuggestion(open.id, () => repeat)
      continue
    }
    // This version was already looked at, and nothing new came from the user.
    if (repeat.corrections.length === 0 && mine.some((s) => s.version === version)) continue
    insertSuggestion({
      id: randomUUID(), employeeId: botId, playbook, version, status: 'found', ...repeat, original: null, proposal: null, trials: [], verdict: null,
      file: null, error: null, costUsd: 0, createdAt: new Date().toISOString(),
      itemId: ask(botId, `${playbook} keeps causing the same problem`, `${reasonWords(repeat)}. Under Improvements in ${bot.name}'s details you can have a fix written and tested.`),
    })
  }
}

export function startSuggestion(id: string): void {
  const s = getSuggestion(id)
  const bot = s && getBot(s.employeeId)
  if (!s || !bot) throw new TaskError('There is no such suggestion.')
  if (isRetired(bot)) throw new TaskError(`${bot.name} is retired. Restore it first.`)
  if (s.status !== 'found' && s.status !== 'failed') throw new TaskError('This was already started.')
  if (!reviewerFor(bot.id)) throw new TaskError('Testing a fix needs the Reviewer. Hire it from the marketplace with the + button.')
  closeItem(s.itemId)
  updateSuggestion(id, () => ({ status: s.proposal ? 'testing' : 'writing', error: null, itemId: null }))
  pumpImprovements()
}

export function dismissSuggestion(id: string): void {
  const s = getSuggestion(id)
  if (!s) throw new TaskError('There is no such suggestion.')
  updateSuggestion(id, () => ({ status: 'dismissed', itemId: null }))
  working.get(id)?.abort()
  closeItem(s.itemId)
}

// The employee is about to be deleted.
export function stopImproving(botId: BotId): void {
  for (const s of suggestionsOf(botId)) working.get(s.id)?.abort()
}

export function pumpImprovements(): void {
  // One at a time: each is many drafts and reviews.
  if (working.size > 0 || !holdSchedulerLock()) return
  const next = openSuggestions().find((s) => !holdFor([s.employeeId, reviewerFor(s.employeeId)?.id ?? null]))
  if (!next) return
  const ctrl = new AbortController()
  working.set(next.id, ctrl)
  void improve(next.id, ctrl.signal)
    .catch((e: unknown) => {
      console.error(`will-bot: the suggestion ${next.id} broke`, e)
      fail(next.id, e instanceof Error ? e.message : String(e))
    })
    .finally(() => working.delete(next.id))
}

function fail(id: string, error: string): void {
  updateSuggestion(id, (s) => (isDone(s) ? {} : { status: 'failed', error }))
}

async function improve(id: string, signal: AbortSignal): Promise<void> {
  const s = getSuggestion(id)
  const author = s && getBot(s.employeeId)
  const reviewer = author && reviewerFor(author.id)
  if (!s || !author) return
  if (!reviewer) return fail(id, 'Testing a fix needs the Reviewer.')
  if (await billingOverride(author.folder)) return
  if (!s.proposal && !(await write(s, author, signal))) return

  const ready = getSuggestion(id)
  if (!ready?.proposal || ready.original === null || signal.aborted) return
  const edited = applyEdits(ready.original, ready.proposal.edits)
  if (!edited.ok) return fail(id, edited.problems.join(' '))
  if (readOrEmpty(playbookFile(author, ready.playbook)) !== ready.original) return fail(id, 'The playbook changed since the fix was written.')
  if (await test(ready, author, reviewer, edited.text, signal)) deliver(id, author)
}

// False when it stopped without a usable edit.
async function write(s: Suggestion, author: Bot, signal: AbortSignal): Promise<boolean> {
  const original = readOrEmpty(playbookFile(author, s.playbook))
  const wanted = new Set(s.reasons.map((r) => r.id))
  const criteria = standardsFor(author, s.playbook).criteria.filter((c) => wanted.has(c.id)).map((c) => c.text)
  const examples = s.evidence.flatMap((runId) => {
    const run = getRun(runId)
    if (!run) return []
    const first = firstDraft(run, stepsOf(runId))
    // It was judged on something that has since turned out to be unproven.
    if (!first?.complete) return []
    const failed = first.verdicts.filter((v) => !v.pass && wanted.has(v.id))
    return [{ goal: run.brief.goal, problems: failed.flatMap((v) => v.findings.map((f) => ({ title: v.title, quote: f.quote, problem: f.problem }))) }]
  })
  let problems: string[] = []
  for (let go = 0; go < 2; go++) {
    const out = await runHeadless(suggestPrompt(original, s, criteria, examples, problems), {
      model: author.model ?? undefined,
      maxTurns: 4,
      maxBudgetUsd: 2,
      settingSources: [],
      tools: [],
      strictMcpConfig: true,
      persistSession: false,
      outputFormat: { type: 'json_schema', schema: PROPOSAL_SCHEMA },
      canUseTool: async (name, input) => (name === ANSWER_TOOL ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'No tools.' }),
    }, { timeoutMs: WRITE_TIMEOUT_MS, signal })
    updateSuggestion(s.id, (now) => ({ costUsd: now.costUsd + out.costUsd }))
    // The plan limit: it stays open and goes on when the limit resets.
    if (signal.aborted || out.limited) return false
    if (out.error) {
      fail(s.id, out.error)
      return false
    }
    const answer = ProposalAnswer.safeParse(out.answer)
    const edited = answer.success ? applyEdits(original, answer.data.edits) : { ok: false as const, problems: ['The answer did not have the required shape.'] }
    if (answer.success && edited.ok) {
      updateSuggestion(s.id, (now) => (isDone(now) ? {} : { status: 'testing', original, proposal: { ...answer.data, changesCheck: edited.changesCheck } }))
      return true
    }
    problems = edited.ok ? [] : edited.problems
  }
  fail(s.id, `No usable edit was written. ${problems.join(' ')}`)
  return false
}

function correctionCriteria(s: Suggestion): Criterion[] {
  return s.corrections.map((c, i) => ({
    id: `${CORRECTION_ID}-${i + 1}`,
    title: 'Your correction',
    text: `About an earlier task the user said they wanted: ${JSON.stringify(c.wanted)}. The draft does this too. If it has nothing to do with this task, score 3.`,
  }))
}

// True when every try has run, or the money for them is used up.
async function test(s: Suggestion, author: Bot, reviewer: Bot, suggestedText: string, signal: AbortSignal): Promise<boolean> {
  const extra = correctionCriteria(s)
  const targets = s.reasons.length ? s.reasons : extra
  const todo = trialsLeft(s)
  let stopped = false
  const one = async ({ runId, version }: Pick<Trial, 'runId' | 'version'>) => {
    const past = getRun(runId)
    if (!past) return save({ runId, version, passed: null, failed: [], error: 'That task was deleted.', costUsd: 0 })
    const out = await tryTask(author, reviewer, past, stepsOf(runId), { signal, extra, playbookText: version === 'suggested' ? suggestedText : undefined })
    if (signal.aborted || out.limited) {
      stopped = true
      return
    }
    const verdicts = out.evaluation?.verdicts ?? []
    const failed = verdicts.filter((v) => !v.pass).map(({ id, title }) => ({ id, title }))
    // A draft that asked questions, or fell at a code check, never got as far as
    // showing the problem is fixed.
    const unjudged = targets.filter((t) => !verdicts.some((v) => v.id === t.id)).map(({ id, title }) => ({ id, title }))
    save({
      runId, version, costUsd: out.costUsd, error: out.asked.length ? 'It asked questions instead of writing.' : out.error,
      passed: out.error ? null : out.evaluation?.pass === true, failed: out.error ? [] : [...failed, ...unjudged],
    })
  }
  const save = (trial: Trial) => {
    const next = updateSuggestion(s.id, (now) => (isDone(now) ? {} : { trials: [...now.trials, trial], costUsd: now.costUsd + trial.costUsd }))
    if (!next || isDone(next) || next.costUsd >= MAX_USD) todo.length = 0
  }
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = todo.shift(); next && !stopped; next = todo.shift()) await one(next)
  }))
  const now = getSuggestion(s.id)
  if (stopped || !now || isDone(now)) return false
  // A try that broke is due once more.
  return trialsLeft(now).length === 0 || now.costUsd >= MAX_USD || test(now, author, reviewer, suggestedText, signal)
}

function howToUse(bot: Bot, playbook: string): string {
  return entryOf(bot)
    ? `This playbook comes with will-bot, and an update would undo an edit on this computer. To use the change, it has to go into marketplace/${bot.template} in the will-bot repo.`
    : `To use it, edit ${playbookFile(bot, playbook)} yourself.`
}

function deliver(id: string, author: Bot): void {
  const s = getSuggestion(id)
  if (!s || isDone(s)) return
  const { verdict } = compare(s)
  const done = { ...s, verdict }
  const dir = `${ensureFolder(author)}/suggestions`
  const file = `${dir}/${s.createdAt.slice(0, 10)}-${s.playbook.replace(/\.md$/, '')}-${s.id.slice(0, 4)}.md`
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, suggestionMarkdown(done, howToUse(author, s.playbook), (runId) => getRun(runId)?.brief.goal ?? 'a deleted task'))
  updateSuggestion(id, () => ({
    status: 'ready', verdict, file,
    itemId: ask(author.id, `Read the suggested change to ${s.playbook}`, `${VERDICT_WORDS[verdict]} It is under Improvements in ${author.name}'s details, and in ${file}`),
  }))
}

export function improvementsState(bot: Bot) {
  return { suggestions: suggestionsOf(bot.id).filter((s) => s.status !== 'dismissed'), scores: versionScores(pastTasks(bot.id)) }
}
export type ImprovementsState = ReturnType<typeof improvementsState>
