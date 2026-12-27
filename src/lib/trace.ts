import { workflowOf } from './graph'
import { isOver, type Artifact, type RunTrace, type Step } from './runs'
import { nextActions, type Action } from './workflow'

// Reads the records of a task: how its parts lie in time, and whether it went
// the way its workflow says. No model and no I/O.

export type Span = { from: number; to: number | null }

const ms = (iso: string) => Date.parse(iso)
export const stepSpan = (s: Step): Span => ({ from: ms(s.startedAt), to: s.endedAt ? ms(s.endedAt) : null })

// From when a task was given to the end of its last step. Null while it still works.
export function spanOf({ run, steps }: RunTrace): Span {
  const ends = steps.map((s) => (s.endedAt ? ms(s.endedAt) : 0))
  return { from: ms(run.createdAt), to: isOver(run.status) ? Math.max(ms(run.createdAt), ...ends) : null }
}

export const overlap = (a: Span, b: Span) => a.from < (b.to ?? Infinity) && b.from < (a.to ?? Infinity)

const clock = (t: number) => {
  const s = Math.max(0, Math.round(t / 1000))
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60]
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`
}

// "0:13 to 1:35", counted from when the whole task was given.
export function spanWords({ from, to }: Span, start: number): string {
  return to === null ? `since ${clock(from - start)}` : `${clock(from - start)} to ${clock(to - start)}`
}

// The workflow's name for the task a child is, or null for help a draft asked for.
export function partName(child: RunTrace['run']): string | null {
  return /:(.+)#\d+$/.exec(child.parentStepId ?? '')?.[1] ?? null
}

// Children whose outcome isn't among the steps yet.
export function underWay({ steps, children }: RunTrace): RunTrace[] {
  const known = new Set(steps.map((s) => (s.result?.kind === 'child' ? s.result.help.runId : null)))
  return children.filter((c) => !known.has(c.run.id))
}

export type Problem = { about: 'employee' | 'path' | 'stop'; goal: string; text: string }

// Whether an employee is the one a workflow names, by their own id or the marketplace's.
type IsMember = (employeeId: string, ref: string) => boolean

// Everything about a task, and the tasks under it, that its workflow did not
// call for. Empty means the right employees did the right steps and it ended
// where it should have.
export function checkTrace(trace: RunTrace, isMember: IsMember, waiting: readonly string[] = []): Problem[] {
  const problems: Problem[] = []
  const add = (about: Problem['about'], text: string) => problems.push({ about, goal: trace.run.brief.goal, text })
  checkEmployees(trace, isMember, waiting, add)
  checkPath(trace, add)
  checkStop(trace, add)
  const line = [...waiting, trace.run.employeeId]
  return [...problems, ...trace.children.flatMap((c) => checkTrace(c, isMember, line))]
}

type Add = (about: Problem['about'], text: string) => void

function checkEmployees({ run, steps, events, children }: RunTrace, isMember: IsMember, waiting: readonly string[], add: Add): void {
  const routed = events.find((e) => e.type === 'routed')
  if (routed && routed.data.to !== run.employeeId) add('employee', 'It went to someone other than the employee will-bot picked.')
  if (run.reviewerId === run.employeeId) add('employee', 'The employee reviewed their own work.')
  for (const s of steps) {
    if (s.node === 'draft' && s.employeeId !== run.employeeId) add('employee', `Draft ${s.attempt} was written by someone else.`)
    if (s.node === 'review' && s.employeeId !== run.reviewerId) add('employee', `Review ${s.attempt} was not done by the Reviewer.`)
  }
  const { nodes } = workflowOf(run)
  for (const { run: child } of children) {
    const part = partName(child)
    const node = part ? nodes[part] : undefined
    const asked = steps.find((s) => s.id === child.parentStepId)?.result
    const right = part
      ? node?.type === 'task' && (node.employee ? isMember(child.employeeId, node.employee) : child.employeeId === run.employeeId)
      : asked?.kind === 'help' && asked.request.to === child.employeeId
    if (!right) add('employee', `${part ? `The part "${part}"` : 'The help'} went to the wrong employee.`)
    const inLine = part && child.employeeId === run.employeeId ? waiting : [...waiting, run.employeeId]
    if (inLine.includes(child.employeeId)) add('employee', 'Work went back to someone who was waiting for it.')
  }
}

function matches(action: Action, step: Step): boolean {
  if (action.do === 'finish') return false
  const node = action.do === 'delegate' || action.do === 'task' ? 'child' : action.do === 'ask' ? 'human' : action.do
  // Steps from before workflows had names carry none.
  const nodeId = action.do === 'delegate' ? null : action.nodeId
  return node === step.node && action.attempt === step.attempt && (step.nodeId === null || step.nodeId === nodeId)
}

const nameOf = (s: Step) => `${s.nodeId ?? s.node} ${s.attempt}`

// Each step must have been due, going by the records before it.
function checkPath({ run, steps }: RunTrace, add: Add): void {
  for (const [i, step] of steps.entries()) {
    const due = nextActions(run, steps.slice(0, i))
    if (due.some((a) => matches(a, step))) continue
    const wanted = due.map((a) => (a.do === 'finish' ? 'the end' : a.do === 'delegate' ? 'the help it asked for' : a.nodeId)).join(' or ')
    // Everything after a wrong turn is off as well, so only the first is news.
    return add('path', `"${nameOf(step)}" came when ${wanted || 'nothing'} was due.`)
  }
}

function checkStop({ run, steps, events, children }: RunTrace, add: Add): void {
  if (!isOver(run.status) && run.status !== 'waiting_human') return
  if (steps.some((s) => s.status === 'running')) add('stop', 'It stopped while a step was still running.')
  if (isOver(run.status) && children.some((c) => !isOver(c.run.status))) add('stop', 'It ended while another employee was still working for it.')
  // The user can cancel at any moment, and a crash is recorded as one.
  const crashed = run.status === 'failed' && events.some((e) => e.type === 'error')
  if (run.status === 'cancelled' || crashed) return
  const [next] = nextActions(run, steps)
  if (run.status === 'waiting_human') {
    if (next?.do !== 'ask' || next.reason !== run.reason) add('stop', 'It asked the user when its workflow did not call for it.')
    return
  }
  if (next?.do !== 'finish' || next.status !== run.status || next.reason !== run.reason) add('stop', `It ended as ${run.status}, but its workflow was not there yet.`)
  if (run.status === 'succeeded') checkSuccess(steps, run.reason, add)
}

// Said once more without the workflow, so a mistake there can't hide a bad ending.
function checkSuccess(steps: readonly Step[], reason: string | null, add: Add): void {
  const done = steps.filter((s) => s.status === 'done')
  const draftAt = done.findLastIndex((s) => s.result?.kind === 'draft')
  const draft = done[draftAt]?.result
  const artifact: Artifact | null = draft?.kind === 'draft' ? draft.artifact : null
  if (!artifact) add('stop', 'It succeeded without a file.')
  const after = done.slice(draftAt + 1)
  const accepted = after.some((s) => s.result?.kind === 'human' && s.result.decision === 'accept' && s.result.by === 'user')
  if (accepted) return
  if (reason === 'accepted') add('stop', 'It counts as accepted, but the user never accepted it.')
  const judged = after.flatMap((s) => (s.result?.kind === 'evaluation' ? [s.result.evaluation] : []))
  if (!judged.at(-1)?.pass) add('stop', 'It succeeded though its last check did not pass.')
}
