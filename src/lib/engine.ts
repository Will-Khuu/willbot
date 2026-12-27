import { randomUUID } from 'node:crypto'
import { deliver, deliverableProblem, freezeSources, readArtifact, removeRunFiles } from './artifacts'
import { save, sendMessage } from './agent'
import { draftModel, standardsFor } from './brief'
import { checkDraft } from './checks'
import { classify } from './classify'
import { billingOverride } from './env'
import { noticeRepeats, pumpImprovements } from './improver'
import { candidate, REVIEWER_TEMPLATE, takesTasks } from './routing'
import {
  DEFAULT_BUDGET_USD, DEFAULT_MAX_ATTEMPTS, isOver, REASON_WORDS, NO_TOKENS, spent, tokensOf,
  type Brief, type ContextPiece, type HelpResult, type HumanDecision, type NodeId, type Reason, type Run, type Step,
} from './runs'
import {
  addEvent, childOf, childrenOf, deleteRuns, endStep, getRun, insertRun, openRuns, runsOf, startStep, stepsOf, unreportedRuns, updateRun,
} from './runStore'
import { currentUsage, publish, rt } from './runtime'
import { listPlaybooks, playbooksForRouter } from './skill'
import { currentNotes, sortNotes } from './taskContext'
import { runDraft, runReview, type Helping, type StepDone, type StepWatch } from './step'
import { createItem, getBot, holdSchedulerLock, listBots, listItems, updateItem } from './store'
import type { Bot, BotId } from './types'
import { limitBlocks } from './usage'
import { helpOf, latestArtifact, latestEvaluation, MAX_HELP, nextAction, openQuestions, refuseDelegation, withHelp, type Action } from './workflow'

// Carries out what workflow.ts decides, and saves each move before the next.
// Only the process that holds the scheduler lock works on tasks.

const MAX_WORKING = 2
const LIMIT_RETRY_MS = 5 * 60 * 1000
// How often an employee may answer for the user before the user must do it in the panel.
const MAX_EMPLOYEE_ANSWERS = 2

// Something the caller did wrong, in words it can act on.
export class TaskError extends Error {}

type Engine = { working: Map<string, AbortController>; reporting: Set<string> }
// Next dev re-evaluates modules on HMR; tasks under way must survive it.
const g = globalThis as typeof globalThis & { __willbotEngine?: Engine }
const engine: Engine = (g.__willbotEngine ??= { working: new Map(), reporting: new Set() })

const now = () => new Date().toISOString()
const short = (text: string, max = 100) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export type NewTask = {
  requesterId: BotId | null
  employeeId: BotId
  goal: string
  details?: string
  deliverable: string
  sources?: string[]
  // A playbook file; null for none; left out, will-bot picks one.
  playbook?: string | null
  parentRunId?: string | null
  // The parent's step that asked for this.
  parentStepId?: string | null
  // Why will-bot picked this employee, when nobody was named.
  routed?: string
  review?: boolean
  maxAttempts?: number
  budgetUsd?: number
}

export function reviewerFor(employeeId: BotId): Bot | null {
  return listBots().find((b) => b.template === REVIEWER_TEMPLATE && b.id !== employeeId) ?? null
}

// Everyone waiting on a run, from whoever asked first.
function chainOf(run: Run): BotId[] {
  const parent = run.parentRunId ? getRun(run.parentRunId) : null
  return [...(parent ? chainOf(parent) : run.requesterId ? [run.requesterId] : []), run.employeeId]
}

// Who the user talks to about a run: whoever asked for the whole task, because
// an employee in the middle of its own step can't answer or be told.
export function contactFor(run: Run): BotId | null {
  const parent = run.parentRunId ? getRun(run.parentRunId) : null
  return parent ? contactFor(parent) : run.requesterId
}

async function pickPlaybook(bot: Bot, task: NewTask): Promise<string | null> {
  const files = listPlaybooks(bot)
  if (task.playbook === null || files.length === 0) return null
  if (task.playbook !== undefined) {
    if (!files.includes(task.playbook)) throw new TaskError(`${bot.name} has no playbook ${JSON.stringify(task.playbook)}. It has: ${files.join(', ')}.`)
    return task.playbook
  }
  const found = await classify('', `${task.goal}\n\n${task.details ?? ''}`, playbooksForRouter(bot), null, new AbortController().signal)
  return found?.playbook ?? null
}

