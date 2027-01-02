import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { combineDraft, deliver, deliverableProblem, freezeSources, MAX_EXPORT_BYTES, readArtifact, removeRunFiles } from './artifacts'
import { save, sendMessage } from './agent'
import { contactFor } from './asks'
import { isDate, mappingFor } from './backlog'
import { currentStamp, workspaceProblem } from './clientWorkspace'
import { draftModel, playbookFile, standardsFor, workflowFor } from './brief'
import { checkDraft, reportKind } from './checks'
import { classify } from './classify'
import { isRetired } from './employee'
import { billingOverride } from './env'
import type { Workflow } from './graph'
import { noticeRepeats, pumpImprovements } from './improver'
import { checkReport, deliverPage, holdReasons, textVersion, unreleasable, withEvidence } from './reports'
import { candidate, REVIEWER_TEMPLATE, takesTasks, worksInChat } from './routing'
import {
  DEFAULT_BUDGET_USD, DEFAULT_MAX_ATTEMPTS, isOver, REASON_WORDS, NO_TOKENS, spent, tokensOf,
  type Artifact, type Background, type Brief, type ContextPiece, type HelpResult, type HumanDecision, type NodeId, type Reason, type ReportRequest, type Run, type Step,
} from './runs'
import {
  addEvent, childOf, childrenOf, deleteRuns, endStep, getRun, insertRun, linkedRuns, newAsk, openRuns, runsOf, saveDecision, startStep, stepsOf, unreportedRuns, updateRun,
} from './runStore'
import { currentUsage, publish, rt } from './runtime'
import { listPlaybooks, playbooksForRouter, readOrEmpty } from './skill'
import { currentNotes, sortNotes } from './taskContext'
import { runDraft, runReview, type Helping, type StepDone, type StepWatch } from './step'
import { getBot, holdSchedulerLock, listBots, readBacklogRules, readItems, saveItems } from './store'
import { isOpen, patchItem } from './items'
import type { Bot, BotId } from './types'
import { limitBlocks } from './usage'
import { askOf, endWords, helpOf, humanNotes, latestArtifact, latestEvaluation, MAX_HELP, nextActions, openFailures, openIn, openQuestions, partOf, refuseDelegation, withHelp, type Action } from './workflow'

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
  // Files the user accepted though they had not passed.
  background?: readonly Background[]
  // A playbook file; null for none; left out, will-bot picks one.
  playbook?: string | null
  parentRunId?: string | null
  // The parent's step that asked for this.
  parentStepId?: string | null
  // One of the parent's workflow tasks. It may stay with the same employee, and follows the standard workflow itself.
  part?: boolean
  // Which export a calculated report is about. Only for a playbook that names one.
  report?: Omit<ReportRequest, 'kind' | 'rules'>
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

const kindOf = (bot: Bot, playbook: string) => reportKind(readOrEmpty(playbookFile(bot, playbook)))

// The playbook whose numbers will-bot works out, if the employee has one.
export const reportPlaybook = (bot: Bot): string | null => listPlaybooks(bot).find((p) => kindOf(bot, p) !== null) ?? null

// What a calculated report needs to know, all of it from whoever asked.
function reportFor(bot: Bot, playbook: string | null, { requesterId, report, sources = [], deliverable }: NewTask): ReportRequest | null {
  const kind = playbook && kindOf(bot, playbook)
  if (!kind) {
    if (report) throw new TaskError(`${bot.name} has no report that will-bot calculates.`)
    return null
  }
  // The employee asks for what the report needs. The Chief only passes the request on.
  if (!report && requesterId && getBot(requesterId)?.builtin === 'chief') throw new TaskError(`${bot.name} starts this report itself. Send it the user's request with message_teammate, in their words. It asks for whatever it needs.`)
  if (!report) throw new TaskError(`The playbook ${playbook} needs report: the pull, its environment, the site and the cutoff date. Give the export's CSV and its _guide.md as sources. Ask the user for whatever they did not say.`)
  if (!isDate(report.cutoff)) throw new TaskError('Give the cutoff as a real date, such as 2026-12-28.')
  if (!deliverable.endsWith('.md')) throw new TaskError('This report is a Markdown file, so its name must end in .md.')
  if (new Set(sources.map((s) => path.dirname(s))).size > 1) throw new TaskError('The CSV and its guide must come from the same folder.')
  const rules = mappingFor(report, readBacklogRules())
  if (!rules) throw new TaskError(`The user has not confirmed what the columns and codes of ${report.pull} mean for ${report.site} in ${report.environment}. Set that up once with the Backlog rules playbook, then start this again.`)
  return { ...report, kind, rules: rules.version }
}

