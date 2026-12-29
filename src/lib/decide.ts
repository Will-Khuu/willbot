import { localToday } from './items'
import type { Problem } from './trace'
import type { ApprovalItem, BotView } from './types'
import { REASON_WORDS, type Artifact, type Failure, type HelpResult, type RunTrace, type Step, type Verdict } from './runs'
import { askOf, latestArtifact, nextActions, openFailures, type Action } from './workflow'

// What the user can decide about one thing, and what each choice does. Pure, so
// the words on screen are tested against the workflow that carries them out.

// What /api/runs/<id> returns. draft is null when there is none, or when it may not be shown.
export type RunView = RunTrace & { draft: string | null; problems: Problem[] }
type Team = readonly Pick<BotView, 'id' | 'name' | 'template'>[]

// answer and revise are the same decision to the engine, asked for in different words.
export type Offers = { approve: 'draft' | 'step' | null; note: 'answer' | 'revise' | null; cancel: boolean }
const NOTHING: Offers = { approve: null, note: null, cancel: false }

// A report whose export can't be used. The task keeps the files it was given, so
// an answer only leads back to the same hold.
export function isBlockedReport({ run, events }: Pick<RunView, 'run' | 'events'>): boolean {
  if (run.status !== 'waiting_human' || !run.brief.report || run.reason !== 'missing_information') return false
  return events.findLast((e) => e.type === 'export_checked')?.data.usable !== true
}

export function offersOf(view: RunView): Offers {
  const { run, steps, draft } = view
  if (run.status !== 'waiting_human') return NOTHING
  if (isBlockedReport(view)) return { approve: null, note: null, cancel: true }
  const ask = askOf(run, steps)
  // The engine never goes on with a report that has no file matching its export.
  const approves = ask !== null && (draft !== null || (!ask.final && !run.brief.report))
  return {
    approve: approves ? (ask.final ? 'draft' : 'step') : null,
    note: run.reason === 'missing_information' ? 'answer' : 'revise',
    cancel: true,
  }
}

// The records as they will be once the user has approved.
function approved({ run, steps }: RunView): Step[] {
  const at = new Date(0).toISOString()
  return [...steps, {
    id: 'approve', runId: run.id, node: 'human', nodeId: askOf(run, steps)?.nodeId ?? null, attempt: steps.findLast((s) => s.status === 'done')?.attempt ?? 1,
    status: 'done', employeeId: null, model: null, context: [], result: { kind: 'human', decision: 'accept', note: '', by: 'user' }, error: null, sessionId: null,
    costUsd: 0, tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, startedAt: at, endedAt: at,
  }]
}

// What approving accepts though it did not pass. Empty when it only lets the task go on.
export function exceptionsOf(view: RunView): Failure[] {
  return offersOf(view).approve === 'draft' ? openFailures(view.run, approved(view)) : []
}

// Tracked tasks have no tool that can send anything: see DRAFT_TOOLS in step.ts. But
// whoever asked for one hears the result in a chat, so there only the approval is promised.
const noEmail = ({ requesterId, parentRunId }: RunView['run']) => (requesterId || parentRunId ? 'Approving sends no email.' : 'No email will be sent.')

export function approveWords(view: RunView, team: Team): string {
  const { run, steps } = view
  const actions = nextActions(run, approved(view))
  const [first] = actions
  if (first?.do === 'finish') {
    if (first.status !== 'succeeded') return `This ends the task without handing over a file. ${noEmail(run)}`
    return [`This approves the draft. ${noEmail(run)}`, handover(view, team)].filter(Boolean).join(' ')
  }
  const next = actions.map((a) => nextWords(a, run, steps, team)).filter(Boolean)
  return `This lets the task go on. Next: ${next.join(' ')} ${noEmail(run)}`
}

const TAKEN = 'with a number added if that name is taken'

function handover({ run, steps }: RunView, team: Team): string {
  const file = latestArtifact(steps)
  const employee = team.find((b) => b.id === run.employeeId)
  const saved = !file ? '' : !employee ? 'Its employee was deleted, so the file is not saved anywhere.'
    : run.brief.report ? `The report page and its text version, ${file.name}, are saved in ${employee.name}'s drafts folder, ${TAKEN}.`
      : `${file.name} is saved in ${employee.name}'s drafts folder, ${TAKEN}.`
  const requester = team.find((b) => b.id === run.requesterId)
  const next = run.parentRunId ? 'The task it is a part of then goes on.' : requester ? `${requester.name} gets the result and tells you.` : ''
  return [saved, next].filter(Boolean).join(' ')
}

function nextWords(action: Action, { employeeId, reviewerId }: RunView['run'], steps: readonly Step[], team: Team): string {
  const nameOf = (id: string | null) => team.find((b) => b.id === id)?.name ?? 'an employee'
  switch (action.do) {
    case 'draft': return `${nameOf(employeeId)} writes ${latestArtifact(steps) ? 'the next' : 'the first'} draft.`
    case 'check': return 'will-bot checks the file.'
    case 'combine': return 'will-bot joins the parts into one file.'
    case 'review': return `${reviewerId ? nameOf(reviewerId) : 'a reviewer'} reviews the draft.`
    case 'delegate': return `${nameOf(action.request.to)} helps with: ${action.request.goal.replace(/\.$/, '')}.`
    case 'task': {
      if (action.refused) return `the part "${action.node.goal}" is skipped, because the task has reached its budget.`
      const ref = action.node.employee
      const member = ref ? team.find((b) => b.id === ref) ?? team.find((b) => b.template === ref) : team.find((b) => b.id === employeeId)
      return `${member?.name ?? 'an employee'} works on: ${action.node.goal.replace(/\.$/, '')}.`
    }
    case 'ask': return `you are asked again. ${action.question ?? REASON_WORDS[action.reason]}`
    case 'finish': return ''
  }
}