export async function startTask(task: NewTask): Promise<Run> {
  const bot = getBot(task.employeeId)
  if (!bot) throw new TaskError('There is no employee with that id.')
  if (!takesTasks(bot)) throw new TaskError(`${bot.name} doesn't take tasks like this.`)
  if (bot.paused) throw new TaskError(`${bot.name} is paused: the user took over.`)
  const parent = task.parentRunId ? getRun(task.parentRunId) : null
  const refused = refuseDelegation(parent ? chainOf(parent) : task.requesterId ? [task.requesterId] : [], bot.id)
  if (refused) throw new TaskError(refused)
  const problem = deliverableProblem(task.deliverable)
  if (problem) throw new TaskError(problem)
  const reviewer = task.review === false ? null : reviewerFor(bot.id)
  if (task.review !== false && !reviewer) throw new TaskError('Tracked tasks need the Reviewer. Ask the user to hire it from the marketplace with the + button, then assign the task again.')
  const playbook = await pickPlaybook(bot, task)

  const standards = standardsFor(bot, playbook)
  const { notes, costUsd } = await sortNotes({ goal: task.goal, details: task.details ?? '', playbook: standards.playbook }, currentNotes(bot, reviewer))

  const id = randomUUID()
  let brief: Brief
  try {
    brief = {
      goal: task.goal, details: task.details ?? '', deliverable: task.deliverable, sources: freezeSources(id, task.sources ?? []),
      ...standards, criteria: task.review === false ? [] : standards.criteria, notes,
    }
  } catch (e) {
    removeRunFiles(id)
    throw new TaskError((e as Error).message)
  }
  const at = now()
  const run: Run = {
    id, taskId: parent?.taskId ?? id, parentRunId: parent?.id ?? null, parentStepId: task.parentStepId ?? null, requesterId: task.requesterId, employeeId: bot.id, reviewerId: reviewer?.id ?? null,
    status: 'queued', reason: null, brief, maxAttempts: task.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, budgetUsd: task.budgetUsd ?? DEFAULT_BUDGET_USD,
    deliveredPath: null, reported: null, itemId: null, createdAt: at, updatedAt: at,
  }
  insertRun(run)
  if (task.routed !== undefined) addEvent(id, { type: 'routed', data: { to: bot.id, reason: task.routed } })
  if (notes.length) addEvent(id, { type: 'notes_sorted', data: { kept: notes.filter((n) => n.keep).length, leftOut: notes.filter((n) => !n.keep).length, costUsd } })
  note(bot.id, `Got a task${nameOf(run.requesterId, ' from ')}: ${short(run.brief.goal)}`)
  pump()
  return run
}

function nameOf(id: BotId | null, before = ''): string {
  const name = id ? getBot(id)?.name : undefined
  return name ? `${before}${name}` : ''
}

function note(botId: BotId, label: string): void {
  if (getBot(botId)) save(botId, { kind: 'activity', id: randomUUID(), botId, label, at: now() })
}

export function holdFor(ids: readonly (BotId | null)[]): string | null {
  const paused = ids.map((id) => id && getBot(id)).find((b) => b && b.paused)
  if (paused) return `${paused.name} is paused.`
  return limitBlocks(currentUsage(), Date.now() / 1000) ? 'The plan limit is reached.' : null
}

// Why a run can't move right now, though nothing is wrong with it.
function heldBy(run: Run): string | null {
  const held = holdFor([run.employeeId, run.reviewerId])
  if (held) return held
  const last = stepsOf(run.id).at(-1)
  if (last?.status === 'deferred' && Date.now() - Date.parse(last.endedAt ?? last.startedAt) < LIMIT_RETRY_MS) return 'The plan limit is reached.'
  return null
}

// Starts whatever can run. Safe to call at any time and any number of times.
export function pump(): void {
  if (!holdSchedulerLock()) return
  for (const run of openRuns()) {
    if (engine.working.has(run.id)) continue
    if (run.status === 'waiting_child' && childrenOf(run.id).some((c) => !isOver(c.status))) continue
    // Nobody is working on it, so a step still marked running died with the last process.
    for (const step of stepsOf(run.id)) if (step.status === 'running') endStep(step.id, { status: 'interrupted', error: 'will-bot stopped during this step.' })
    if (engine.working.size >= MAX_WORKING || heldBy(run)) continue
    void work(run.id)
  }
  for (const run of unreportedRuns()) void report(run)
  pumpImprovements()
}