async function pickPlaybook(bot: Bot, task: NewTask): Promise<string | null> {
  const files = listPlaybooks(bot)
  if (task.playbook === null || files.length === 0) return null
  if (task.playbook !== undefined) {
    if (!files.includes(task.playbook)) throw new TaskError(`${bot.name} has no playbook ${JSON.stringify(task.playbook)}. It has: ${files.join(', ')}.`)
    return task.playbook
  }
  if (task.report) return reportPlaybook(bot)
  const found = await classify('', `${task.goal}\n\n${task.details ?? ''}`, playbooksForRouter(bot), null, new AbortController().signal)
  return found?.playbook ?? null
}

// Why this client's workspace may not work on a task, or null. It covers all that
// the task draws on, and is asked before anything is collected or sent to a model.
const outOfScope = (runs: readonly Run[], bot: Bot | null, reviewer: Bot | null, files: readonly string[]): string | null =>
  workspaceProblem(runs.map((r) => r.brief.workspace), [bot, reviewer].flatMap((b) => (b ? [b.folder, ...b.extraFolders] : [])), files, () => bot && currentNotes(bot, reviewer))

const problemOf = (run: Run) => outOfScope([run, ...childrenOf(run.id)], getBot(run.employeeId), run.reviewerId ? getBot(run.reviewerId) : null,
  [...run.brief.sources, ...run.brief.background.map((b) => b.file)].map((f) => f.path))

// Someone a workflow names, by their own id or the marketplace's.
const memberOf = (ref: string): Bot | null => getBot(ref) ?? listBots().find((b) => b.template === ref) ?? null

// Whatever is wrong with a workflow is said before anything starts.
function loadWorkflow(bot: Bot, playbook: string | null, reviewed: boolean): Workflow | null {
  let workflow: Workflow | null
  try {
    workflow = workflowFor(bot, playbook)
  } catch (e) {
    throw new TaskError((e as Error).message)
  }
  for (const [name, node] of Object.entries(workflow?.nodes ?? {})) {
    if (node.type === 'review' && !reviewed) throw new TaskError(`The workflow of ${playbook} has a review, so the task needs one.`)
    if (node.type !== 'task') continue
    const member = node.employee ? memberOf(node.employee) : bot
    if (!member || !takesTasks(member)) throw new TaskError(`The workflow of ${playbook} gives "${name}" to ${JSON.stringify(node.employee)}, who isn't on the team or doesn't take tasks. Ask the user to hire them first.`)
    if (node.playbook && !listPlaybooks(member).includes(node.playbook)) throw new TaskError(`The workflow of ${playbook} needs the playbook ${node.playbook}, which ${member.name} doesn't have.`)
  }
  return workflow
}

function refuseRetired(...ids: (BotId | null)[]): void {
  const gone = ids.map((id) => id && getBot(id)).find((b) => b && isRetired(b))
  if (gone) throw new TaskError(`${gone.name} is retired.`)
}