export function cancelWords({ run }: Pick<RunView, 'run'>): string {
  return `This stops the task for good, and no file is handed over.${run.parentRunId ? ' The task it is a part of goes on without it.' : ''}`
}

// Why a decision would no longer be about what the user was looking at, or null.
export function staleWords(seen: RunView, fresh: RunView): string | null {
  const stamp = ({ run, steps, draft }: RunView) => [run.status, run.reason, steps.at(-1)?.id, latestArtifact(steps)?.sha256, draft === null].join('|')
  if (seen.run.status !== 'waiting_human' || stamp(seen) === stamp(fresh)) return null
  switch (fresh.run.status) {
    case 'waiting_human': return 'This task changed after you opened it. Look at what is here now, then decide.'
    case 'cancelled': return 'This task was cancelled in the meantime.'
    case 'succeeded': return 'This task was finished in the meantime.'
    case 'failed': return 'This task failed in the meantime.'
    default: return 'This was already answered, here or elsewhere, and the task went on.'
  }
}

type Drafted = { artifact: Artifact; step: Step; own: Step[] }
// Every draft that left a file, with what was done with it before the next one.
function draftsOf(steps: readonly Step[]): Drafted[] {
  const found = steps.flatMap((step, at) => (step.status === 'done' && step.result?.kind === 'draft' && step.result.artifact ? [{ at, step, artifact: step.result.artifact }] : []))
  return found.map(({ at, step, artifact }, i) => ({ step, artifact, own: steps.slice(at + 1, found[i + 1]?.at) }))
}

function verdictsOf({ own }: Drafted): Verdict[] {
  const last = new Map<string, Verdict[]>()
  for (const s of own) if (s.status === 'done' && s.result?.kind === 'evaluation') last.set(s.nodeId ?? s.node, s.result.evaluation.verdicts)
  return [...last.values()].flat()
}

export type Version = {
  name: string
  number: number
  at: string
  verdicts: Verdict[]
  // Why its last review could not be used.
  unusable: string[]
}
export function versionOf(steps: readonly Step[]): Version | null {
  const last = draftsOf(steps).at(-1)
  if (!last) return null
  const judged = last.own.findLast((s) => s.node === 'review' && s.status === 'done')?.result
  return {
    name: last.artifact.name, number: last.step.attempt, at: last.step.endedAt ?? last.step.startedAt,
    verdicts: verdictsOf(last), unusable: judged?.kind === 'invalid_review' ? judged.problems : [],
  }
}

// What the records say about the step from the draft before to this one. The
// older text isn't served, so there is no comparison to show.
export function changesOf(steps: readonly Step[]): { request: string | null; fixed: string[] } | null {
  const [before, last] = draftsOf(steps).slice(-2)
  if (!before || !last) return null
  const passed = new Set(verdictsOf(last).filter((v) => v.pass).map((v) => v.id))
  const fixed = verdictsOf(before).filter((v) => !v.pass && passed.has(v.id)).map((v) => v.title)
  const asked = before.own.findLast((s, i) => s.result?.kind === 'human' && s.result.decision === 'revise' && s.result.by === 'user' && s.result.note
    // A reply to the employee's question is no request for changes.
    && before.own.slice(0, i).findLast((x) => x.status === 'done')?.result?.kind !== 'missing')?.result
  const request = asked?.kind === 'human' ? asked.note : null
  return request || fixed.length ? { request, fixed } : null
}

export const failureWords = ({ title, findings }: Failure) => (findings[0] ? `${title} (${findings[0].problem.replace(/[.\s]+$/, '')})` : title)

export function helpWords(help: HelpResult): string {
  return help.status === 'succeeded' ? `${help.employee} made ${help.artifact?.name ?? 'a file'}` : `${help.employee} did not deliver: ${help.text}`
}

// agent.ts passes on one tool call for each approval and saves no rule. Only a
// routine's command has no input to show, and that one runs again by itself.
export function permitWords(item: Pick<ApprovalItem, 'plan' | 'body'>, who: string): string {
  if (item.plan) return `Approving lets ${who} start carrying out this plan. Keep planning sends it back to planning, and nothing in it is carried out yet.`
  if (item.body === null) return 'Approving allows exactly what is described above, also each time it runs later without asking you.'
  return `Approving allows this one action, once. ${who} has to ask again for another one that needs your approval.`
}

export const isCut = (body: string | null) => body?.endsWith('… (truncated)') === true

export function dueWords(due: string | null, now: Date): { text: string; overdue: boolean } | null {
  if (!due) return null
  const day = new Date(`${due}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' })
  const overdue = due < localToday(now)
  return { overdue, text: overdue ? `Overdue, was due ${day}` : due === localToday(now) ? 'Due today' : `Due ${day}` }
}

export const safeLink = (link: string | null) => (link && /^https?:\/\//i.test(link) ? link : null)