async function work(runId: string): Promise<void> {
  const ctrl = new AbortController()
  engine.working.set(runId, ctrl)
  let moved = false
  try {
    while (await advance(runId, ctrl)) moved = true
    if (moved) learnFrom(runId)
  } catch (e) {
    console.error(`will-bot: the task ${runId} broke`, e)
    const run = getRun(runId)
    if (run && !isOver(run.status)) {
      updateRun(runId, { status: 'failed', reason: 'fatal_error' }, { type: 'error', data: { error: e instanceof Error ? e.message : String(e) } })
      moved = true
    }
  } finally {
    engine.working.delete(runId)
  }
  // Only after progress: a run that is held would otherwise start itself again at once.
  if (moved) pump()
}

// A problem in counting past failures must not touch the task itself.
function learnFrom(runId: string): void {
  try {
    const run = getRun(runId)
    if (run) noticeRepeats(run.employeeId)
  } catch (e) {
    console.error('will-bot: could not look for repeated failures', e)
  }
}

// Does the next thing for a run. False when it is finished, waiting or held.
async function advance(runId: string, ctrl: AbortController): Promise<boolean> {
  const run = getRun(runId)
  if (!run || isOver(run.status) || run.status === 'waiting_human') return false
  const steps = stepsOf(runId)
  const action = nextAction(run, steps)
  switch (action.do) {
    case 'finish':
      finish(run, steps, action.status, action.reason)
      return true
    case 'ask':
      askHuman(run, steps, action.reason)
      return true
    case 'check': {
      const step = startStep(newStep(run, 'check', action.attempt, null))
      const text = action.artifact ? readArtifact(action.artifact) : null
      endStep(step.id, { status: 'done', result: { kind: 'evaluation', evaluation: checkDraft(text, run.brief.deliverable, run.brief.rules) } })
      return true
    }
    case 'delegate':
      return delegate(run, steps, action)
    case 'draft':
    case 'review':
      return modelStep(run, steps, action, ctrl)
  }
}

const newStep = (run: Run, node: NodeId, attempt: number, employeeId: BotId | null, model: string | null = null): Omit<Step, 'id' | 'startedAt'> => ({
  runId: run.id, node, attempt, status: 'running', employeeId, model, context: [], result: null, error: null, sessionId: null,
  costUsd: 0, tokens: NO_TOKENS, endedAt: null,
})

// Why a model can't be called for this run now, after putting it back in line.
async function blocked(run: Run, folder: string): Promise<boolean> {
  const held = heldBy(run)
  const billing = held ? null : await billingOverride(folder)
  const why = held ?? (billing && `${billing} is set, so usage would be billed to the API, not the plan.`)
  if (why && run.status !== 'queued') updateRun(run.id, { status: 'queued' }, { type: 'held', data: { why } })
  return Boolean(why)
}

const budgetLeft = (run: Run, steps: readonly Step[]) =>
  Math.max(run.budgetUsd * (1 + steps.filter((s) => s.result?.kind === 'human' && s.result.decision === 'revise').length) - spent(steps), 0.01)