export async function startTask(task: NewTask): Promise<Run> {
  refuseRetired(task.employeeId, task.requesterId)
  const bot = getBot(task.employeeId)
  if (!bot) throw new TaskError('There is no employee with that id.')
  if (!takesTasks(bot) && !worksInChat(bot)) throw new TaskError(`${bot.name} doesn't take tasks like this.`)
  if (bot.paused) throw new TaskError(`${bot.name} is paused: the user took over.`)
  const parent = task.parentRunId ? getRun(task.parentRunId) : null
  // An employee may give itself a report that will-bot calculates, because only a task has those checks.
  const refused = refuseDelegation(parent ? chainOf(parent) : task.requesterId ? [task.requesterId] : [], bot.id, task.part || (!parent && task.report !== undefined))
  if (refused) throw new TaskError(refused)
  if (worksInChat(bot) && !task.report) throw new TaskError(`${bot.name} works in its own chat, because a task can't use the web, commands or a login window. Send it the user's request with message_teammate, in their words. It asks for whatever it needs.`)
  const problem = deliverableProblem(task.deliverable)
  if (problem) throw new TaskError(problem)
  const reviewer = task.review === false ? null : reviewerFor(bot.id)
  if (task.review !== false && !reviewer) throw new TaskError('Tracked tasks need the Reviewer. Ask the user to hire it from the marketplace with the + button, then assign the task again.')
  const outside = outOfScope(parent ? [parent] : [], bot, reviewer, [...(task.sources ?? []), ...(task.background ?? []).map((b) => b.file.path)])
  if (outside) throw new TaskError(outside)
  const workspace = currentStamp()
  const playbook = await pickPlaybook(bot, task)

  const report = reportFor(bot, playbook, task)
  const workflow = task.part ? null : loadWorkflow(bot, playbook, task.review !== false)
  const standards = standardsFor(bot, playbook)
  const { notes, costUsd } = await sortNotes({ goal: task.goal, details: task.details ?? '', playbook: standards.playbook }, currentNotes(bot, reviewer))
  // Someone may have been retired while the playbook and the notes were picked.
  refuseRetired(bot.id, task.requesterId)

  const id = randomUUID()
  let brief: Brief
  try {
    const sources = task.sources ?? []
    const background = task.background ?? []
    const files = freezeSources(id, [...sources, ...background.map((b) => b.file.path)], report ? MAX_EXPORT_BYTES : undefined)
    brief = {
      goal: task.goal, details: task.details ?? '', deliverable: task.deliverable, sources: files.slice(0, sources.length),
      background: background.map((b, i) => ({ ...b, file: files[sources.length + i]! })),
      ...standards, criteria: task.review === false ? [] : standards.criteria, notes, report, workspace,
    }
  } catch (e) {
    removeRunFiles(id)
    throw new TaskError((e as Error).message)
  }
  const at = now()
  const run: Run = {
    id, taskId: parent?.taskId ?? id, parentRunId: parent?.id ?? null, parentStepId: task.parentStepId ?? null, requesterId: task.requesterId, employeeId: bot.id, reviewerId: reviewer?.id ?? null,
    status: 'queued', reason: null, brief, workflow, maxAttempts: task.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, budgetUsd: task.budgetUsd ?? DEFAULT_BUDGET_USD,
    deliveredPath: null, reported: null, ask: null, itemId: null, clearedAt: null, createdAt: at, updatedAt: at,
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
  if (paused) return `${paused.name} is ${isRetired(paused) ? 'retired' : 'paused'}.`
  return limitBlocks(currentUsage(), Date.now() / 1000) ? 'The plan limit is reached.' : null
}

// Why a run can't move right now, though nothing is wrong with it.
function heldBy(run: Run): string | null {
  // A retired employee isn't coming back by itself, so nothing waits for it. advance and modelStep go on without it.
  const held = holdFor([run.employeeId, run.reviewerId].filter((id) => {
    const bot = id && getBot(id)
    return bot && !isRetired(bot)
  }))
  if (held) return held
  const last = stepsOf(run.id).at(-1)
  if (last?.status === 'deferred' && Date.now() - Date.parse(last.endedAt ?? last.startedAt) < LIMIT_RETRY_MS) return 'The plan limit is reached.'
  return null
}

// Starts whatever can run. Safe to call at any time and any number of times.
export function pump(): void {
  if (!holdSchedulerLock()) return
  closeOldItems()
  for (const run of openRuns()) {
    if (engine.working.has(run.id)) continue
    if (run.status === 'waiting_child' && stillWaiting(run)) continue
    // Nobody is working on it, so a step still marked running died with the last process.
    for (const step of stepsOf(run.id)) if (step.status === 'running') endStep(step.id, { status: 'interrupted', error: 'will-bot stopped during this step.' })
    if (engine.working.size >= MAX_WORKING || heldBy(run)) continue
    void work(run.id)
  }
  for (const run of unreportedRuns()) void report(run)
  pumpImprovements()
}

// A task from an older will-bot also made a tracked item, which only repeats
// what the task says. It is found by its id. One that can't be closed now is
// tried again on the next round; the lists leave it out until then.
function closeOldItems(): void {
  for (const run of linkedRuns()) {
    try {
      const items = readItems()
      const item = items.find((i) => i.id === run.itemId)
      // The phone notice it still owes moves to the task first, so no failure below can lose it.
      if (run.ask && item?.phoneNotice === 'pending') updateRun(run.id, { ask: { ...run.ask, notice: 'pending' } })
      if (item && isOpen(item)) saveItems(items.map((i) => (i === item ? patchItem(i, { status: 'done' }, new Date()) : i)))
      updateRun(run.id, { itemId: null })
    } catch (e) {
      console.error('will-bot: could not close the old item of a task', run.id, e)
    }
  }
}

// True while other employees work and none of them has news for this run.
function stillWaiting(run: Run): boolean {
  const children = childrenOf(run.id)
  const known = new Set(helpIds(stepsOf(run.id)))
  return children.some((c) => !isOver(c.status)) && children.every((c) => !isOver(c.status) || known.has(c.id))
}

const helpIds = (steps: readonly Step[]) => steps.flatMap((s) => (s.result?.kind === 'child' && s.result.help.runId ? [s.result.help.runId] : []))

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
  const actions = nextActions(run, steps)
  const author = getBot(run.employeeId)
  // For a retired employee only what the user already decided is still carried out.
  if (author && isRetired(author) && actions[0]?.do !== 'finish') {
    cancelRun(runId)
    return false
  }
  // A question to the user uses nothing, so it is asked as always.
  const outside = actions[0]?.do === 'ask' ? null : problemOf(run)
  if (outside) {
    askHuman(run, steps, 'missing_information', outside)
    note(run.employeeId, `Paused a task: ${outside}`)
    return true
  }
  const tasks = actions.filter((a) => a.do === 'task')
  if (tasks.length) return runTasks(run, steps, tasks)
  const [action] = actions
  switch (action?.do) {
    case 'finish':
      finish(run, steps, action.status, action.reason)
      return true
    case 'ask':
      askHuman(run, steps, action.reason, action.question)
      return true
    case 'check': {
      const step = startStep(newStep(run, 'check', action.nodeId, action.attempt, null))
      const text = action.artifact ? readArtifact(action.artifact) : null
      endStep(step.id, { status: 'done', result: { kind: 'evaluation', evaluation: checkReport(run, text, checkDraft(text, run.brief.deliverable, run.brief.rules)) } })
      return true
    }
    case 'combine': {
      const step = startStep(newStep(run, 'combine', action.nodeId, action.attempt, null))
      const nodes = run.workflow?.nodes ?? {}
      const parts = action.parts.map((id) => ({ id, goal: nodes[id]?.type === 'task' ? nodes[id].goal : id, help: partOf(steps, id), artifact: partOf(steps, id)?.artifact ?? null }))
      const missing = parts.flatMap((p) => (p.artifact ? [] : [p.id]))
      const accepted = parts.flatMap((p) => (p.help?.artifact && openIn(p.help).length ? [p.help.artifact.name] : []))
      const summary = [
        `Joined ${parts.length - missing.length} of ${parts.length} documents.`,
        ...(missing.length ? [`Missing: ${missing.join(', ')}.`] : []),
        ...(accepted.length ? [`Accepted without passing: ${accepted.join(', ')}.`] : []),
      ].join(' ')
      try {
        const artifact = combineDraft(runId, step.id, run.brief.deliverable, parts)
        endStep(step.id, { status: 'done', result: { kind: 'draft', artifact, summary } })
      } catch (e) {
        endStep(step.id, { status: 'error', error: (e as Error).message })
      }
      return true
    }
    case 'delegate':
      return delegate(run, steps, action)
    case 'draft':
    case 'review':
      return modelStep(run, steps, action, ctrl)
    default:
      throw new Error('The workflow has nothing to do next.')
  }
}

const newStep = (run: Run, node: NodeId, nodeId: string | null, attempt: number, employeeId: BotId | null, model: string | null = null): Omit<Step, 'id' | 'startedAt'> => ({
  runId: run.id, node, nodeId, attempt, status: 'running', employeeId, model, context: [], result: null, error: null, sessionId: null,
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
    return recordHelp(run, null, attempt, child.employeeId, helpFrom(child, childSteps), childSteps)
  }
  const author = getBot(run.employeeId)
  if (author && (await blocked(run, author.folder))) return false
  try {
    const notes = humanNotes(steps).map((n) => `The user added: ${n}`)
    const { brief } = withHelp(run, helpOf(steps))
    const started = await startTask({
      requesterId: run.employeeId, employeeId: request.to, goal: request.goal, details: [request.details, ...notes].join('\n\n'), deliverable: request.deliverable,
      sources: brief.sources.map((s) => s.path), background: brief.background, parentRunId: run.id, parentStepId: stepId,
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
    return recordHelp(run, null, attempt, null, refusal(getBot(request.to)?.name ?? request.to, request.goal, e.message), [])
  }
}

// Moves every task of a workflow that is due, side by side. What came of a task
// is saved first, because it can change what is due.
async function runTasks(run: Run, steps: Step[], due: Extract<Action, { do: 'task' }>[]): Promise<boolean> {
  const under: Run[] = []
  const fresh: typeof due = []
  let news = false
  for (const task of due) {
    const child = childOf(startOf(run, task.key))
    if (child && !isOver(child.status)) under.push(child)
    else if (!child && !task.refused) fresh.push(task)
    else {
      const childSteps = child ? stepsOf(child.id) : []
      const help = child ? helpFrom(child, childSteps) : refusal('will-bot', task.node.goal, task.refused!)
      news = recordHelp(run, task.nodeId, task.attempt, child?.employeeId ?? null, { ...help, planned: true }, childSteps)
    }
  }
  if (news) return true
  const author = getBot(run.employeeId)
  if (!author) {
    updateRun(run.id, { status: 'failed', reason: 'fatal_error' }, { type: 'error', data: { error: 'The employee was deleted.' } })
    for (const child of under) cancelRun(child.id)
    return true
  }
  if (fresh.length === 0) {
    if (run.status !== 'waiting_child') updateRun(run.id, { status: 'waiting_child' }, { type: 'waiting_child', data: { children: under.map((c) => c.id) } })
    return false
  }
  if (await blocked(run, author.folder)) return false
  // What tasks under way may still spend is already promised to them.
  const each = (budgetLeft(run, steps) - under.reduce((sum, c) => sum + c.budgetUsd, 0)) / fresh.length
  await Promise.all(fresh.map((task) => startPart(run, steps, author, task, Math.max(Math.min(each, DEFAULT_BUDGET_USD), 0.01))))
  return true
}

const startOf = (run: Run, key: string) => `${run.id}:${key}`

async function startPart(run: Run, steps: readonly Step[], author: Bot, { nodeId, attempt, node, key }: Extract<Action, { do: 'task' }>, budgetUsd: number): Promise<void> {
  const member = node.employee ? memberOf(node.employee) : author
  const isGone = () => {
    const now = getRun(run.id)
    return !now || isOver(now.status)
  }
  try {
    if (!member) throw new TaskError(`${node.employee} is no longer on the team.`)
    const { brief } = withHelp(run, node.uses.flatMap((id) => partOf(steps, id) ?? []))
    const context = [`This is one part of a larger task: ${run.brief.goal}`, run.brief.details, node.details, ...humanNotes(steps).map((n) => `The user added: ${n}`)]
    const started = await startTask({
      requesterId: run.employeeId, employeeId: member.id, goal: node.goal, details: context.filter(Boolean).join('\n\n'), deliverable: node.deliverable, playbook: node.playbook,
      sources: brief.sources.map((s) => s.path), background: brief.background, parentRunId: run.id, parentStepId: startOf(run, key), part: true, budgetUsd,
    })
    // Cancelled while this was being set up.
    if (isGone()) cancelRun(started.id)
  } catch (e) {
    if (!(e instanceof TaskError)) throw e
    if (!isGone()) recordHelp(run, nodeId, attempt, null, { ...refusal(member?.name ?? node.employee ?? '', node.goal, e.message), planned: true }, [])
  }
}

const refusal = (employee: string, goal: string, text: string): HelpResult => ({ runId: null, planned: false, employee, goal, status: 'refused', artifact: null, text, failed: [], notes: [] })

// The child's cost counts for the run that asked, so its budget covers both.
function recordHelp(run: Run, nodeId: string | null, attempt: number, employeeId: BotId | null, help: HelpResult, childSteps: readonly Step[]): boolean {
  const step = startStep(newStep(run, 'child', nodeId, attempt, employeeId))
  endStep(step.id, { status: 'done', result: { kind: 'child', help }, costUsd: spent(childSteps), tokens: tokensOf(childSteps) })
  return true
}

function helpFrom(child: Run, steps: readonly Step[]): HelpResult {
  const artifact = child.status === 'succeeded' ? latestArtifact(steps) : null
  const error = child.status === 'failed' ? steps.findLast((s) => s.error)?.error : null
  const failed = artifact ? openFailures(child, steps) : []
  return {
    runId: child.id, planned: false, employee: getBot(child.employeeId)?.name ?? 'A deleted employee', goal: child.brief.goal,
    status: artifact ? 'succeeded' : child.status === 'cancelled' ? 'cancelled' : 'failed',
    artifact, text: [endWords(child, steps), error && `Last error: ${error}`].filter(Boolean).join(' '),
    failed, notes: failed.length ? humanNotes(steps) : [],
  }
}

// Whom a draft may ask for a piece of its work: employees trained for some kind
// of document, and never anyone already waiting on this task. The others live off
// the web or commands, which no task has, so naming them only distracts.
function helpersFor(run: Run, steps: readonly Step[]): Helping['team'] {
  if (run.brief.report || steps.filter((s) => s.result?.kind === 'help').length >= MAX_HELP) return []
  const chain = chainOf(run)
  return listBots().filter((b) => takesTasks(b) && !b.paused && refuseDelegation(chain, b.id) === null).map(candidate).filter((c) => c.does.length > 0)
}

// Whether a report's export may be used. It is asked before every draft, and a no
// goes to the user without calling a model.
function exportHolds(run: Run, action: Extract<Action, { do: 'draft' }>): boolean {
  const { pull, environment, site, cutoff, rules } = run.brief.report!
  const reasons = holdReasons(run)
  addEvent(run.id, { type: 'export_checked', data: { usable: !reasons, reasons: reasons ?? [], pull, environment, site, cutoff, rules, files: run.brief.sources.map((s) => ({ name: s.name, sha256: s.sha256 })) } })
  if (!reasons) return true
  const step = startStep(newStep(run, 'draft', action.nodeId, action.attempt, run.employeeId))
  endStep(step.id, { status: 'done', result: { kind: 'missing', questions: reasons } })
  return false
}

async function modelStep(run: Run, steps: Step[], action: Extract<Action, { do: 'draft' | 'review' }>, ctrl: AbortController): Promise<boolean> {
  const author = getBot(run.employeeId)
  const worker = action.do === 'draft' ? author : run.reviewerId ? getBot(run.reviewerId) : null
  if (!author || !worker) {
    updateRun(run.id, { status: 'failed', reason: 'fatal_error' }, { type: 'error', data: { error: 'The employee was deleted.' } })
    return true
  }
  if (action.do === 'review' && isRetired(worker)) {
    // No model is called. The workflow goes the way it has for a review that can't be used, which ends at the user.
    const step = startStep(newStep(run, 'review', action.nodeId, action.attempt, worker.id))
    endStep(step.id, { status: 'done', result: { kind: 'invalid_review', problems: [`${worker.name} is retired, so nobody reviewed this draft.`] } })
    return true
  }
  if (action.do === 'draft' && run.brief.report && !exportHolds(run, action)) return true
  if (await blocked(run, worker.folder)) return false
  // Cancelled during the check above.
  if (ctrl.signal.aborted) return false

  const model = action.do === 'draft' ? draftModel(worker, run.brief.playbook?.file ?? null) : (worker.model ?? undefined)
  const step = startStep(newStep(run, action.do, action.nodeId, action.attempt, worker.id, model ?? null))
  rt.tasks.set(worker.id, run.requesterId)
  publish(worker.id, { type: 'status' })
  let context: ContextPiece[] = []
  const help = helpOf(steps)
  const watch: StepWatch = {
    signal: ctrl.signal,
    budgetUsd: budgetLeft(run, steps),
    onTool: (tool) => addEvent(run.id, { stepId: step.id, type: 'tool', data: { ...tool } }),
    onContext: (pieces) => (context = pieces),
  }
  let out: StepDone
  try {
    const helped = withEvidence(withHelp(run, help))
    out = action.do === 'draft'
      ? await runDraft(helped, step.id, worker, model, action, watch, { help, team: helpersFor(run, steps) })
      : await runReview(helped, worker, author, humanNotes(steps), action, watch)
  } catch (e) {
    out = { result: null, costUsd: 0, tokens: NO_TOKENS, model: null, sessionId: null, error: (e as Error).message, limited: false, overBudget: false }
  } finally {
    // Parallel tasks can keep one employee busy twice.
    const busy = [...engine.working.keys()].some((id) => id !== run.id && stepsOf(id).some((s) => s.status === 'running' && s.employeeId === worker.id))
    if (!busy) rt.tasks.delete(worker.id)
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

function finish(run: Run, steps: Step[], status: 'succeeded' | 'failed' | 'cancelled', reason: Reason): void {
  const artifact = latestArtifact(steps)
  const bot = getBot(run.employeeId)
  // Whatever led here, a report that doesn't match its export is never delivered.
  const problem = status === 'succeeded' ? unreleasable(run, artifact) : null
  if (problem) {
    updateRun(run.id, { status: 'failed', reason: 'fatal_error' }, { type: 'error', data: { error: problem } })
    note(run.employeeId, `Couldn't finish the task: ${short(run.brief.goal)}`)
    return
  }
  const file = status === 'succeeded' && artifact && bot ? deliver(artifact, bot.folder) : null
  const deliveredPath = file && artifact && bot ? deliverPage(run, artifact, file, bot.folder) ?? file : null
  updateRun(run.id, { status, reason, deliveredPath }, { type: 'finished', data: { status, reason, deliveredPath } })
  note(run.employeeId, `${status === 'succeeded' ? 'Finished' : status === 'failed' ? "Couldn't finish" : 'Stopped'} the task: ${short(run.brief.goal)}`)
}

// Every list and badge reads the tasks again.
const asksChanged = () => listBots().forEach((b) => publish(b.id, { type: 'items' }))

function askHuman(run: Run, steps: Step[], reason: Reason, question: string | null): void {
  const questions = [...(question ? [question] : []), ...openQuestions(steps)]
  const ask = newAsk(steps)
  updateRun(run.id, { status: 'waiting_human', reason, ask }, { type: 'asked', data: { ask: ask.id, draft: ask.draft, reason, questions } })
  asksChanged()
}

const CHANGED = 'This task changed after you opened it. Nothing was sent. Look at what it asks now, then decide.'

// Answers what a waiting task asks. askId is the question that was on screen, so
// a missing or older one changes nothing, whatever the decision.
export function decideRun(id: string, askId: string | null, decision: HumanDecision, noteText: string, by: 'user' | 'employee'): Run {
  const run = getRun(id)
  if (!run) throw new TaskError('There is no such task.')
  if (run.status !== 'waiting_human') throw new TaskError('This task is not waiting for an answer. Nothing was sent.')
  if (!run.ask || run.ask.id !== askId) throw new TaskError(CHANGED)
  const steps = stepsOf(id)
  const ask = askOf(run, steps)
  const text = noteText.trim()
  const worker = getBot(run.employeeId)
  // Accepting a finished draft needs nobody. Anything else needs someone to go on with it.
  if (worker && isRetired(worker) && decision !== 'cancel' && (decision === 'revise' || ask?.final === false)) {
    throw new TaskError(`${worker.name} is retired, so nobody can go on with this task. ${latestArtifact(steps) && ask?.final !== false ? 'Approve the draft as it is, cancel' : 'Cancel'} the task, or restore ${worker.name} first.`)
  }
  if (decision !== 'cancel') {
    const outside = problemOf(run)
    if (outside) throw new TaskError(outside)
    // Paused between two steps for its workspace, not by its workflow. That is
    // solved, so it goes on from there, and nothing was decided about the work.
    if (!ask) {
      updateRun(id, { status: 'queued', reason: null, reported: null }, { type: 'resumed', data: { by, note: text } })
      asksChanged()
      pump()
      return getRun(id)!
    }
  }
  if (decision === 'accept') {
    if (by !== 'user') throw new TaskError('Only the user can accept a draft that did not pass. They do it in the Tasks list in the details panel.')
    if (!latestArtifact(steps) && ask?.final !== false) throw new TaskError('There is no draft to accept.')
    const problem = unreleasable(run, latestArtifact(steps))
    if (problem) throw new TaskError(`This report can't be accepted, because it doesn't match a complete export. ${problem}`)
    if (readDraft(latestArtifact(steps)) === false) throw new TaskError("This draft can't be accepted, because its file changed or went missing after it was saved.")
  }
  if (decision === 'revise') {
    if (!text && run.reason === 'missing_information') throw new TaskError('Answer the questions first.')
    const answered = steps.filter((s) => s.result?.kind === 'human' && s.result.by === 'employee').length
    if (by === 'employee' && answered >= MAX_EMPLOYEE_ANSWERS) throw new TaskError('This task was already answered twice from chat. The user can go on with it in the Tasks list in the details panel.')
  }
  const next = saveDecision(id, askId, { decision, note: text, by, nodeId: ask?.nodeId ?? null, attempt: steps.findLast((s) => s.status === 'done')?.attempt ?? 1 })
  if (!next) throw new TaskError(CHANGED)
  asksChanged()
  if (decision === 'cancel') afterCancel(next)
  pump()
  return getRun(id)!
}

// Stops a task that is still working. One that waits for the user is theirs to
// decide, so a click made before it asked never cancels it unseen.
export function stopRun(id: string): Run {
  const run = getRun(id)
  if (!run) throw new TaskError('There is no such task.')
  if (run.status === 'waiting_human') throw new TaskError(CHANGED)
  if (isOver(run.status)) throw new TaskError('This task is already over.')
  return cancelRun(id)
}

export function cancelRun(id: string): Run {
  const run = getRun(id)
  if (!run) throw new TaskError('There is no such task.')
  if (isOver(run.status)) return run
  for (const step of stepsOf(id)) if (step.status === 'running') endStep(step.id, { status: 'cancelled', error: 'The task was cancelled.' })
  // The user did this, so nobody needs telling.
  const next = updateRun(id, { status: 'cancelled', reason: 'cancelled', reported: 'cancelled' }, { type: 'finished', data: { status: 'cancelled' } })
  if (run.ask) asksChanged()
  afterCancel(next)
  return next
}

function afterCancel(run: Run): void {
  engine.working.get(run.id)?.abort()
  for (const child of childrenOf(run.id)) cancelRun(child.id)
  note(run.employeeId, `Stopped the task: ${short(run.brief.goal)}`)
  // Whoever asked for this goes on without it.
  if (run.parentRunId) pump()
}

// An employee was just retired. Its own work stops. A task it asked for goes on,
// and so does one it reviews, without that review. What waits for the user stays theirs.
export function releaseTasks(botId: BotId): void {
  for (const { id } of openRuns()) {
    // Cancelling a task before this one can have ended it too.
    const run = getRun(id)
    if (!run || isOver(run.status)) continue
    if (run.employeeId === botId) {
      cancelRun(id)
      continue
    }
    const reviewing = stepsOf(id).filter((s) => s.status === 'running' && s.employeeId === botId)
    for (const step of reviewing) endStep(step.id, { status: 'interrupted', error: 'The employee was retired during this step.' })
    if (reviewing.length) engine.working.get(id)?.abort()
  }
}

// A retired employee is about to be deleted. The files it delivered are not in here.
export function forgetRuns(botId: BotId): void {
  for (const run of runsOf(botId, -1)) if (run.employeeId === botId) removeRunFiles(run.id)
  deleteRuns(botId)
}

// The text of a saved draft: null when there is none, false when the file is no longer what was saved.
export function readDraft(artifact: Artifact | null): string | null | false {
  try {
    return artifact && readArtifact(artifact)
  } catch {
    return false
  }
}

// The last draft the user may see. A report is shown only while it matches its export.
export function releasedDraft(run: Run, steps: readonly Step[]): Artifact | null {
  const artifact = latestArtifact(steps)
  return unreleasable(run, artifact) ? null : artifact
}

// Opens in the app the user is chatting in.
const reportLink = (id: string) => `/api/runs/${id}/report`

export function resultText(run: Run, steps: readonly Step[]): string {
  const name = getBot(run.employeeId)?.name ?? 'The employee'
  const drafts = new Set(steps.filter((s) => s.result?.kind === 'draft').map((s) => s.attempt)).size
  const head = `${name}'s task: ${run.brief.goal}`
  const times = drafts === 0 ? 'before a first draft' : `after ${drafts} ${drafts === 1 ? 'draft' : 'drafts'}`
  if (run.status === 'succeeded') return `${head}\n\nDone ${times}. ${endWords(run, steps)}\n\n${run.brief.report ? `Interactive report, with an Excel export: [Open the report](${reportLink(run.id)})\nThe same page as a file: ${run.deliveredPath}\nThe same report as text, to answer questions from: ${textVersion(run.deliveredPath!)}` : `File: ${run.deliveredPath}`}`
  if (run.status === 'failed') {
    const error = steps.findLast((s) => s.error)?.error ?? unreleasable(run, latestArtifact(steps))
    return `${head}\n\nFailed ${times}. ${REASON_WORDS[run.reason ?? 'fatal_error']}${error ? `\n\nLast error: ${error}` : ''}`
  }
  const questions = openQuestions(steps)
  const artifact = releasedDraft(run, steps)
  const last = (latestEvaluation(steps)?.verdicts ?? []).filter((v) => !v.pass)
  const open = artifact ? openFailures(run, steps) : []
  const problems = [...open, ...last.filter((v) => !open.some((f) => f.title === v.title))]
  const ask = run.status === 'waiting_human' ? askOf(run, steps) : null
  const parts = helpOf(steps).flatMap((h) => (h.planned && h.artifact ? [`- ${h.artifact.path}${openIn(h).length ? ` (accepted without passing: ${openIn(h).map((f) => f.title).join('; ')})` : ''}`] : []))
  return [
    `${head}\n\nNeeds you ${times}. ${REASON_WORDS[run.reason ?? 'max_attempts']}`,
    ...(ask?.question ? [ask.question] : []),
    ...(questions.length ? [questions.map((q) => `- ${q}`).join('\n')] : problems.length ? [problems.map((v) => `- ${v.title}: ${v.findings[0]?.problem ?? 'nobody could say if it is right.'}`).join('\n')] : []),
    ...(artifact ? [`Last draft: ${artifact.path}`] : []),
    ...(parts.length ? [`Made so far:\n${parts.join('\n')}`] : []),
    ...(ask && !ask.final ? ['Only the user can approve this, with Approve in the Tasks list of the details panel. Pass on what they want changed with answer_task.'] : []),
  ].join('\n\n')
}

const NEXT: Partial<Record<Run['status'], string>> = {
  succeeded: 'Read the file, or its text version if there is one, then give the user the result in a few lines: what it is, where it is with any link given below, and any [CONFIRM] items left in it. Do not rewrite it, turn it into another kind of file or assign it again. If the user then says it is wrong, call log_correction with this task id.',
  failed: 'Tell the user what failed. Do not assign it again unless they ask.',
  waiting_human: 'Tell the user what is needed. When they answer in chat, pass their words on with answer_task. Never answer for them.',
}
// The answer names the question it is for.
const nextFor = (run: Run) => `${NEXT[run.status] ?? ''}${run.ask ? ` Its request is ${run.ask.id}.` : ''}`

// Tells whoever assigned the task how it ended. The engine does this itself, so
// a result never depends on an employee remembering to reply.
async function report(run: Run): Promise<void> {
  if (engine.reporting.has(run.id)) return
  engine.reporting.add(run.id)
  let isOld = false
  try {
    // The run that asked for a child reads its outcome from the records. Only a question needs a person.
    // Nor may one that is out of its workspace start a chat.
    const to = (run.parentRunId && isOver(run.status)) || problemOf(run) ? null : contactFor(run)
    const requester = to ? getBot(to) : null
    const gone = to !== null && (!requester || isRetired(requester))
    // Whoever asked can't pass it on any more, so it goes straight into the chat of
    // the employee who did it, without a model. A question is on the dashboard and the phone.
    if (gone && isOver(run.status) && getBot(run.employeeId)) {
      save(run.employeeId, { kind: 'assistant', id: `result-${run.id}`, botId: run.employeeId, text: resultText(run, stepsOf(run.id)), at: now() })
    }
    if (requester && !gone) {
      if (requester.paused || limitBlocks(currentUsage(), Date.now() / 1000) || (await billingOverride(requester.folder))) return
      // It may have been answered, or deleted, during the check above. Then this is no news.
      const latest = getRun(run.id)
      // Someone retired during the check can't pass it on either.
      const still = getBot(requester.id)
      isOld = latest?.status !== run.status || latest.ask?.id !== run.ask?.id || !still || isRetired(still)
      if (isOld) return
      const text = resultText(run, stepsOf(run.id))
      sendMessage(requester, text, [], null, { from: run.employeeId, task: { id: run.id, next: nextFor(run) } })
    }
    updateRun(run.id, { reported: run.status }, { type: 'reported', data: { to: gone ? null : to, status: run.status } })
  } catch (e) {
    console.error(`will-bot: could not report the task ${run.id}`, e)
  } finally {
    engine.reporting.delete(run.id)
    // Whatever it asks or says now was held back while this one was under way.
    if (isOld) pump()
  }
}