// Has another employee make a piece of this run, then hands on what came of it,
// good or bad. Which child belongs to the step is on record, so a restart never
// starts a second one.
async function delegate(run: Run, steps: Step[], { attempt, stepId, request }: Extract<Action, { do: 'delegate' }>): Promise<boolean> {
  const child = childOf(stepId)
  if (child && !isOver(child.status)) {
    if (run.status !== 'waiting_child') updateRun(run.id, { status: 'waiting_child' }, { type: 'waiting_child', data: { child: child.id } })
    return false
  }
  if (child) {
    const childSteps = stepsOf(child.id)
    return recordHelp(run, attempt, child.employeeId, helpFrom(child, childSteps), childSteps)
  }
  const author = getBot(run.employeeId)
  if (author && (await blocked(run, author.folder))) return false
  try {
    const notes = userNotes(steps).map((n) => `The user added: ${n}`)
    const started = await startTask({
      requesterId: run.employeeId, employeeId: request.to, goal: request.goal, details: [request.details, ...notes].join('\n\n'), deliverable: request.deliverable,
      sources: withHelp(run, helpOf(steps)).brief.sources.map((s) => s.path), parentRunId: run.id, parentStepId: stepId,
      review: run.brief.criteria.length > 0, budgetUsd: Math.min(budgetLeft(run, steps), DEFAULT_BUDGET_USD),
    })
    // Cancelled while its child was being set up.
    const now = getRun(run.id)
    if (!now || isOver(now.status)) {
      cancelRun(started.id)
      return false
    }
    return true
  } catch (e) {
    if (!(e instanceof TaskError)) throw e
    const now = getRun(run.id)
    if (!now || isOver(now.status)) return false
    return recordHelp(run, attempt, null, { runId: null, employee: getBot(request.to)?.name ?? request.to, goal: request.goal, status: 'refused', artifact: null, text: e.message }, [])
  }
}

// The child's cost counts for the run that asked, so its budget covers both.
function recordHelp(run: Run, attempt: number, employeeId: BotId | null, help: HelpResult, childSteps: readonly Step[]): boolean {
  const step = startStep(newStep(run, 'child', attempt, employeeId))
  endStep(step.id, { status: 'done', result: { kind: 'child', help }, costUsd: spent(childSteps), tokens: tokensOf(childSteps) })
  return true
}

function helpFrom(child: Run, steps: readonly Step[]): HelpResult {
  const artifact = child.status === 'succeeded' ? latestArtifact(steps) : null
  const error = child.status === 'failed' ? steps.findLast((s) => s.error)?.error : null
  return {
    runId: child.id, employee: getBot(child.employeeId)?.name ?? 'A deleted employee', goal: child.brief.goal,
    status: artifact ? 'succeeded' : child.status === 'cancelled' ? 'cancelled' : 'failed',
    artifact, text: [REASON_WORDS[child.reason ?? 'fatal_error'], error && `Last error: ${error}`].filter(Boolean).join(' '),
  }
}

// Whom a draft may ask for a piece of its work: employees trained for some kind
// of document, and never anyone already waiting on this task. The others live off
// the web or commands, which no task has, so naming them only distracts.
function helpersFor(run: Run, steps: readonly Step[]): Helping['team'] {
  if (steps.filter((s) => s.result?.kind === 'help').length >= MAX_HELP) return []
  const chain = chainOf(run)
  return listBots().filter((b) => takesTasks(b) && !b.paused && refuseDelegation(chain, b.id) === null).map(candidate).filter((c) => c.does.length > 0)
}

async function modelStep(run: Run, steps: Step[], action: Extract<Action, { do: 'draft' | 'review' }>, ctrl: AbortController): Promise<boolean> {
  const author = getBot(run.employeeId)
  const worker = action.do === 'draft' ? author : run.reviewerId ? getBot(run.reviewerId) : null
  if (!author || !worker) {
    updateRun(run.id, { status: 'failed', reason: 'fatal_error' }, { type: 'error', data: { error: 'The employee was deleted.' } })
    return true
  }
  if (await blocked(run, worker.folder)) return false
  // Cancelled during the check above.
  if (ctrl.signal.aborted) return false

  const model = action.do === 'draft' ? draftModel(worker, run.brief.playbook?.file ?? null) : (worker.model ?? undefined)
  const step = startStep(newStep(run, action.do, action.attempt, worker.id, model ?? null))
  rt.tasks.set(worker.id, run.requesterId)
  publish(worker.id, { type: 'status' })
  let context: ContextPiece[] = []
  const help = helpOf(steps)
  const helped = withHelp(run, help)
  const watch: StepWatch = {
    signal: ctrl.signal,
    budgetUsd: budgetLeft(run, steps),
    onTool: (tool) => addEvent(run.id, { stepId: step.id, type: 'tool', data: { ...tool } }),
    onContext: (pieces) => (context = pieces),
  }
  let out: StepDone
  try {
    out = action.do === 'draft'
      ? await runDraft(helped, step.id, worker, model, action, watch, { help, team: helpersFor(run, steps) })
      : await runReview(helped, worker, author, userNotes(steps), action, watch)
  } catch (e) {
    out = { result: null, costUsd: 0, tokens: NO_TOKENS, model: null, sessionId: null, error: (e as Error).message, limited: false, overBudget: false }
  } finally {
    rt.tasks.delete(worker.id)
    publish(worker.id, { type: 'status' })
  }
  endStep(step.id, {
    status: !out.error ? 'done' : ctrl.signal.aborted ? 'cancelled' : out.limited ? 'deferred' : 'error',
    result: out.result, error: out.error, sessionId: out.sessionId, model: out.model ?? model ?? null, tokens: out.tokens, context,
    // Claude Code can stop just short of the budget; count it as used so the run asks instead of trying again.
    costUsd: out.overBudget ? Math.max(out.costUsd, watch.budgetUsd) : out.costUsd,
  })
  return !out.limited
}

function userNotes(steps: readonly Step[]): string[] {
  return steps.flatMap((s) => (s.result?.kind === 'human' && s.result.note ? [s.result.note] : []))
}

function finish(run: Run, steps: Step[], status: 'succeeded' | 'failed' | 'cancelled', reason: Reason): void {
  const artifact = latestArtifact(steps)
  const bot = getBot(run.employeeId)
  const deliveredPath = status === 'succeeded' && artifact && bot ? deliver(artifact, bot.folder) : null
  updateRun(run.id, { status, reason, deliveredPath }, { type: 'finished', data: { status, reason, deliveredPath } })
  note(run.employeeId, `${status === 'succeeded' ? 'Finished' : status === 'failed' ? "Couldn't finish" : 'Stopped'} the task: ${short(run.brief.goal)}`)
}

function askHuman(run: Run, steps: Step[], reason: Reason): void {
  const questions = openQuestions(steps)
  const contact = contactFor(run)
  let itemId: string | null = null
  if (contact && getBot(contact)) {
    try {
      itemId = createItem(contact, {
        title: short(`${reason === 'missing_information' ? 'Answer questions about' : 'Decide on'}: ${run.brief.goal}`, 120),
        detail: short([REASON_WORDS[reason], ...questions].join(' '), 1000),
        status: 'needs_you',
      }).id
    } catch (e) {
      // The list can be full. The chat message and the task panel still say it.
      console.error('will-bot: could not track a task that needs the user', e)
    }
  }
  updateRun(run.id, { status: 'waiting_human', reason, itemId }, { type: 'asked', data: { reason, questions } })
}

function closeItem(run: Run): void {
  const item = run.itemId ? listItems().find((i) => i.id === run.itemId) : undefined
  if (!item || item.status === 'done' || item.status === 'dropped') return
  try {
    updateItem(item.id, { status: 'done' }, 'user')
  } catch (e) {
    console.error('will-bot: could not close a task item', e)
  }
}

export function decideRun(id: string, decision: HumanDecision, noteText: string, by: 'user' | 'employee'): Run {
  const run = getRun(id)
  if (!run) throw new TaskError('There is no such task.')
  if (decision === 'cancel') return cancelRun(id)
  if (run.status !== 'waiting_human') throw new TaskError('This task is not waiting for an answer.')
  const steps = stepsOf(id)
  const text = noteText.trim()
  if (decision === 'accept') {
    if (by !== 'user') throw new TaskError('Only the user can accept a draft that did not pass. They do it in the Tasks list in the details panel.')
    if (!latestArtifact(steps)) throw new TaskError('There is no draft to accept.')
  }
  if (decision === 'revise' && !text && run.reason === 'missing_information') throw new TaskError('Answer the questions first.')
  const answered = steps.filter((s) => s.result?.kind === 'human' && s.result.by === 'employee').length
  if (by === 'employee' && answered >= MAX_EMPLOYEE_ANSWERS) throw new TaskError('This task was already answered twice from chat. The user can go on with it in the Tasks list in the details panel.')
  closeItem(run)
  const step = startStep(newStep(run, 'human', steps.findLast((s) => s.status === 'done')?.attempt ?? 1, null))
  endStep(step.id, { status: 'done', result: { kind: 'human', decision, note: text, by } })
  pump()
  return getRun(id)!
}

export function cancelRun(id: string): Run {
  const run = getRun(id)
  if (!run) throw new TaskError('There is no such task.')
  if (isOver(run.status)) return run
  for (const step of stepsOf(id)) if (step.status === 'running') endStep(step.id, { status: 'cancelled', error: 'The task was cancelled.' })
  // The user did this, so nobody needs telling.
  const next = updateRun(id, { status: 'cancelled', reason: 'cancelled', reported: 'cancelled' }, { type: 'finished', data: { status: 'cancelled' } })
  engine.working.get(id)?.abort()
  closeItem(run)
  for (const child of childrenOf(id)) cancelRun(child.id)
  note(run.employeeId, `Stopped the task: ${short(run.brief.goal)}`)
  // Whoever asked for this goes on without it.
  if (run.parentRunId) pump()
  return next
}

// An employee is about to be deleted. Its tasks and their files go with it.
export function forgetRuns(botId: BotId): void {
  for (const run of runsOf(botId, 10_000)) if (!isOver(run.status)) cancelRun(run.id)
  for (const id of deleteRuns(botId)) removeRunFiles(id)
}

export function resultText(run: Run, steps: readonly Step[]): string {
  const name = getBot(run.employeeId)?.name ?? 'The employee'
  const drafts = new Set(steps.filter((s) => s.result?.kind === 'draft').map((s) => s.attempt)).size
  const head = `${name}'s task: ${run.brief.goal}`
  const times = drafts === 0 ? 'before a first draft' : `after ${drafts} ${drafts === 1 ? 'draft' : 'drafts'}`
  if (run.status === 'succeeded') return `${head}\n\nDone ${times}. ${REASON_WORDS[run.reason ?? 'passed']}\n\nFile: ${run.deliveredPath}`
  if (run.status === 'failed') {
    const error = steps.findLast((s) => s.error)?.error
    return `${head}\n\nFailed ${times}. ${REASON_WORDS[run.reason ?? 'fatal_error']}${error ? `\n\nLast error: ${error}` : ''}`
  }
  const questions = openQuestions(steps)
  const problems = (latestEvaluation(steps)?.verdicts ?? []).filter((v) => !v.pass)
  const artifact = latestArtifact(steps)
  return [
    `${head}\n\nNeeds you ${times}. ${REASON_WORDS[run.reason ?? 'max_attempts']}`,
    ...(questions.length ? [questions.map((q) => `- ${q}`).join('\n')] : problems.length ? [problems.map((v) => `- ${v.title}: ${v.findings[0]?.problem ?? v.evidence}`).join('\n')] : []),
    ...(artifact ? [`Last draft: ${artifact.path}`] : []),
  ].join('\n\n')
}

const NEXT: Partial<Record<Run['status'], string>> = {
  succeeded: 'Read the file, then give the user the result in a few lines: what it is, where it is, and any [CONFIRM] items left in it. Do not rewrite it or assign it again. If the user then says it is wrong, call log_correction with this task id.',
  failed: 'Tell the user what failed. Do not assign it again unless they ask.',
  waiting_human: 'Tell the user what is needed. When they answer in chat, pass their words on with answer_task. Never answer for them.',
}

// Tells whoever assigned the task how it ended. The engine does this itself, so
// a result never depends on an employee remembering to reply.
async function report(run: Run): Promise<void> {
  if (engine.reporting.has(run.id)) return
  engine.reporting.add(run.id)
  try {
    // The run that asked for a child reads its outcome from the records. Only a question needs a person.
    const to = run.parentRunId && isOver(run.status) ? null : contactFor(run)
    const requester = to ? getBot(to) : null
    if (requester) {
      if (requester.paused || limitBlocks(currentUsage(), Date.now() / 1000) || (await billingOverride(requester.folder))) return
      const text = resultText(run, stepsOf(run.id))
      sendMessage(requester, text, [], null, { from: run.employeeId, task: { id: run.id, next: NEXT[run.status] ?? '' } })
    }
    updateRun(run.id, { reported: run.status }, { type: 'reported', data: { to, status: run.status } })
  } catch (e) {
    console.error(`will-bot: could not report the task ${run.id}`, e)
  } finally {
    engine.reporting.delete(run.id)
  }
}
